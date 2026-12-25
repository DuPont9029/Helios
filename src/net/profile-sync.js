// Mazzi, combo, spreadsheet, cube, sfide dei mazzi, draft giocati (pool, mazzo e risultati) e aspetto (sleeve, gemme Pendulum, Moai)
// salvati con il profilo, come le carte personalizzate (net/custom-cards-sync.js): ogni
// elemento è un evento NIP-78 (kind 30078) sostituibile sui relay della classifica, cifrato per sé stessi (NIP-44),
// con d = "helios-store-v1:tipo:id". Importando il profilo su un altro browser tornano; le cancellazioni lasciano un
// evento "cancellato" al posto dell'elemento. Il contenuto è compresso (gzip); se resta oltre il limite dei relay
// (64 KB) si spezza in parti, eventi a sé con d = "...:tipo:id:#n" (o ":b#n", vedi sendParts), che si riuniscono leggendo
// il backup.
//
// Le modifiche fatte qui arrivano da data/sync-store.js (evento helios-store-change); i Base decks non modificati
// non vanno nel backup (ogni browser ne ha già una copia).
import { SimplePool } from "nostr-tools/pool";
import { finalizeEvent, verifyEvent } from "nostr-tools/pure";
import * as nip44 from "nostr-tools/nip44";
import { identity, fromHex } from "./identity.js";
import { eloRelays } from "./elo.js";
import { sharedPool } from "./social.js";
import { readRelays, publishTo } from "./relay-read.js";
import { syncTimes, syncDeleted, setSyncTimes, setSyncDeleted, SYNCED_SETTINGS } from "../data/sync-store.js";
import { loadDecks, writeDecksRaw, isDefaultDeck } from "../deck/deck.js";
import { loadComboStore, writeComboStoreRaw } from "../duel/trainer.js";
import { loadFormats, writeFormatsRaw, cleanFormat } from "../draft/format.js";
import { loadRuns, writeRunsRaw } from "../draft/runs.js";
import { settings, setSettingRaw } from "../data/settings.js";
import { validSleeve } from "../data/sleeve.js";
import { validPendulumIcons } from "../data/pendulum.js";
import { validMoai } from "../data/moai.js";
import { loadChallenges, writeChallengesRaw, cleanProgress, mergeProgress } from "../data/challenges.js";

const KIND = 30078;
const TAG = "helios-store-v1";
const MAX_PLAIN = 44_000; // vedi custom-cards-sync.js
const PART = 40_000; // caratteri di una parte (il testo compresso è base64: un carattere = un byte)
const MAX_PARTS = 64; // ~2,5 MB: oltre non si salva
const now = () => Math.floor(Date.now() / 1000);

let ownPool = null;
const pool = () => sharedPool() ?? (ownPool ??= new SimplePool({ enablePing: true, enableReconnect: true }));
const selfKey = () => {
  const { sk, pk } = identity();
  return nip44.v2.utils.getConversationKey(fromHex(sk), pk);
};

// ---------------------------------------------------------------- compressione

