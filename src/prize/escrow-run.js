// Depositi dei tornei a premi nel browser: finché Helios è aperto, ogni 20 secondi il motore (escrow.js) fa un giro
// su ogni torneo a premi in cui sono organizzatore, giocatore o arbitro. I portafogli: xmr-client.js (monero-ts,
// caricato solo quando serve).
//
// I record dei depositi sono separati da quelli del torneo: stesso codice e stessa chiave, ma un'etichetta per
// giocatore (helios-esc-<torneo>-<giocatore>), così un torneo grande non supera il limite di record di una richiesta.
// Le parti segrete (messaggi della creazione, informazioni multifirma, transazioni da firmare) sono cifrate in più
// per chi le deve leggere (NIP-44 tra le due chiavi).
import { SimplePool } from "nostr-tools/pool";
import { finalizeEvent, verifyEvent } from "nostr-tools/pure";
import * as nip44 from "nostr-tools/nip44";
import { identity, fromHex, sha256Hex } from "../net/identity.js";
import { eloRelays } from "../net/elo.js";
import { sharedPool } from "../net/social.js";
import { tourKeys, deriveTour, isTourHost, loadMyTours } from "../net/tcg-tour.js";
import { fetchRecords, publishRecord, latest } from "../net/tournament-store.js";
import { bip39Seed, moneroWallet } from "../net/wallets.js";
import { placements } from "../tour/logic.js";
import { settings } from "../data/settings.js";
import { prizeUnlocked } from "./unlock.js";
import { myDuties } from "./duty.js";
import { EscrowEngine, buildView } from "./escrow.js";
import { prizeOf, PRIZE_NET } from "./ui.js";

const KIND = 30078;
const EVERY_MS = 20000;
const ANYONE = { has: () => true };
const STATE = "ygoweb.escrow";
const SETTLED = "ygoweb.escrowSettled";
const now = () => Math.floor(Date.now() / 1000);

let ownPool = null;
const pool = () => sharedPool() ?? (ownPool ??= new SimplePool({ enablePing: true, enableReconnect: true }));

// ---------------------------------------------------------------- nodo

/** Nodo di stagenet: quello delle impostazioni; in sviluppo il proxy di Vite (i nodi di stagenet non hanno CORS). */
export function xmrNode() {
  const own = String(settings.xmrPrizeNode ?? "").trim();
  if (own) return own;
  return import.meta.env.DEV ? location.origin : "";
}

/** Indirizzo di stagenet per premi e rimborsi: quello delle impostazioni o quello delle parole del profilo. */
export function defaultPayout() {
  const own = String(settings.xmrPrizePayout ?? "").trim();
  if (own) return own;
  const seed = identity().seed;
  return seed ? moneroWallet(bip39Seed(seed), 0, 0x18).address : "";
}

/** Indirizzo di stagenet plausibile (normale o sottoindirizzo, base58). */
export const isStagenetAddress = (a) => /^[57][1-9A-HJ-NP-Za-km-z]{94}$/.test(String(a ?? ""));

// ---------------------------------------------------------------- portafogli

let walletsReady = null;
const ensureWallets = () =>
  (walletsReady ??= (async () => {
    const { initWallets } = await import("./xmr-client.js");
    const sk = identity().sk;
    await initWallets({ key: fromHex(await sha256Hex(`helios-escrow-key|${sk}`)), password: await sha256Hex(`helios-escrow-pw|${sk}`), net: PRIZE_NET, server: xmrNode() });
    return import("./xmr-client.js");
  })());

const loadJson = (k, d) => {
  try {
    return JSON.parse(localStorage.getItem(k) || "null") ?? d;
  } catch {
    return d;
  }
};
const states = () => loadJson(STATE, {});

const backend = {
  create: async (id) => (await ensureWallets()).createWallet(id),
  open: async (id) => (await ensureWallets()).openWallet(id),
  save: async (id) => (await ensureWallets()).saveWallet(id),
  stateOf: async (id) => states()[id],
  setState: async (id, s) => localStorage.setItem(STATE, JSON.stringify({ ...states(), [id]: s })),
};

// ---------------------------------------------------------------- record dei depositi

const tagOf = (keys, p) => `helios-esc-${keys.topic}-${String(p).slice(0, 16)}`;
const outbox = new Map(); // d → evento (si ripubblica finché la pagina è aperta)

async function publishEsc(keys, rec) {
  const ev = finalizeEvent(
    { kind: KIND, created_at: now(), tags: [["d", `helios-esc:${keys.topic}:${rec.type}:${rec.id}`], ["t", tagOf(keys, rec.p)]], content: nip44.v2.encrypt(JSON.stringify({ ...rec, at: Date.now() }), keys.key) },
    fromHex(identity().sk)
  );
  outbox.set(ev.tags[0][1], ev);
  await Promise.allSettled(pool().publish(eloRelays(), ev));
  return ev;
}

