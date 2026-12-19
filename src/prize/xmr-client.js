// Portafogli Monero dei tornei a premi nel browser: monero-ts, caricato solo quando serve (dopo lo sblocco e in un
// torneo a premi). Il WASM gira nel worker già compilato di monero-ts (monero.worker.js): la sincronizzazione e le
// firme non bloccano la pagina. I portafogli restano nel browser (IndexedDB), cifrati con una chiave che viene dalla
// chiave del profilo.
import { wrapWallet } from "./xmr-wallet.js";
import { nextNode } from "./xmr-nodes.js";

let lib = null;
let cfg = null; // { key (CryptoKey), password, net, server }
const open = new Map(); // wid → { raw, w }

async function moneroTs() {
  if (lib) return lib;
  const m = await import("monero-ts");
  const url = (await import("monero-ts/dist/monero.worker.js?url")).default;
  lib = m.createWalletFull ? m : m.default;
  lib.LibraryUtils.setWorkerLoader(() => new Worker(url));
  return lib;
}

const db = () =>
  new Promise((resolve, reject) => {
    const req = indexedDB.open("helios-escrow", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("wallets");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
const idb = async (mode, fn) => {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction("wallets", mode);
    const req = fn(tx.objectStore("wallets"));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error);
  });
};

/** key: 32 byte (dalla chiave del profilo); password: del portafoglio; net: "mainnet"; server: URL del nodo. */
export async function initWallets({ key, password, net, server }) {
  cfg = { key: await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt", "decrypt"]), password, net, server };
  await useServer(server);
}

async function useServer(server) {
  cfg.server = server;
  for (const { raw } of open.values()) await raw.setDaemonConnection(server).catch(() => {});
}

// Errore del nodo (non del portafoglio): si prova con un altro nodo, una volta.
const NODE_ERR = /network|fetch|connect|timeout|timed out|daemon|refused|abort|http|status/i;
const withFailover = (w) => {
  for (const k of ["sync", "submit", "createTx"]) {
    const f = w[k];
    w[k] = async (...a) => {
      try {
        return await f(...a);
      } catch (e) {
        if (!NODE_ERR.test(String(e?.message ?? e))) throw e;
        const next = await nextNode();
        if (next === cfg.server) throw e;
        await useServer(next);
        return f(...a);
      }
    };
  }
  return w;
};

// Portafoglio salvato: [4 byte lunghezza delle chiavi][chiavi][cache], cifrato (AES-GCM).
async function store(wid, raw) {
  const [keys, cache] = await raw.getData();
  const plain = new Uint8Array(4 + keys.length + cache.length);
  new DataView(plain.buffer).setUint32(0, keys.length);
  plain.set(keys, 4);
  plain.set(cache, 4 + keys.length);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, cfg.key, plain));
  await idb("readwrite", (s) => s.put({ iv, data }, wid));
}
async function load(wid) {
  const rec = await idb("readonly", (s) => s.get(wid));
  if (!rec) return null;
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: rec.iv }, cfg.key, rec.data));
  const n = new DataView(plain.buffer).getUint32(0);
  return { keysData: plain.slice(4, 4 + n), cacheData: plain.slice(4 + n) };
}

const nodeHeight = async () => {
  const r = await fetch(`${cfg.server.replace(/\/$/, "")}/json_rpc`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: "0", method: "get_info" }), signal: AbortSignal.timeout(10000) });
  const h = (await r.json())?.result?.height;
  if (!h) throw new Error("node: no height");
  return h;
};

const base = (m) => ({ networkType: m.MoneroNetworkType.parse(cfg.net), password: cfg.password, server: { uri: cfg.server } });
const keep = (m, wid, raw) => {
  const w = withFailover(wrapWallet(raw, m, cfg.password));
  open.set(wid, { raw, w });
  return w;
};

/** Portafoglio nuovo (a caso, dall'altezza attuale della blockchain). */
export async function createWallet(wid) {
  const m = await moneroTs();
  const raw = await m.createWalletFull(base(m));
  // Un portafoglio nuovo non ha monete vecchie: si legge la blockchain da adesso (non dal primo blocco).
  const height = await nodeHeight().catch(async () => {
    await useServer(await nextNode());
    return nodeHeight();
  });
  await raw.setRestoreHeight(Math.max(0, height - 5));
  const w = keep(m, wid, raw);
  await store(wid, open.get(wid).raw);
  return w;
}

/** Portafoglio salvato, o null. */
export async function openWallet(wid) {
  if (open.has(wid)) return open.get(wid).w;
  const data = await load(wid);
  if (!data) return null;
  const m = await moneroTs();
  return keep(m, wid, await m.openWalletFull({ ...base(m), keysData: data.keysData, cacheData: data.cacheData }));
}

export async function saveWallet(wid) {
  const o = open.get(wid);
  if (o) await store(wid, o.raw);
}

export async function closeWallet(wid) {
  const o = open.get(wid);
  open.delete(wid);
  if (o) {
    await store(wid, o.raw);
    await o.raw.close();
  }
}
