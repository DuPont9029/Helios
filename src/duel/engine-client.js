// Motore del duello (ocgcore WASM) in un Web Worker: chiamate con risposta asincrona.
// Lo usano la partita (session.js) e chi la guarda da spettatore (ui/coaching.js).
import { STANDALONE } from "../data/bundle.js";
import { enginePayload } from "../data/custom-cards.js";
// Un solo file con dentro il core WASM (vedi "worker" in vite.config.js).
import workerUrl from "./worker.js?worker&url";

// Helios in un solo file: il worker del motore è incorporato nel bundle (niente file worker.js da caricare).
const InlineWorker = STANDALONE ? (await import("./worker.js?worker&inline")).default : null;

const RETRY_MS = [500, 1000, 2000, 4000];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let source = null; // Promise dell'URL blob: con il codice del motore

/**
 * Codice del motore, scaricato una volta sola e tenuto in memoria. Ogni pubblicazione del sito cancella i file di quella
 * prima (assets/<id>/): una pagina aperta da ieri non troverebbe più il worker all'inizio del duello.
 */
function engineSource() {
  source ??= downloadEngine().catch((e) => {
    source = null; // il prossimo duello riprova
    throw e;
  });
  return source;
}

async function downloadEngine() {
  for (let i = 0; ; i++) {
    let gone = false;
    try {
      // Dopo un errore non ci si fida della copia in cache (es. file vuoti della CDN).
      const res = await fetch(workerUrl, i ? { cache: "reload" } : {});
      gone = res.status === 404 || res.status === 410;
      const isScript = /javascript/.test(res.headers.get("content-type") ?? "");
      if (res.ok && isScript) {
        const code = await res.text();
        if (code) return URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
      }
    } catch {
      /* rete assente: si riprova */
    }
    if (gone) throw new Error("Helios was updated after you opened this page: reload it to play");
    if (i === RETRY_MS.length) throw new Error("Unable to download the duel engine: check your connection and reload the page");
    await wait(RETRY_MS[i]);
  }
}

/** Scarica il motore in anticipo (all'avvio dell'app), così è pronto quando inizia un duello. */
export function preloadEngine() {
  if (!STANDALONE && !import.meta.env.DEV) engineSource().catch((e) => console.warn("Engine preload:", e.message));
}

async function createWorker() {
  if (InlineWorker) return new InlineWorker();
  // In sviluppo Vite serve i moduli del worker uno per uno: da un blob non si troverebbero.
  return new Worker(import.meta.env.DEV ? workerUrl : await engineSource(), { type: "module" });
}

export class EngineClient {
  constructor() {
    this.pending = new Map();
    this.nextId = 1;
    this.failed = null; // errore che ha fermato il worker: le chiamate dopo falliscono subito invece di restare appese
    this.onProgress = null; // (passo, 0..1) durante l'avvio, vedi ui/duel/loading.js
    this.ready = createWorker().then((worker) => {
      if (this.terminated) return worker.terminate();
      this.worker = worker;
      worker.onmessage = (e) => this.receive(e.data);
      worker.onerror = (e) => {
        e.preventDefault?.();
        this.fail(new Error(e.message || "The duel engine stopped: reload the page"));
      };
      worker.onmessageerror = () => this.fail(new Error("The duel engine sent an unreadable answer"));
    });
    this.ready.catch((e) => this.fail(e));
  }

  receive({ id, result, error, progress }) {
    if (progress) return void this.onProgress?.(progress.step, progress.value);
    const p = this.pending.get(id);
    this.pending.delete(id);
    if (error) p?.reject(new Error(error));
    else p?.resolve(result);
  }

  fail(error) {
    this.failed = error;
    for (const p of this.pending.values()) p.reject(error);
    this.pending.clear();
  }

  call(cmd, args) {
    // Dopo l'avvio il motore riceve anche le carte personalizzate (salvate qui e ricevute dall'avversario).
    if (cmd === "init") {
      return this.send("init", args).then(async (r) => {
        const custom = enginePayload();
        if (custom.rows.length) await this.send("custom", custom);
        return r;
      });
    }
    return this.send(cmd, args);
  }

  send(cmd, args) {
    if (this.failed) return Promise.reject(this.failed);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const post = () => this.worker?.postMessage({ id, cmd, args });
      if (this.worker) post();
      else this.ready.then(post, () => {}); // l'errore di avvio arriva da fail()
    });
  }

  terminate() {
    this.terminated = true;
    this.worker?.terminate();
  }
}
