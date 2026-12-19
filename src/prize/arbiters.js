// Arbitri dei tornei a premi. Possono esserlo solo gli utenti che hanno sbloccato i tornei a premi e acceso
// "Available as arbiter": mentre l'app è aperta, lo annunciano sui relay ogni pochi minuti (annuncio che scade da
// solo, NIP-40). L'organizzatore sorteggia tra quelli collegati con un punteggio almeno pari al minimo scelto e li
// invita uno per uno (messaggio diretto cifrato): chi rifiuta o non risponde viene sostituito dal prossimo.
//
// Punteggio: alla fine di ogni torneo a premi ogni giocatore pubblica, per ogni arbitro, se è rimasto collegato fino
// alla fine. Per ogni torneo conta la maggioranza dei giocatori che l'hanno scritto; i tornei recenti contano di più
// (metà peso ogni 60 giorni), chi se ne va pesa il triplo, e un'identità nuova parte da 0.
// Account falsi: nei tornei a premi organizzatore, giocatori e arbitri devono avere uno username verificato (registro
// on-chain, net/names.js: costa gas), e le recensioni contano solo da chi ha uno username. Inventarsi tornei e
// recensioni costa quindi uno username per ogni account.
//
// Annunci e recensioni sono cifrati con una chiave che si ricava dalla parola dello sblocco: chi non ha sbloccato non
// li legge (non è un segreto vero: vedi unlock.js).
import { SimplePool } from "nostr-tools/pool";
import { finalizeEvent, verifyEvent } from "nostr-tools/pure";
import * as nip44 from "nostr-tools/nip44";
import { identity, sha256Hex, fromHex } from "../net/identity.js";
import { eloRelays } from "../net/elo.js";
import { sharedPool, sendDirect, onDirect } from "../net/social.js";
import { settings } from "../data/settings.js";
import { prizeUnlocked } from "./unlock.js";
import { namesActive, verifiedName, resolveNames } from "../net/names.js";

/** Ho uno username (serve per tutto ciò che riguarda i tornei a premi). */
export const hasUsername = () => namesActive() && !!settings.username;
/** pk ha uno username verificato (profilo e registro d'accordo). */
export const verifiedPk = async (pk) => !!(await verifiedName(pk).catch(() => null));

const KIND = 30078;
const BASE = "helios-enigma-v1";
const ANNOUNCE_S = 120; // ogni quanto si annuncia un arbitro disponibile
const ANNOUNCE_TTL_S = 300; // un annuncio vale 5 minuti (chi chiude senza avvisare sparisce presto)
export const INVITE_S = 120; // tempo per accettare un invito
const HALF_LIFE_DAYS = 60;
const now = () => Math.floor(Date.now() / 1000);

let ownPool = null;
const pool = () => sharedPool() ?? (ownPool ??= new SimplePool({ enablePing: true, enableReconnect: true }));

let keysP = null;
/** Chiave e tag degli eventi nascosti. */
function keys() {
  keysP ??= (async () => ({
    key: fromHex(await sha256Hex(`${BASE}|key`)),
    arb: (await sha256Hex(`${BASE}|arbiters`)).slice(0, 32),
    rev: (await sha256Hex(`${BASE}|reviews`)).slice(0, 32),
  }))();
  return keysP;
}

async function publishHidden(d, tag, data, ttl = 0) {
  const k = await keys();
  const tags = [["d", `${BASE}:${d}`], ["t", tag]];
  if (ttl) tags.push(["expiration", String(now() + ttl)]);
  const ev = finalizeEvent({ kind: KIND, created_at: now(), tags, content: nip44.v2.encrypt(JSON.stringify(data), k.key) }, fromHex(identity().sk));
  await Promise.allSettled(pool().publish(eloRelays(), ev));
  return ev;
}

async function fetchHidden(tag, since = 0) {
  const k = await keys();
  const evs = await pool().querySync(eloRelays(), { kinds: [KIND], "#t": [tag], ...(since ? { since } : {}), limit: 5000 }, { maxWait: 6000 }).catch(() => []);
  const out = [];
  for (const ev of evs) {
    if (!verifyEvent(ev)) continue;
    const exp = +(ev.tags.find((t) => t[0] === "expiration")?.[1] ?? 0);
    if (exp && exp < now()) continue;
    try {
      const data = JSON.parse(nip44.v2.decrypt(ev.content, k.key));
      if (data && typeof data === "object") out.push({ ...data, pk: ev.pubkey, created: ev.created_at });
    } catch {
      /* non è nostro */
    }
  }
  return out;
}

// ---------------------------------------------------------------- disponibilità

let timer = 0;
let announcing = false;
let offDirect = null;
let askHook = null; // UI: (invito) → Promise<bool>