const toB64 = (buf) => {
  let s = "";
  const b = new Uint8Array(buf);
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const pipe = (data, stream) => new Response(new Blob([data]).stream().pipeThrough(stream)).arrayBuffer();

export async function pack(obj) {
  const json = JSON.stringify(obj);
  if (typeof CompressionStream === "undefined") return json;
  return JSON.stringify({ z: toB64(await pipe(json, new CompressionStream("gzip"))) });
}
export async function unpack(text) {
  const v = JSON.parse(text);
  if (typeof v?.z !== "string") return v;
  return JSON.parse(new TextDecoder().decode(await pipe(fromB64(v.z), new DecompressionStream("gzip"))));
}

// ---------------------------------------------------------------- elenchi locali

const validBirthdays = (v) =>
  !!v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length <= 50 &&
  Object.entries(v).every(([k, h]) => /^[1-9A-HJ-NP-Za-km-z]{95}$/.test(k) && Number.isInteger(h) && h > 0);
const VALID_SETTING = { sleeve: validSleeve, pendulumIcon: validPendulumIcons, moai: validMoai, xmrBirthdays: validBirthdays };

/**
 * Un adattatore per tipo: list() l'elenco salvato (elementi con id), write(arr) lo riscrive senza registrare
 * modifiche, skip(item) se non va nel backup, clean(item) controlla quelli che arrivano (null = scartato),
 * slim(item) una versione più leggera se è troppo grande anche a parti, merge(mio, arrivato) se i due si uniscono.
 */
const ADAPTERS = {
  deck: { list: loadDecks, write: writeDecksRaw, skip: isDefaultDeck },
  combo: { list: () => loadComboStore().combos, write: (combos) => writeComboStoreRaw({ ...loadComboStore(), combos }) },
  sheet: { list: () => loadComboStore().sheets, write: (sheets) => writeComboStoreRaw({ ...loadComboStore(), sheets }) },
  cube: { list: loadFormats, write: writeFormatsRaw, clean: cleanFormat },
  challenge: { list: loadChallenges, write: writeChallengesRaw, clean: cleanProgress, merge: mergeProgress },
  // i draft online hanno già il loro backup (net/tournament-store.js)
  run: {
    list: loadRuns,
    write: writeRunsRaw,
    skip: (r) => !!r.online,
    slim: (r) => ({ ...r, results: (r.results ?? []).map((x) => ({ ...x, replay: null })), botMatches: r.botMatches?.map((x) => ({ ...x, replay: null })) ?? null }),
  },
  setting: {
    list: () => SYNCED_SETTINGS.filter((k) => settings[k] != null).map((k) => ({ id: k, value: settings[k] })),
    write: (arr) => {
      for (const k of SYNCED_SETTINGS) {
        const v = arr.find((x) => x.id === k)?.value ?? null;
        if (JSON.stringify(v) !== JSON.stringify(settings[k] ?? null)) setSettingRaw(k, v);
      }
    },
    clean: (x) => (VALID_SETTING[x.id]?.(x.value) ? { id: x.id, value: x.value } : null),
  },
};
const TYPES = Object.keys(ADAPTERS);
const lists = () => Object.fromEntries(TYPES.map((t) => [t, ADAPTERS[t].list()]));
const localItem = (type, id) => ADAPTERS[type].list().find((x) => x.id === id) ?? null;
const uploadable = (type, item) => !ADAPTERS[type].skip?.(item);

/**
 * Mette (o toglie, item = null) un elemento arrivato dal backup, senza registrarlo come modifica fatta qui.
 * Restituisce false se non si riesce a salvarlo (spazio pieno): non si segna come arrivato, ci si riprova dopo.
 */
function applyRemote(type, id, item, at) {
  const key = `${type}:${id}`;
  const arr = ADAPTERS[type].list();
  const i = arr.findIndex((x) => x.id === id);
  if (!item) {
    if (i >= 0) arr.splice(i, 1);
  } else if (i >= 0) arr[i] = item;
  else arr.push(item);
  try {
    ADAPTERS[type].write(arr);
  } catch (e) {
    console.warn(`profile backup: ${key} not restored`, e);
    return false;
  }
  const times = syncTimes();
  const dead = syncDeleted();
  if (item) {
    times[key] = at;
    delete dead[key];
  } else {
    delete times[key];
    dead[key] = { at, sent: true };
  }
  setSyncTimes(times);
  setSyncDeleted(dead);
  return true;
}

// ---------------------------------------------------------------- relay

/** Pubblica sui relay indicati: true se almeno uno l'ha accettato. */
async function send(urls, d, text) {
  const { sk } = identity();
  const ev = finalizeEvent({ kind: KIND, created_at: now(), tags: [["d", d], ["t", TAG]], content: nip44.v2.encrypt(text, selfKey()) }, fromHex(sk));
  return (await Promise.all(urls.map((url) => publishTo(pool(), url, ev)))).includes(true);
}

/**
 * Elemento a parti su un relay. Le parti non prendono il posto di quelle della versione che c'è adesso (due serie di nomi,
 * usate a turno: l'evento principale dice quale, slot) e l'evento principale parte solo quando il relay le ha tutte: un
 * invio interrotto lascia leggibile il backup di prima. Le versioni vecchie di Helios leggono tutte e due le serie.
 */
async function sendParts(url, d, parts, { type, id, at }) {
  const { pk } = identity();
  const { events, all } = await readRelays(pool(), [url], { kinds: [KIND], authors: [pk], "#d": [d] });
  if (!all) return false; // non si sa quale serie è in uso
  let used = null;
  for (const ev of events.sort((x, y) => x.created_at - y.created_at)) {
    try {
      const main = JSON.parse(nip44.v2.decrypt(ev.content, selfKey()));
      used = main.parts > 0 ? (main.slot === 1 ? 1 : 0) : null;
    } catch {
      /* non leggibile: niente da conservare */
    }
  }
  const slot = used === 0 ? 1 : 0;
  const sent = await Promise.all(parts.map((part, i) => send([url], `${d}:${slot ? "b" : ""}#${i}`, JSON.stringify({ v: 1, type, id, at, part: i, data: part }))));
  if (sent.includes(false)) return false;
  return send([url], d, JSON.stringify({ v: 1, type, id, at, parts: parts.length, slot }));
}

const uploads = new Map(); // d → invio in corso: due versioni dello stesso elemento non si mescolano
/** Pubblica un elemento sui relay indicati (tutti, per una modifica fatta adesso). null: troppo grande. */
function publish(type, id, data, urls = eloRelays()) {
  const d = `${TAG}:${type}:${id}`;
  const job = (uploads.get(d) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const text = await pack({ v: 1, type, id, ...data });
    const size = new TextEncoder().encode(text).length;
    if (size <= MAX_PLAIN) return send(urls, d, text);
    // troppo grande per un evento solo: prima le parti, poi l'evento principale che dice quante sono (stesso at:
    // parti rimaste da una versione precedente non si mescolano)
    const step = size === text.length ? PART : Math.floor(PART / 4); // senza compressione può esserci testo non ASCII
    const parts = [];
    for (let i = 0; i < text.length; i += step) parts.push(text.slice(i, i + step));
    if (parts.length > MAX_PARTS) return null; // troppo grande
    return (await Promise.all(urls.map((url) => sendParts(url, d, parts, { type, id, at: data.at })))).includes(true);
  });
  uploads.set(d, job);
  return job.finally(() => uploads.get(d) === job && uploads.delete(d));
}

