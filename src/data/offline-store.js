// Helios salvato sul dispositivo per giocare senza internet (Settings → Offline Duel): i file dell'app elencati in
// offline-files.json e i dati delle carte di data/offline.pack (estratti uno per uno) vanno nella Cache del browser,
// da cui li prende il service worker (public/sw.js) quando manca la rete. Helios in un file (standalone) ha già tutto.
import { settings } from "./settings.js";
import { STANDALONE, archiveIndex } from "./bundle.js";
import { DATA_URL } from "./db.js";

const APP = "helios-app";
const DATA = "helios-data";
const base = () => new URL("./", document.baseURI).href;

/** true se il sito può essere salvato (non in sviluppo, non nel file singolo, con service worker e Cache). */
export const offlineSupported = () => !STANDALONE && import.meta.env.PROD && "serviceWorker" in navigator && "caches" in window;

/** { saved, latest }: versione salvata e quella del sito (null senza rete). */
export async function offlineStatus() {
  let latest = null;
  try {
    latest = (await (await fetch(base() + "offline-files.json", { cache: "no-store" })).json()).version ?? null;
  } catch {
    /* senza rete */
  }
  return { saved: settings.offlineSaved || "", latest };
}

async function withProgress(res, onBytes) {
  const total = +res.headers.get("content-length") || 0;
  const reader = res.body.getReader();
  const parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    onBytes(got, total);
  }
  return new Blob(parts);
}

/** Salva app e dati. onProgress(testo, frazione 0..1). */
export async function saveOffline(onProgress = () => {}) {
  if (!offlineSupported()) throw new Error("Saving is available only on the website (the single-file Helios already works offline).");
  navigator.storage?.persist?.().catch(() => {});
  const list = await (await fetch(base() + "offline-files.json", { cache: "no-store" })).json();
  // file dell'app (cache nuova: via le versioni vecchie)
  await caches.delete(APP);
  const app = await caches.open(APP);
  for (let i = 0; i < list.files.length; i += 8) {
    await app.addAll(list.files.slice(i, i + 8).map((f) => base() + f));
    onProgress(`Saving the app: ${Math.min(i + 8, list.files.length)} of ${list.files.length} files`, 0.1 * Math.min(1, (i + 8) / list.files.length));
  }
  // dati delle carte: un archivio solo, poi un elemento della Cache per file (il service worker li serve così)
  const res = await fetch(DATA_URL + "offline.pack", { cache: "no-store" });
  if (!res.ok) throw new Error(`The card data for offline use is not available (HTTP ${res.status})`);
  const packed = await withProgress(res, (got, total) => onProgress(`Downloading the card data: ${(got / 1048576).toFixed(1)}${total ? ` of ${(total / 1048576).toFixed(1)}` : ""} MB`, 0.1 + 0.5 * (total ? got / total : 0)));
  onProgress("Unpacking the card data…", 0.6);
  const bytes = new Uint8Array(await new Response(packed.stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  const index = archiveIndex(bytes);
  await caches.delete(DATA);
  const data = await caches.open(DATA);
  const names = Object.keys(index.files);
  const start = 4 + index.size;
  for (let i = 0; i < names.length; i += 250) {
    await Promise.all(names.slice(i, i + 250).map((name) => {
      const [at, len] = index.files[name];
      const type = name.endsWith(".json") ? "application/json" : "text/plain; charset=utf-8";
      return data.put(DATA_URL + name, new Response(bytes.slice(start + at, start + at + len), { headers: { "content-type": type } }));
    }));
    onProgress(`Saving the card data: ${Math.min(i + 250, names.length).toLocaleString("en-US")} of ${names.length.toLocaleString("en-US")} files`, 0.6 + 0.4 * Math.min(1, (i + 250) / names.length));
  }
  settings.offlineSaved = list.version;
  return list.version;
}

/** Toglie dal dispositivo i file salvati. */
export async function removeOffline() {
  await Promise.all([caches.delete(APP), caches.delete(DATA)]);
  settings.offlineSaved = "";
}
