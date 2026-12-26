// Aggiornamento del file singolo pubblicato (Arweave, con un nome ArNS). Solo nello standalone.
// La versione è scritta in cima alla pagina (<meta name="helios-version">, scripts/build-standalone.mjs): bastano i
// primi byte del nostro stesso indirizzo per sapere quale è pubblicata. Dietro il gateway ci sono più server e
// qualcuno può restare indietro di giorni: conta sempre la versione letta, mai il solo fatto che il file sia diverso.
// La pagina non può svuotare la cache del browser, ma riscaricandosi con cache "reload" sostituisce la propria copia.
import { cleanVersion, compareVersions } from "./release-notes.js";

const HEAD_BYTES = 4096;
const TRY_KEY = "helios.update"; // sessionStorage: versione che si è provato a installare
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Versione scritta in cima alla pagina, null se non c'è (file di prima della 1.0.86 o un'altra pagina). */
export const versionInHead = (text) => cleanVersion(text.match(/<meta name="helios-version" content="([^"]{1,20})"/)?.[1]);

/**
 * Dove gira il file: "web" = a un indirizzo che può cambiare contenuto; "file" = copia sul computer, o indirizzo di
 * una transazione Arweave (non cambia mai): lì si può solo dire che c'è una versione nuova da scaricare.
 */
export function updateMode({ protocol, pathname }) {
  if (protocol !== "https:" && protocol !== "http:") return "file";
  return /^\/(raw\/)?[A-Za-z0-9_-]{43}(\/|$)/.test(pathname) ? "file" : "web";
}

export const pageUrl = (loc = location) => `${loc.origin}${loc.pathname}`;

/** Legge la risposta a pezzi: onChunk(bytes) restituisce false per fermarsi. Errore se non arriva niente per `stall` ms. */
async function readBody(res, onChunk, stall) {
  const reader = res.body.getReader();
  try {
    for (;;) {
      let timer;
      const late = new Promise((_, no) => (timer = setTimeout(() => no(new Error("The download stopped")), stall)));
      const { done, value } = await Promise.race([reader.read(), late]).finally(() => clearTimeout(timer));
      if (done) return true;
      if (onChunk(value) === false) return false;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

const startFetch = async (url, init, ms) => {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctl.signal });
  } catch (e) {
    throw ctl.signal.aborted ? new Error("The server is not answering") : e;
  } finally {
    clearTimeout(timer);
  }
};

/** Versione pubblicata adesso all'indirizzo (null se non si capisce). */
export async function publishedVersion(url, { ms = 15000 } = {}) {
  const res = await startFetch(url, { cache: "no-store", headers: { Range: `bytes=0-${HEAD_BYTES - 1}` } }, ms);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  let text = "";
  const dec = new TextDecoder();
  // Un server che ignora Range manderebbe tutto il file: ci si ferma comunque ai primi byte.
  await readBody(res, (b) => (text += dec.decode(b, { stream: true })).length < HEAD_BYTES, ms);
  return versionInHead(text.slice(0, HEAD_BYTES * 2));
}

/** Una versione più nuova di `current`, o null. Due domande: la prima può capitare su un server rimasto indietro. */
export async function findUpdate(url, current, { tries = 2, pause = 1500 } = {}) {
  let error = null;
  let answered = false;
  for (let i = 0; i < tries; i++) {
    if (i) await wait(pause);
    try {
      const v = await publishedVersion(url);
      answered = true;
      if (v && compareVersions(v, current) > 0) return v;
    } catch (e) {
      error = e;
    }
  }
  if (!answered) throw error;
  return null;
}

/**
 * Scarica la pagina intera e sostituisce la copia nella cache del browser. Si accetta solo un file completo e più
 * nuovo di `current`; se risponde un server rimasto indietro si riprova. cache "no-cache": se la copia è ancora quella
 * pubblicata il server risponde solo "non è cambiata" e la scadenza riparte. Restituisce { version, freshUntil }:
 * fino a freshUntil (performance.now) il browser apre la copia senza chiedere di nuovo a un server qualunque.
 */
export async function downloadUpdate(url, current, { onProgress = () => {}, cache = "reload", tries = 5, pause = 1500, stall = 30000 } = {}) {
  let error = null;
  for (let i = 0; i < tries; i++) {
    if (i) await wait(pause);
    onProgress(0);
    try {
      const asked = performance.now();
      const res = await startFetch(url, { cache }, stall);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const total = res.headers.get("content-encoding") ? 0 : +res.headers.get("content-length") || 0;
      const dec = new TextDecoder();
      let head = "";
      let version = null;
      let tail = "";
      let got = 0;
      const whole = await readBody(res, (b) => {
        got += b.length;
        if (!version) {
          head += dec.decode(b, { stream: true });
          version = versionInHead(head);
          if (version ? compareVersions(version, current) <= 0 : head.length >= HEAD_BYTES) return false;
        }
        tail = (tail + String.fromCharCode(...b.subarray(-32))).slice(-32);
        if (total) onProgress(Math.min(1, got / total));
      }, stall);
      if (!whole || !version) throw new Error("The server still has the old version");
      if ((total && got !== total) || !/<\/html>\s*$/.test(tail)) throw new Error("The download is not complete");
      onProgress(1);
      const maxAge = +(res.headers.get("cache-control")?.match(/max-age=(\d+)/)?.[1] ?? 0) - (+res.headers.get("age") || 0);
      return { version, freshUntil: asked + Math.max(0, maxAge) * 1000 };
    } catch (e) {
      error = e;
    }
  }
  throw error;
}

function readTry() {
  try {
    return JSON.parse(sessionStorage.getItem(TRY_KEY) || "null");
  } catch {
    return null;
  }
}

/** Si è già provato a installare questa versione (o una più nuova di quella aperta) e si è riaperta quella vecchia? */
export const updateFailed = (current) => {
  const t = readTry();
  return !!t && compareVersions(t.version, current) > 0;
};

/**
 * Indirizzo da scaricare e poi aprire: sempre lo stesso per tutt'e due. Se un tentativo ha già riaperto la versione
 * vecchia si usa un indirizzo mai visto dalla cache del browser (?v=…, diverso ogni volta).
 */
export const updateTarget = (url, version, current) => (updateFailed(current) ? `${url}?v=${version}-${Date.now()}` : url);

/**
 * Riapre la pagina sulla copia appena scaricata da `target`. Non location.reload(): chiederebbe di nuovo al server, che
 * può essere quello rimasto indietro.
 */
export function openUpdate(target, version) {
  try {
    sessionStorage.setItem(TRY_KEY, JSON.stringify({ version }));
  } catch {
    /* storage non disponibile */
  }
  history.replaceState(null, "", location.pathname); // un # nell'indirizzo farebbe solo scorrere la pagina
  location.replace(target);
}

/** All'avvio: aggiornamento riuscito = si dimentica il tentativo; il ?v=… esce dall'indirizzo. */
export function settleUpdate(current) {
  if (readTry() && !updateFailed(current)) sessionStorage.removeItem(TRY_KEY);
  const q = new URLSearchParams(location.search);
  if (cleanVersion(q.get("v"))) {
    q.delete("v");
    const s = q.toString();
    history.replaceState(null, "", location.pathname + (s ? `?${s}` : "") + location.hash);
  }
}