/**
 * Prima di pubblicare un elemento che si unisce (progressi delle sfide): un altro browser aperto può aver pubblicato i suoi
 * dopo la nostra ultima lettura, e questo invio li coprirebbe.
 */
async function mergeFromRelays(type, id, urls = eloRelays()) {
  const { merge, clean } = ADAPTERS[type];
  const { pk } = identity();
  const { events } = await readRelays(pool(), urls, { kinds: [KIND], authors: [pk], "#d": [`${TAG}:${type}:${id}`] });
  for (const ev of events) {
    let theirs = null;
    try {
      if (verifyEvent(ev)) theirs = clean((await unpack(nip44.v2.decrypt(ev.content, selfKey()))).item);
    } catch {
      /* non leggibile: niente da unire */
    }
    const mine = localItem(type, id);
    if (identity().pk !== pk || !mine || theirs?.id !== id) continue;
    const both = merge(mine, theirs);
    if (JSON.stringify(both) !== JSON.stringify(mine)) applyRemote(type, id, both, Math.max(Date.now(), syncTimes()[`${type}:${id}`] ?? 0));
  }
}

async function uploadItem(type, id, urls) {
  if (ADAPTERS[type].merge) await mergeFromRelays(type, id, urls).catch(() => {});
  const item = localItem(type, id);
  const at = syncTimes()[`${type}:${id}`];
  if (!item || !at || !uploadable(type, item)) return false;
  let ok = await publish(type, id, { at, item }, urls);
  const slim = ADAPTERS[type].slim;
  if (ok === null && slim) ok = await publish(type, id, { at, item: slim(item) }, urls);
  if (ok === null) console.warn(`profile backup: ${type} ${id} is too large`);
  return !!ok;
}