/** La UI che chiede all'arbitro se accetta un invito (prize/ui.js). */
export const onArbiterInvite = (fn) => (askHook = fn);

// Senza un nodo Monero (impostazioni) l'arbitro non potrebbe firmare: non è disponibile.
export const arbiterAvailable = () => prizeUnlocked() && settings.arbiterAvailable === true && hasUsername() && !!String(settings.xmrPrizeNode ?? "").trim();

/** Da chiamare all'avvio e quando cambia l'impostazione: annunci e inviti. */
export function startArbiter() {
  clearInterval(timer);
  timer = 0;
  offDirect ??= onDirect(onMessage);
  if (!arbiterAvailable()) {
    // Annuncio "non disponibile" (sostituisce quello di prima, che altrimenti resterebbe fino alla scadenza).
    if (announcing) stopArbiter();
    return;
  }
  announcing = true;
  const announce = () => keys().then((k) => publishHidden("arb", k.arb, { v: 1, available: true, name: String(settings.name ?? "").slice(0, 40) }, ANNOUNCE_TTL_S)).catch(() => {});
  announce();
  timer = setInterval(announce, ANNOUNCE_S * 1000);
}

/** Avviso di chiusura: si toglie l'annuncio (chi chiude l'app non è più un arbitro collegato). */
export function stopArbiter() {
  clearInterval(timer);
  timer = 0;
  announcing = false;
  keys().then((k) => publishHidden("arb", k.arb, { v: 1, available: false }, 60)).catch(() => {});
}

/** Arbitri disponibili adesso: [{ pk, name, at }]. */
export async function fetchCandidates() {
  const k = await keys();
  const list = await fetchHidden(k.arb, now() - ANNOUNCE_TTL_S);
  const by = new Map();
  for (const r of list) if (!by.has(r.pk) || by.get(r.pk).created < r.created) by.set(r.pk, r);
  return [...by.values()].filter((r) => r.available === true).map((r) => ({ pk: r.pk, name: String(r.name ?? "").slice(0, 40) || "Duelist", at: r.created }));
}

// ---------------------------------------------------------------- inviti

const waiting = new Map(); // id → resolve
const seenInvites = new Set();

async function onMessage(m) {
  if (m.t === "arb-reply") {
    const w = waiting.get(m.id);
    if (w && w.pk === m.from) w.resolve(m.accept === true);
    return;
  }
  if (m.t !== "arb-invite" || typeof m.id !== "string" || typeof m.code !== "string") return;
  // Lo stesso invito può arrivare più volte (più relay): si risponde una volta sola.
  if (seenInvites.has(m.id)) return;
  seenInvites.add(m.id);
  const reply = (accept) => sendDirect(m.from, { t: "arb-reply", id: m.id, accept }).catch(() => {});
  // Senza la finestra dell'invito (non ancora pronta) non si risponde: l'organizzatore passa al prossimo allo scadere.
  if (!askHook) return seenInvites.delete(m.id);
  if (!arbiterAvailable()) return reply(false);
  const invite = {
    id: m.id,
    from: m.from,
    fromName: String(m.name ?? "").slice(0, 40),
    code: m.code.slice(0, 16),
    tour: String(m.tour ?? "").slice(0, 60),
    entry: String(m.entry ?? ""),
    maxPlayers: Math.max(0, Math.min(64, Math.round(+m.maxPlayers) || 0)),
    feePct: Math.max(0, Math.min(10, +m.feePct || 0)),
    count: Math.max(1, Math.min(5, Math.round(+m.count) || 3)),
  };
  const ok = await Promise.race([askHook(invite), new Promise((r) => setTimeout(() => r(false), (INVITE_S - 5) * 1000))]);
  reply(!!ok);
}

/** Invita un arbitro: true se accetta entro INVITE_S secondi. */
export async function inviteArbiter(pk, data) {
  const id = Math.random().toString(36).slice(2, 12);
  offDirect ??= onDirect(onMessage);
  const answer = new Promise((resolve) => {
    waiting.set(id, { pk, resolve });
    setTimeout(() => resolve(false), INVITE_S * 1000);
  });
  await sendDirect(pk, { t: "arb-invite", id, ...data });
  const ok = await answer;
  waiting.delete(id);
  return ok;
}

/** Quanti arbitri si cercano: 5 se ci sono abbastanza candidati, altrimenti 3. Almeno 3. */
export const MIN_ARBITERS = 3;
export const arbiterPlan = (eligible) => ({ count: eligible >= 5 ? 5 : 3 });
/** Firme che servono con n arbitri: 2 con 3 arbitri, 3 con 4 o 5 (contro gli arbitri d'accordo tra loro). */
export const thresholdFor = (n) => (n <= 3 ? 2 : 3);

