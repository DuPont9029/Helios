// Web Worker che esegue ocgcore (WASM). Il core chiede gli script Lua in modo
// sincrono: li precarichiamo in parallelo e, per quelli imprevisti, usiamo
// XMLHttpRequest sincrono (consentito nei worker).
import createCore from "../core/ocgcore.js";
import { DuelEngine } from "../core/engine.js";
import { parseCard } from "../core/carddata.js";
import { archiveIndex, archiveText } from "../data/bundle.js";

let lib = null;
let dataUrl = "";
let cards = null;
// Helios in un solo file: carte e script dall'archivio incorporato (ricevuto dalla pagina), niente rete.
let pack = null;
let engine = null;
const scripts = new Map();
let failedScript = null; // script che il server ha ma che non si è riusciti a scaricare
const logs = [];

/** Avanzamento dell'avvio per la schermata di caricamento (ui/duel/loading.js). */
const progress = (step, value) => self.postMessage({ progress: { step, value } });

/** Carte dal server; un errore passeggero (rete, server occupato) si ritenta. */
async function fetchCards() {
  for (let i = 0; ; i++) {
    try {
      const res = await fetch(dataUrl + "cards.json", i ? { cache: "reload" } : {});
      if (res.ok) return await res.json();
    } catch {
      /* rete assente o risposta tagliata */
    }
    if (i === RETRY_MS.length) throw new Error("Unable to download the card data: check your connection");
    await new Promise((r) => setTimeout(r, RETRY_MS[i]));
  }
}

async function init(url, archive) {
  dataUrl = url;
  pack = archive ? { bytes: archive, index: archiveIndex(archive) } : null;
  const [core, rows] = await Promise.all([
    createCore({ sync: true }).then((c) => (progress("engine", 1), c)),
    pack ? JSON.parse(archiveText(pack, "cards.json")) : fetchCards(),
  ]);
  lib = core;
  cards = new Map(rows.map((r) => [r[0], parseCard(r)]));
  progress("cards", 1);
}

function scriptUrl(name) {
  return dataUrl + "script/" + name.replace(/^.*[\\/]/, "");
}

// Alcuni server (es. Vite in sviluppo) rispondono con index.html ai file mancanti.
const isLua = (status, text) => status === 200 && !/^\s*</.test(text);
// Errore passeggero (rete, server occupato): lo script può esistere. Le altre risposte (404...) dicono che non c'è,
// come per i Mostri Normali.
const isFailure = (status) => status === 0 || status === 408 || status === 425 || status === 429 || status >= 500;
const RETRY_MS = [500, 1000, 2000, 3000, 3000];

/** Attesa sincrona (il motore chiede gli script in modo sincrono); siamo in un worker: la pagina non si ferma. */
function sleepSync(ms) {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    /* attesa */
  }
}

/**
 * Senza lo script di una carta il duello andrebbe avanti con regole diverse da quelle dell'avversario: meglio fermarsi.
 */
function checkScripts() {
  if (!failedScript) return;
  const name = failedScript;
  failedScript = null;
  throw new Error(`Unable to download the card script ${name}: check your connection`);
}

function readScript(name) {
  if (scripts.has(name)) return scripts.get(name);
  if (pack) {
    const text = archiveText(pack, `script/${name.replace(/^.*[\\/]/, "")}`);
    scripts.set(name, text);
    return text;
  }
  if (failedScript) return null; // il duello si ferma comunque
  let xhr;
  for (let i = 0; ; i++) {
    xhr = new XMLHttpRequest();
    xhr.open("GET", scriptUrl(name), false);
    try {
      xhr.send();
    } catch {
      /* rete assente: lo stato resta 0 */
    }
    if (!isFailure(xhr.status)) break;
    if (i === RETRY_MS.length) {
      failedScript = name; // non resta in memoria come mancante: un altro duello lo richiede
      return null;
    }
    sleepSync(RETRY_MS[i]);
  }
  const text = isLua(xhr.status, xhr.responseText) ? xhr.responseText : null;
  scripts.set(name, text);
  return text;
}