async function uploadDeletion(type, id, urls) {
  const key = `${type}:${id}`;
  const d = syncDeleted()[key];
  if (!d) return false;
  const ok = await publish(type, id, { at: d.at, deleted: true }, urls);
  const dead = syncDeleted();
  if (ok && dead[key]?.at === d.at) {
    dead[key].sent = true;
    setSyncDeleted(dead);
  }
  return ok;
}

/**
 * Il backup di questo profilo: { by, broken, urls }. by: "tipo:id" → { type, id, at, item } o { type, id, at, deleted }
 * (l'ultimo di ognuno); broken: "tipo:id" → ora di una versione che c'è ma non si riesce a leggere (es. parti mancanti);
 * urls: i relay letti fino in fondo, gli unici su cui si può scrivere senza coprire qualcosa che non si è visto.
 */
async function fetchBackup() {
  const { pk } = identity();
  const { events: evs, byRelay } = await readRelays(pool(), eloRelays(), { kinds: [KIND], authors: [pk], "#t": [TAG] }, { paged: true });
  const by = new Map();
  const broken = new Map();
  const mains = [];
  const parts = new Map(); // "tipo:id:at" → [testo delle parti]
  for (const ev of evs) {
    if (!verifyEvent(ev)) continue;
    try {
      const data = await unpack(nip44.v2.decrypt(ev.content, selfKey()));
      if (!TYPES.includes(data?.type) || typeof data.id !== "string" || !data.id) continue;
      if (Number.isInteger(data.part) && typeof data.data === "string") {
        const k = `${data.type}:${data.id}:${Number(data.at) || 0}`;
        if (!parts.has(k)) parts.set(k, []);
        parts.get(k)[data.part] = data.data;
      } else mains.push(data);
    } catch {
      /* non è un nostro backup leggibile */
    }
  }
  for (let data of mains) {
    const at = Number(data.at) || 0;
    const name = `${data.type}:${data.id}`;
    const unreadable = () => broken.set(name, Math.max(at, broken.get(name) ?? 0));
    try {
      if (Number.isInteger(data.parts) && data.parts > 0) {
        // elemento spezzato: si riunisce solo se ci sono tutte le parti di questa versione
        const got = parts.get(`${data.type}:${data.id}:${at}`) ?? [];
        if (got.filter((x) => typeof x === "string").length < data.parts) { unreadable(); continue; }
        const whole = await unpack(got.slice(0, data.parts).join(""));
        if (whole?.type !== data.type || whole?.id !== data.id) { unreadable(); continue; }
        data = whole;
      }
      if (!data.deleted) {
        const clean = ADAPTERS[data.type].clean;
        if (clean) data.item = data.item && typeof data.item === "object" ? clean(data.item) : null;
        if (data.item?.id !== data.id) { unreadable(); continue; }
      }
      if (!by.has(name) || by.get(name).at < at) by.set(name, { type: data.type, id: data.id, at, item: data.deleted ? null : data.item });
    } catch {
      unreadable();
    }
  }
  return { by, broken, urls: [...byRelay.keys()] };
}

// ---------------------------------------------------------------- modifiche fatte qui → relay

const timers = new Map();
window.addEventListener("helios-store-change", (e) => {
  const { type, id, deleted } = e.detail ?? {};
  if (!TYPES.includes(type) || !id) return;
  const key = `${type}:${id}`;
  clearTimeout(timers.get(key));
  if (deleted) {
    timers.delete(key);
    uploadDeletion(type, id).catch(() => {});
    return;
  }
  // il mazzo si salva a ogni modifica: si pubblica solo quando ci si ferma
  timers.set(key, setTimeout(() => {
    timers.delete(key);
    uploadItem(type, id).catch(() => {});
  }, 4000));
});

// ---------------------------------------------------------------- allineamento

// stesso nome e stesse carte: un Base deck (o un mazzo) che questo browser ha già con un altro id
const sameDeck = (a, b) => a.name === b.name && ["main", "extra", "side"].every((p) => (a[p] ?? []).join() === (b[p] ?? []).join());