/**
 * Sorteggio: candidati collegati con punteggio ≥ minScore (tranne exclude), in ordine casuale, invitati uno alla
 * volta finché ne accettano quanti servono. progress({ phase, candidate, accepted, left }). Restituisce
 * { arbiters: [{ pk, name, score }], threshold } o lancia un errore se non bastano.
 */
export async function drawArbiters({ minScore = 0, exclude = [], invite, progress = () => {} }) {
  const skip = new Set([identity().pk, ...exclude]);
  progress({ phase: "candidates" });
  const all = (await fetchCandidates()).filter((c) => !skip.has(c.pk));
  // Solo arbitri con uno username verificato (con il nome verificato al posto di quello dichiarato).
  progress({ phase: "verify" });
  await resolveNames(all.map((c) => c.pk));
  const cands = [];
  for (const c of all) {
    const name = await verifiedName(c.pk).catch(() => null);
    if (name) cands.push({ ...c, name });
  }
  const scores = await arbiterScores(cands.map((c) => c.pk));
  const eligible = cands.map((c) => ({ ...c, score: scores.get(c.pk) ?? 0 })).filter((c) => c.score >= minScore);
  const plan = arbiterPlan(eligible.length);
  if (eligible.length < MIN_ARBITERS) throw new Error(`Only ${eligible.length} arbiter${eligible.length === 1 ? " is" : "s are"} online with a username and a score of at least ${minScore}: at least 3 are needed`);
  // Ordine casuale (crypto): Fisher-Yates.
  const order = [...eligible];
  for (let i = order.length - 1; i > 0; i--) {
    const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  const accepted = [];
  for (const [i, c] of order.entries()) {
    if (accepted.length >= plan.count) break;
    if (order.length - i < MIN_ARBITERS - accepted.length) break;
    progress({ phase: "invite", candidate: c, accepted: [...accepted], left: order.length - i - 1 });
    const ok = await inviteArbiter(c.pk, { ...invite, count: plan.count }).catch(() => false);
    if (ok) accepted.push(c);
    progress({ phase: ok ? "accepted" : "declined", candidate: c, accepted: [...accepted], left: order.length - i - 1 });
  }
  // Se ne accettano meno di quanti cercati ma almeno 3, si parte con quelli.
  if (accepted.length < MIN_ARBITERS) throw new Error(`Only ${accepted.length} arbiter${accepted.length === 1 ? "" : "s"} accepted: at least ${MIN_ARBITERS} are needed`);
  return { arbiters: accepted.map(({ pk, name, score }) => ({ pk, name, score })), threshold: thresholdFor(accepted.length) };
}

// ---------------------------------------------------------------- punteggio

/**
 * Recensioni di un torneo finito (una per arbitro): stayed = rimasto collegato fino alla fine. tourId: impronta del
 * codice del torneo (il codice non si pubblica).
 */
export async function publishReviews(code, reviews) {
  const k = await keys();
  const tour = (await sha256Hex(`${BASE}|tour|${code}`)).slice(0, 32);
  for (const r of reviews) await publishHidden(`rev:${tour}:${r.arbiter}`, k.rev, { v: 1, tour, arbiter: r.arbiter, stayed: !!r.stayed });
}

/** Punteggio da 0 a 100 dalle recensioni. */
export function scoreOf(reviews, t = now()) {
  const byTour = new Map();
  for (const r of reviews) byTour.set(r.tour, [...(byTour.get(r.tour) ?? []), r]);
  let good = 0;
  let bad = 0;
  for (const list of byTour.values()) {
    const reviewers = new Map(list.map((r) => [r.pk, r]));
    if (reviewers.size < 2) continue;
    const yes = [...reviewers.values()].filter((r) => r.stayed).length;
    const at = Math.max(...list.map((r) => r.created));
    const w = 0.5 ** ((t - at) / 86400 / HALF_LIFE_DAYS);
    if (yes * 2 >= reviewers.size) good += w;
    else bad += w;
  }
  return Math.round((100 * good) / (good + 3 * bad + 4));
}

/** Punteggi degli arbitri pks: Map pk → punteggio. */
export async function arbiterScores(pks) {
  const k = await keys();
  const want = new Set(pks);
  const found = (await fetchHidden(k.rev)).filter((r) => want.has(r.arbiter) && typeof r.tour === "string" && r.pk !== r.arbiter);
  // Contano solo le recensioni di chi ha uno username verificato.
  const reviewers = [...new Set(found.map((r) => r.pk))];
  await resolveNames(reviewers);
  const ok = new Set();
  for (const pk of reviewers) if (await verifiedPk(pk)) ok.add(pk);
  const all = found.filter((r) => ok.has(r.pk));
  const out = new Map(pks.map((pk) => [pk, 0]));
  for (const pk of pks) out.set(pk, scoreOf(all.filter((r) => r.arbiter === pk)));
  return out;
}