function openEsc(keys, ev) {
  if (!ev || ev.kind !== KIND || !verifyEvent(ev)) return null;
  try {
    const rec = JSON.parse(nip44.v2.decrypt(ev.content, keys.key));
    return rec && typeof rec.type === "string" && rec.type.startsWith("esc") ? { ...rec, pk: ev.pubkey, created: ev.created_at } : null;
  } catch {
    return null;
  }
}

async function fetchEsc(keys, players) {
  const tags = [...new Set(players.map((p) => tagOf(keys, p)))];
  const evs = [];
  for (let i = 0; i < tags.length; i += 8) {
    const got = await pool().querySync(eloRelays(), { kinds: [KIND], "#t": tags.slice(i, i + 8), limit: 1000 }, { maxWait: 7000 }).catch(() => []);
    evs.push(...got);
  }
  const mine = [...outbox.values()].filter((e) => tags.includes(e.tags[1]?.[1]));
  return latest([...evs, ...mine].map((e) => openEsc(keys, e)).filter(Boolean));
}

// Cifratura per un destinatario (sopra a quella del torneo): solo lui legge.
const conv = new Map();
const convKey = (pk) => {
  if (!conv.has(pk)) conv.set(pk, nip44.v2.utils.getConversationKey(fromHex(identity().sk), pk));
  return conv.get(pk);
};
const box = (to, obj) => nip44.v2.encrypt(JSON.stringify(obj), convKey(to));
const unbox = (from, s) => JSON.parse(nip44.v2.decrypt(s, convKey(from)));

// ---------------------------------------------------------------- giro

const views = new Map(); // code → { view, status, at }
const listeners = new Set();
let engine = null;
let timer = 0;
let running = false;

/** Stato dei depositi di un torneo per la pagina: { view, status (Map p → stato del mio portafoglio) } o null. */
export const escrowOf = (code) => views.get(code) ?? null;
/** fn() a ogni giro; restituisce la funzione per smettere. */
export function onEscrow(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

async function tourOnce(code) {
  const keys = await tourKeys(code);
  const recs = await fetchRecords(keys, ANYONE);
  let host = null;
  for (const pk of new Set(recs.filter((r) => r.type === "info").map((r) => r.pk))) if (await isTourHost(code, pk)) host = pk;
  const t = host ? deriveTour(recs, code, host) : null;
  const prize = prizeOf(t?.info);
  if (!t || !prize || !t.arbiters) return null;
  const me = identity().pk;
  const arbs = t.arbiters.list.map((a) => a.pk);
  const regPks = [...new Set(recs.filter((r) => r.type === "reg").map((r) => r.pk))];
  if (me !== host && !arbs.includes(me) && !regPks.includes(me)) return null;
  const esc = await fetchEsc(keys, regPks);
  const records = [...recs, ...esc];
  const pub = (rec) => publishEsc(keys, rec);
  // Arbitro: l'indirizzo per la sua parte della fee.
  const mine = defaultPayout();
  if (arbs.includes(me) && mine && !esc.some((r) => r.type === "esc-me" && r.pk === me && r.address === mine)) await pub({ type: "esc-me", id: "me", p: "arbiters", address: mine });
  const view = buildView({ code, tour: t, records, prize, places: t.state?.done ? placements(t.state) : [] });
  // Troppi arbitri spariti: l'organizzatore o un arbitro rimasto annulla il torneo (rimborsi).
  if (view.arbitersShort && !view.cancelled && (me === host || arbs.includes(me))) await publishRecord(keys, { type: "cancel", id: "cancel", why: "arbiters" });
  engine ??= new EscrowEngine({ me, backend, publish: pub, box, unbox, log: (...a) => console.warn(...a) });
  await engine.step(view);
  const settled = view.escrowPlayers.length > 0 && view.escrowPlayers.every((p) => records.some((r) => r.type === "esc-done" && r.p === p));
  if (settled) localStorage.setItem(SETTLED, JSON.stringify([...loadJson(SETTLED, []), code].slice(-200)));
  views.set(code, { view, status: engine.status, at: Date.now() });
  // Ripubblica i miei record (relay che non rispondevano).
  for (const ev of outbox.values()) if (ev.tags[1]?.[1]?.startsWith(`helios-esc-${keys.topic}`) && now() - ev.created_at > 600) Promise.allSettled(pool().publish(eloRelays(), ev));
  return view;
}

async function round() {
  if (running || !prizeUnlocked()) return;
  running = true;
  try {
    const settled = new Set(loadJson(SETTLED, []));
    const codes = [...new Set([...loadMyTours().map((t) => t.code), ...myDuties()])].filter((c) => !settled.has(c));
    for (const code of codes) await tourOnce(code).catch((e) => console.warn("escrow", code, e?.message ?? e));
  } finally {
    running = false;
    for (const fn of listeners) fn();
  }
}

/** All'avvio (se sbloccato) e quando cambia qualcosa: i giri dei depositi. */
export function startEscrow() {
  if (!prizeUnlocked()) return;
  if (!timer) timer = setInterval(round, EVERY_MS);
  round();
}