let running = null;
/**
 * Allinea mazzi, combo, spreadsheet, cube, draft e aspetto del browser con il backup del profilo: arrivano quelli nuovi o più recenti (e
 * spariscono quelli cancellati altrove), partono quelli che il backup non ha o ha più vecchi.
 * Restituisce { restored: { tipo: quanti }, removed, uploaded }.
 */
export function syncProfileStore() {
  running ??= (async () => {
    const { pk } = identity();
    const { by: backup, broken, urls } = await fetchBackup();
    const restored = Object.fromEntries(TYPES.map((t) => [t, 0]));
    let removed = 0;
    let uploaded = 0;
    // profilo cambiato durante la lettura: questo backup è di quello di prima
    if (identity().pk !== pk) return { restored, removed, uploaded };
    for (const [key, r] of backup) {
      const times = syncTimes();
      const dead = syncDeleted();
      const mine = localItem(r.type, r.id);
      if (!r.item) {
        if (mine && (times[key] ?? 0) <= r.at && applyRemote(r.type, r.id, null, r.at)) removed++;
        continue;
      }
      if (dead[key] && dead[key].at >= r.at) continue; // cancellato qui dopo
      const merge = ADAPTERS[r.type].merge;
      if (mine && merge) {
        // Progressi fatti su due browser: si uniscono qualunque sia il più recente. Se il backup non ha già tutto,
        // la versione unita conta come una modifica di adesso, così riparte verso il backup (sotto).
        const both = merge(mine, r.item);
        const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
        const at = same(both, r.item) ? r.at : Math.max(Date.now(), r.at + 1);
        if (same(both, mine)) setSyncTimes({ ...syncTimes(), [key]: at });
        else if (applyRemote(r.type, r.id, both, at)) restored[r.type]++;
        continue;
      }
      if (mine && (times[key] ?? 0) >= r.at) continue;
      if (!mine && r.type === "deck" && lists().deck.some((d) => sameDeck(d, r.item))) continue;
      if (applyRemote(r.type, r.id, r.item, r.at)) restored[r.type]++;
    }
    for (const [key, d] of Object.entries(syncDeleted())) {
      const [type, ...rest] = key.split(":");
      const id = rest.join(":");
      const r = backup.get(key);
      if (urls.length && identity().pk === pk && (!d.sent || (r && r.item && r.at < d.at))) await uploadDeletion(type, id, urls).catch(() => {});
    }
    const times = syncTimes();
    for (const [type, arr] of Object.entries(lists())) {
      for (const item of arr) {
        if (!item?.id || !uploadable(type, item)) continue;
        const key = `${type}:${item.id}`;
        // mai modificato qui (es. salvato prima del backup sul profilo): conta come il più vecchio possibile, così non
        // copre mai una versione vera che questa lettura non ha trovato
        if (!times[key]) {
          times[key] = 1;
          setSyncTimes({ ...syncTimes(), [key]: 1 });
        }
        const theirs = backup.get(key)?.at ?? -1;
        // Solo sui relay letti per intero; una versione illeggibile si sostituisce solo con la stessa o una più nuova.
        if (!urls.length || identity().pk !== pk || times[key] <= theirs || times[key] < (broken.get(key) ?? 0)) continue;
        if (await uploadItem(type, item.id, urls).catch(() => false)) uploaded++;
      }
    }
    const any = Object.values(restored).reduce((a, b) => a + b, removed);
    if (any) window.dispatchEvent(new CustomEvent("helios-store-synced", { detail: { restored, removed } }));
    return { restored, removed, uploaded };
  })().finally(() => (running = null));
  return running;
}

// Profilo importato (o nuovo): i suoi mazzi, combo, cube... arrivano, quelli di questo browser si aggiungono al suo backup.
window.addEventListener("helios-identity", () => {
  // dopo l'allineamento in corso, che è del profilo di prima
  (running ?? Promise.resolve()).catch(() => {}).then(() => syncProfileStore()).catch(() => {});
});