const BASE_SCRIPTS = [
  "constant.lua", "utility.lua", "archetype_setcode_constants.lua", "card_counter_constants.lua",
  "cards_specific_functions.lua", "chain.lua", "deprecated_functions.lua", "proc_equip.lua",
  "proc_fusion.lua", "proc_fusion_spell.lua", "proc_gemini.lua", "proc_link.lua", "proc_maximum.lua",
  "proc_normal.lua", "proc_pendulum.lua", "proc_persistent.lua", "proc_ritual.lua", "proc_spirit.lua",
  "proc_synchro.lua", "proc_union.lua", "proc_workaround.lua", "proc_xyz.lua",
];

async function prefetch(names) {
  if (pack) return; // un solo file: gli script si leggono dall'archivio quando servono
  const todo = [...new Set(names)].filter((n) => !scripts.has(n));
  let i = 0;
  let done = 0;
  const worker = async () => {
    while (i < todo.length) {
      const name = todo[i++];
      try {
        const res = await fetch(scriptUrl(name));
        if (isFailure(res.status)) continue; // verrà ritentato in modo sincrono
        const text = await res.text();
        scripts.set(name, isLua(res.status, text) ? text : null);
      } catch {
        /* verrà ritentato in modo sincrono */
      } finally {
        progress("scripts", ++done / todo.length);
      }
    }
  };
  await Promise.all(Array.from({ length: 12 }, worker));
}

function step() {
  const { messages, prompt, ended } = engine.run();
  checkScripts();
  const snapshot = engine.snapshot();
  const out = { messages, prompt, ended, snapshot, checksum: engine.checksum(), logs: logs.splice(0) };
  return out;
}

async function newDuel(cfg) {
  engine?.destroy();
  const codes = [...cfg.decks[0].main, ...cfg.decks[0].extra, ...cfg.decks[1].main, ...cfg.decks[1].extra, ...(cfg.place ?? []).map((c) => c.code)];
  await prefetch([...BASE_SCRIPTS, ...codes.map((c) => `c${c}.lua`)]);
  engine = new DuelEngine(lib, {
    getCard: (code) => cards.get(code) ?? null,
    readScript,
    log: (type, text) => logs.push({ type, text }),
  });
  failedScript = null;
  engine.start(cfg);
  checkScripts();
}

self.onmessage = async (e) => {
  const { id, cmd, args } = e.data;
  try {
    let result;
    switch (cmd) {
      case "init":
        await init(args.dataUrl, args.archive);
        result = { version: lib.getVersion() };
        break;
      case "custom": {
        // Carte personalizzate (data/custom-cards.js): dati e script, validi per tutti i duelli di questo worker.
        for (const row of args.rows ?? []) cards.set(row[0], parseCard(row));
        for (const [name, text] of Object.entries(args.scripts ?? {})) scripts.set(name, String(text));
        result = true;
        break;
      }
      case "start": {
        await newDuel(args);
        result = step();
        break;
      }
      case "replay": {
        // Ricostruisce lo stato rigiocando da capo le risposte date (il duello è deterministico):
        // serve ad annullare una summon mentre si sceglie la zona. Gli script sono già in memoria.
        await newDuel(args.duel);
        const list = args.responses;
        if (list.length) {
          engine.run();
          for (let i = 0; i < list.length - 1; i++) {
            engine.respond(list[i]);
            engine.run();
          }
          engine.respond(list[list.length - 1]);
        }
        logs.length = 0;
        result = step();
        break;
      }
      case "respond":
        engine.respond(args.response);
        result = step();
        break;
      case "destroy":
        engine?.destroy();
        engine = null;
        result = true;
        break;
      default:
        throw new Error(`unknown command: ${cmd}`);
    }
    self.postMessage({ id, result });
  } catch (err) {
    self.postMessage({ id, error: String(err?.stack || err) });
  }
};
