// Torneo TCG/OCG sui relay Nostr: nessun server. Ogni cosa è un record firmato con l'identità di chi lo pubblica e
// cifrato con una chiave che si ricava dal codice del torneo (chi ha il codice legge e partecipa), come i record del
// torneo dei draft (tournament-store.js). Dai record ogni client calcola lo stesso torneo (tour/logic.js).
//
// Record (type, id):
//   info   (host)    nome, struttura, regole, turni, top cut, tempo del turno, massimo di giocatori, pubblico
//   reg    (chiunque) iscrizione: nome e impronta della decklist (sha256 di Main/Extra/Side + sale); unreg la toglie
//   start  (host)    i giocatori, nell'ordine di iscrizione: da qui il torneo è chiuso e il seme è fissato; regs:
//                    impronte dei mazzi iscritti (se un cambio di mazzo arriva dopo, vale ancora quello di prima);
//                    rules: versione delle regole di abbinamenti e spareggi (tour/logic.js)
//   result (giocatori) { id partita, vs: [a, b], wins: [di a, di b], why? }: lo pubblicano tutti e due a partita
//                    finita. vs: chi l'ha giocata; se cambia un risultato di prima e con lui gli abbinamenti, la
//                    partita con quell'id può essere di altri due e il risultato non vale per loro
//   decide (host)    risultato deciso dall'host (contestazioni)
//   drop   (giocatori) ritiro dopo il turno `after`: le partite già abbinate e non giocate sono perse
//   cancel (host, arbitri) torneo a premi annullato; cancel-ack (arbitri): visto prima della fine (prize/escrow.js)
// L'host è chi ha pubblicato per primo l'info del torneo (prima di dare il codice a qualcuno).
//
// Un risultato vale: deciso dall'host; oppure uguale da tutti e due; oppure di uno solo e senza risposta da 10 minuti
// (es. l'avversario non si è presentato o se n'è andato). Due risultati diversi = contestazione, decide l'host.
// La data di un record la scrive chi lo manda: se un risultato arriva a torneo aperto con una data vecchia, i 10 minuti
// partono da quando è arrivato qui (vedi seenStore). Chi apre il torneo dopo non sa quando è arrivato: vale la parola
// di un altro partecipante che l'aveva già visto (saw), se no i 10 minuti partono da adesso.
//   saw    (partecipanti) "ho visto questo risultato" (id: evento del risultato); basta quello di uno, quindi si
//                    pubblica solo per i risultati di un solo giocatore che nessun altro ha ancora confermato
import { publishRecord, fetchRecords, watchRecords, republish, latest, openRecord, recordOrder } from "./tournament-store.js";
import { identity, sha256Hex, fromHex, signHash, verifyHash } from "./identity.js";
import { openDraftRoom } from "./draft-room.js";
import { resolveIceServers } from "./signaling.js";
import { connectViaNostr } from "./nostr-room.js";
import { settings } from "../data/settings.js";
import { tournamentState, hashSeed, swissRounds } from "../tour/logic.js";
import { SimplePool } from "nostr-tools/pool";
import { finalizeEvent, verifyEvent } from "nostr-tools/pure";
import { eloRelays } from "./elo.js";
import { sharedPool } from "./social.js";

export const NO_SHOW_MS = 10 * 60 * 1000;
export const SINGLE_RESULT_MS = 10 * 60 * 1000;
const SAW_MS = 60 * 1000; // dopo quanto si testimonia un risultato non confermato
const ANYONE = { has: () => true };
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const LOCAL = "ygoweb.tcgTours";

// Il codice ha 16 caratteri: 8 a caso e 8 ricavati dalla chiave pubblica dell'organizzatore. Così l'host è scritto nel
// codice: chi ha il codice non può pubblicare un'info del torneo e farsi passare per l'organizzatore (dovrebbe trovare
// una chiave con quei 40 bit, troppo lungo).
const codeCheck = async (rand, pk) => [...fromHex(await sha256Hex(`helios-tcg-host|${rand}|${pk}`)).slice(0, 8)].map((b) => ALPHABET[b % ALPHABET.length]).join("");

/** Codice nuovo di un torneo organizzato da me. */
export async function newTourCode() {
  const rand = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => ALPHABET[b % ALPHABET.length]).join("");
  return rand + (await codeCheck(rand, identity().pk));
}
/** true se pk è l'organizzatore del torneo con questo codice. */
export async function isTourHost(code, pk) {
  const c = cleanCode(code);
  return c.length === 16 && (await codeCheck(c.slice(0, 8), pk)) === c.slice(8);
}
export const cleanCode = (c) => String(c ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16);

/** Chiavi del torneo dal codice: { key, topic, room }. */
export async function tourKeys(code) {
  const base = `helios-tcg-v1|${cleanCode(code)}`;
  const key = fromHex(await sha256Hex(`${base}|key`));
  const topic = (await sha256Hex(`${base}|topic`)).slice(0, 32);
  const roomHash = await sha256Hex(`${base}|room`);
  const room = [...fromHex(roomHash).slice(0, 8)].map((b) => ALPHABET[b % ALPHABET.length]).join("");
  return { key, topic, room };
}

// ---------------------------------------------------------------- decklist

const sorted = (a) => [...(a ?? [])].sort((x, y) => x - y);
/** Decklist registrata: Main, Extra e Side ordinati (l'ordine non conta). */
export const deckList = (d) => ({ main: sorted(d.main), extra: sorted(d.extra), side: sorted(d.side) });
export async function deckHash(list, salt) {
  return sha256Hex(`${JSON.stringify(deckList(list))}|${salt}`);
}
export const newSalt = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");

/**
 * Il mazzo giocato (Main + Extra del duello) viene dalla decklist registrata? Stesse carte di Main, Extra e Side e
 * il Side della stessa dimensione: [errori].
 */
export function sideErrors(played, list) {
  const count = (a) => a.reduce((m, c) => m.set(c, (m.get(c) ?? 0) + 1), new Map());
  const have = count([...list.main, ...list.extra, ...list.side]);
  const used = count([...played.main, ...played.extra]);
  const errs = [];
  for (const [c, n] of used) if (n > (have.get(c) ?? 0)) errs.push(`card ${c}: ${n} copies played, ${have.get(c) ?? 0} registered`);
  if (played.main.length + played.extra.length !== list.main.length + list.extra.length) errs.push(`the Main and Extra Deck have ${played.main.length + played.extra.length} cards, the registered ones ${list.main.length + list.extra.length} (the Side Deck must keep its size)`);
  return errs;
}

// ---------------------------------------------------------------- tornei salvati nel browser

/** I miei tornei: [{ code, name, host, joined, deck: { list, salt, name }? }]. */
export function loadMyTours() {
  try {
    const v = JSON.parse(localStorage.getItem(LOCAL) || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
export function saveMyTour(t) {
  const list = loadMyTours().filter((x) => x.code !== t.code);
  localStorage.setItem(LOCAL, JSON.stringify([t, ...list].slice(0, 100)));
}
export function forgetMyTour(code) {
  localStorage.setItem(LOCAL, JSON.stringify(loadMyTours().filter((x) => x.code !== code)));
}
export const myTour = (code) => loadMyTours().find((x) => x.code === code) ?? null;

// ---------------------------------------------------------------- stato dai record

const STRUCT = new Set(["swiss", "single", "double"]);
const isWins = (w) => Array.isArray(w) && w.length === 2 && w.every((n) => Number.isInteger(n) && n >= 0 && n <= 10);
const roundOf = (id) => (/^s(\d+):/.exec(String(id)) ? +/^s(\d+):/.exec(String(id))[1] : 0);
const isKey = (pk) => typeof pk === "string" && /^[0-9a-f]{64}$/.test(pk);
// Regole di abbinamenti e spareggi dei tornei che partono adesso (quelli già partiti tengono le loro).
export const TOUR_RULES = 2;

/** Il record di un risultato riferito alla partita m (vittorie di a e di b), o null se l'hanno giocata altri due. */
function forMatch(r, m) {
  if (!r || !Array.isArray(r.vs)) return r ?? null; // versioni vecchie: solo l'id
  if (r.vs[0] === m.a && r.vs[1] === m.b) return r;
  if (r.vs[0] === m.b && r.vs[1] === m.a) return { ...r, wins: [r.wins[1], r.wins[0]] };
  return null;
}

/**
 * Il torneo dai record: { info, host, regs, start, players, names, state, results, disputes, drops, readyAt }.
 * host: chiave dell'organizzatore (dal codice, isTourHost). now: per i risultati di un solo giocatore.
 */
export function deriveTour(records, code, host, now = Date.now()) {
  if (!host) return null;
  const fromHost = (type) => records.filter((r) => r.type === type && r.pk === host);
  const info = fromHost("info").filter((r) => STRUCT.has(r.structure) && r.options && typeof r.options === "object").sort((a, b) => b.at - a.at || recordOrder(b, a))[0];
  if (!info) return null;
  const start = fromHost("start").filter((r) => Array.isArray(r.players)).sort((a, b) => a.at - b.at || recordOrder(a, b))[0] ?? null;
  const kicked = new Set(fromHost("kick").map((r) => r.id));
  // Tornei a premi: gli arbitri sorteggiati dall'host (prize/arbiters.js). Un arbitro non può giocare.
  const arbRec = fromHost("arbiters").filter((r) => Array.isArray(r.list) && r.list.length >= 3 && r.list.length <= 5 && Number.isInteger(r.threshold)).sort((a, b) => a.at - b.at || recordOrder(a, b))[0];
  const arbiters = arbRec
    ? {
        list: arbRec.list.filter((a) => a && /^[0-9a-f]{64}$/.test(a.pk)).map((a) => ({ pk: a.pk, name: String(a.name ?? "").slice(0, 40) || "Arbiter", score: Math.max(0, Math.min(100, Math.round(+a.score) || 0)) })),
        threshold: Math.max(2, Math.min(5, arbRec.threshold)),
        at: arbRec.at,
      }
    : null;
  for (const a of arbiters?.list ?? []) kicked.add(a.pk);
  // Iscrizioni: l'ultima di ogni giocatore (unreg la toglie); dopo l'inizio contano solo quelle dello start.
  const regs = new Map();
  for (const r of records.filter((x) => x.type === "reg" || x.type === "unreg").sort((a, b) => a.at - b.at || recordOrder(a, b))) {
    if (start && r.at > start.at) continue;
    if (r.type === "reg" && kicked.has(r.pk)) continue;
    if (r.type === "reg" && typeof r.hash === "string") regs.set(r.pk, { pk: r.pk, name: String(r.name ?? "").slice(0, 40) || "Duelist", hash: r.hash, cards: typeof r.cards === "string" && /^[0-9a-f]{64}$/.test(r.cards) ? r.cards : null, at: regs.get(r.pk)?.at ?? r.at });
    else regs.delete(r.pk);
  }
  const players = start ? [...new Set(start.players.filter((p) => typeof p === "string" && /^[0-9a-f]{64}$/.test(p)))] : [...regs.values()].sort((a, b) => a.at - b.at).map((r) => r.pk);
  // Mazzo cambiato mentre il torneo partiva: il record nuovo non vale e ha preso il posto di quello di prima, che
  // resta nello start.
  const kept = start?.regs && typeof start.regs === "object" ? start.regs : {};
  for (const pk of start ? players : []) {
    const k = kept[pk];
    if (!regs.has(pk) && !kicked.has(pk) && isKey(k?.hash)) regs.set(pk, { pk, name: String(start.names?.[pk] ?? "").slice(0, 40) || "Duelist", hash: k.hash, cards: isKey(k.cards) ? k.cards : null, at: start.at });
  }
  const names = new Map([...regs.values()].map((r) => [r.pk, r.name]));
  for (const [pk, n] of Object.entries(start?.names && typeof start.names === "object" ? start.names : {})) names.set(pk, String(n).slice(0, 40));
  const out = { info, host, regs, start, players, names, arbiters, results: new Map(), disputes: [], drops: new Map(), state: null, cancel: null, endAt: null };
  // Torneo a premi annullato: dall'organizzatore, o da un arbitro quando quelli collegati non bastano più per firmare.
  if (arbiters) out.cancel = records.filter((r) => r.type === "cancel" && (r.pk === host || (r.why === "arbiters" && arbiters.list.some((a) => a.pk === r.pk)))).sort(recordOrder)[0] ?? null;
  if (!start) return out;
  const isPlayer = new Set(players);
  const dropRecs = records.filter((x) => x.type === "drop" && isPlayer.has(x.pk)).sort(recordOrder);
  // Tornei a premi: i risultati li firma l'arbitro che ha eseguito il duello (prize/arbiter-desk.js); l'host non
  // decide, i giocatori possono solo concedere (ritiro).
  const decided = arbiters ? new Map() : new Map(fromHost("decide").filter((r) => isWins(r.wins)).map((r) => [r.id, r]));
  const arbSet = new Set(arbiters?.list.map((a) => a.pk) ?? []);
  const byArb = new Map();
  // Due arbitri con risultati diversi: il primo, e nello stesso secondo l'ordine dei record (uguale per tutti).
  for (const r of records.filter((x) => x.type === "result" && arbSet.has(x.pk) && isWins(x.wins) && typeof x.id === "string").sort(recordOrder)) byArb.set(r.id, [...(byArb.get(r.id) ?? []), r]);
  const byId = new Map();
  const ownRound = new Map(); // giocatore → ultimo turno svizzero di cui ha mandato un risultato
  for (const r of records.filter((x) => x.type === "result" && isPlayer.has(x.pk)).sort(recordOrder)) {
    if (!isWins(r.wins) || typeof r.id !== "string") continue;
    byId.set(r.id, [...(byId.get(r.id) ?? []), r]);
    ownRound.set(r.pk, Math.max(ownRound.get(r.pk) ?? 0, roundOf(r.id)));
  }
  // Chi ha giocato nel tabellone finale secondo l'avversario (o l'arbitro): era in gioco anche se il suo ritiro dice
  // una data precedente.
  const sawBy = new Map(); // evento del risultato → [{ pk, at }]
  for (const r of records.filter((x) => x.type === "saw" && (isPlayer.has(x.pk) || x.pk === host))) sawBy.set(r.id, [...(sawBy.get(r.id) ?? []), { pk: r.pk, at: r.created * 1000 }]);
  /** Da quando si conosce il risultato r (ms): visto qui o, se qui non si sa, da un altro partecipante. */
  const knownAt = (r) => {
    if (!r.unsure) return r.seen ?? 0;
    const others = (sawBy.get(r.eid) ?? []).filter((x) => x.pk !== r.pk).map((x) => x.at);
    // Un risultato di un turno svizzero dopo, mandato da un altro: quel turno era già finito.
    const round = roundOf(r.id);
    if (round) for (const list of byId.values()) for (const x of list) if (x.pk !== r.pk && roundOf(x.id) > round) others.push(x.created * 1000);
    return Math.min(r.seen, ...others);
  };
  out.witnessed = (r) => (sawBy.get(r.eid) ?? []).some((x) => x.pk !== r.pk);
  const inCut = new Set();
  for (const r of records.filter((x) => x.type === "result" && /^t/.test(String(x.id)) && Array.isArray(x.vs) && (arbiters ? arbSet : isPlayer).has(x.pk))) for (const pk of r.vs) if (pk !== r.pk) inCut.add(pk);
  const totalRounds = info.structure === "swiss" ? info.rounds || swissRounds(players.length) : 0;
  // Un ritiro non toglie un giocatore dai turni già cominciati (cambierebbero gli abbinamenti di tutti): vale almeno
  // dal turno dei suoi risultati e da quello in corso quando l'ha pubblicato. rounds + 1 = tabellone finale cominciato.
  const roundStart = []; // turno → quando è cominciato (ms); dopo l'ultimo, l'inizio del tabellone finale
  const dropsNow = () => {
    const d = new Map();
    for (const r of dropRecs) {
      const byTime = roundStart.filter((at) => at != null && at < r.created * 1000).length;
      d.set(r.pk, Math.max(Math.min(totalRounds, Math.max(0, Math.round(+r.after) || 0)), Math.min(totalRounds, ownRound.get(r.pk) ?? 0), byTime, inCut.has(r.pk) ? totalRounds + 1 : 0));
    }
    return d;
  };
  let drops = new Map();
  // I risultati dipendono dalle partite (chi è a e chi è b): si calcola lo stato a passi finché non cambia più.
  // Il seme si ricalcola qui (non si prende quello dell'host): nessuno lo sceglie.
  const t = { structure: info.structure, rounds: info.rounds || 0, topCut: info.topCut || 0, players, seed: tourSeed(code, players), rules: start.rules >= TOUR_RULES ? TOUR_RULES : 1 };
  const doneAt = new Map(); // id → quando il risultato è diventato valido (ms)
  let results = new Map();
  let state = null;
  const startAt = start.created * 1000;
  // Da quando si può giocare una partita: turno svizzero r = l'ultimo risultato del turno prima; tabellone = l'ultimo
  // risultato delle partite da cui arrivano i giocatori (primo round del top cut: dell'ultimo turno svizzero).
  const readyAt = (m) => {
    if (m.stage === "swiss") return roundStart[m.round - 1] ?? startAt;
    const src = (m.src ?? []).map((x) => x?.winner ?? x?.loser).filter(Boolean);
    return Math.max(startAt, (totalRounds && roundStart[totalRounds]) || 0, ...src.map((id) => doneAt.get(id) ?? 0));
  };
  for (let i = 0; i < 300; i++) {
    drops = dropsNow();
    state = tournamentState(t, results, drops);
    const sw = state.swissMatches ?? state.matches ?? [];
    roundStart.length = 0;
    for (let r = 1; r <= (state.rounds ? state.rounds + 1 : 0); r++) {
      const prev = sw.filter((x) => x.round === r - 1);
      roundStart[r - 1] = r === 1 ? startAt : roundStart[r - 2] != null && prev.length && prev.every((x) => !x.b || results.has(x.id) || !x.a) ? Math.max(roundStart[r - 2], ...prev.map((x) => doneAt.get(x.id) ?? 0)) : null;
    }
    // Il turno nuovo cambia i ritiri (e quindi i suoi abbinamenti): prima si rifà lo stato, poi si leggono i risultati.
    if (!sameDrops(dropsNow(), drops)) continue;
    const matches = [...(state.swissMatches ?? state.matches ?? []), ...(state.bracket ?? [])];
    const next = new Map(results);
    const disputes = [];
    out.pendingSingle = [];
    for (const m of matches) {
      if (!m.a || !m.b || next.has(m.id)) continue;
      const ready = readyAt(m);
      // Quando il risultato è diventato valido: mai prima che la partita si potesse giocare (le date le scrive chi manda).
      const finish = (at) => doneAt.set(m.id, Math.max(ready, at));
      const d = forMatch(decided.get(m.id), m);
      if (d) {
        next.set(m.id, { wins: d.wins, by: "host" });
        finish(d.created * 1000);
        continue;
      }
      const recs = (byId.get(m.id) ?? []).filter((r) => r.pk === m.a || r.pk === m.b).map((r) => forMatch(r, m)).filter(Boolean);
      const concedes = (r) => r.why === "drop" && ((r.pk === m.a && r.wins[0] < r.wins[1]) || (r.pk === m.b && r.wins[1] < r.wins[0]));
      // Ritirato senza aver giocato: la partita è persa anche se non c'è il record della resa (si sono ritirati tutti e
      // due: la perde il primo). Nel tabellone ci pensa già resolveBracket.
      const quit = dropRecs.find((r) => r.pk === m.a || r.pk === m.b);
      const dropLoss = () => {
        if (m.stage === "swiss") next.set(m.id, { wins: quit.pk === m.a ? [0, 2] : [2, 0], why: "drop" });
        finish(quit.created * 1000);
      };
      if (arbiters) {
        const ar = (byArb.get(m.id) ?? []).map((r) => forMatch(r, m)).find(Boolean);
        // Ritiro: chi si ritira concede la partita (il suo record la dà vinta all'avversario).
        const use = ar ?? recs.find(concedes);
        if (use) {
          next.set(m.id, { wins: use.wins, why: use.why, by: ar ? "arbiter" : undefined });
          finish(use.created * 1000);
        } else if (quit) dropLoss();
        continue;
      }
      if (quit && recs.every(concedes)) {
        dropLoss();
        continue;
      }
      if (!recs.length) continue;
      // D'accordo sul vincitore (o sul pareggio) basta: il punteggio è quello di chi ha perso.
      const side = (w) => Math.sign(w[0] - w[1]);
      const same = recs.every((r) => side(r.wins) === side(recs[0].wins));
      const loser = side(recs[0].wins) > 0 ? m.b : side(recs[0].wins) < 0 ? m.a : null;
      const rec = recs.find((r) => r.pk === loser) ?? recs[0];
      const times = recs.map((r) => r.created * 1000);
      if (!same) disputes.push({ match: m, records: recs });
      else if (recs.length === 2 || now - Math.max(knownAt(recs[0]), ...times) > SINGLE_RESULT_MS) {
        next.set(m.id, { wins: rec.wins, why: rec.why });
        // La conferma arrivata dopo i 10 minuti non sposta in avanti un risultato che valeva già.
        const alone = Math.max(ready, Math.min(...times)) + SINGLE_RESULT_MS;
        finish(recs.length === 2 ? Math.min(alone, Math.max(...times)) : alone);
      }
      else out.pendingSingle = [...(out.pendingSingle ?? []), { match: m, record: recs[0] }];
    }
    out.disputes = disputes;
    if (next.size === results.size && sameDrops(dropsNow(), drops)) break;
    results = next;
  }
  out.drops = drops;
  out.results = results;
  out.state = state;
  // Per il tempo del turno e l'assenza dell'avversario.
  out.readyAt = readyAt;
  // Fine del torneo (secondi): quando è diventato valido l'ultimo risultato.
  if (state.done) out.endAt = Math.floor(Math.max(startAt, ...[...(state.swissMatches ?? state.matches ?? []), ...(state.bracket ?? [])].map((m) => doneAt.get(m.id) ?? 0)) / 1000);
  out.seed = t.seed;
  return out;
}

const sameDrops = (a, b) => a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);

/** Seme del torneo: dalle chiavi di tutti gli iscritti e dal codice (nessuno lo sceglie da solo). */
export const tourSeed = (code, players) => String(hashSeed(`${cleanCode(code)}|${[...players].sort().join(",")}`));

// ---------------------------------------------------------------- elenco pubblico

const LIST_TAG = "helios-tcg-list";
let ownPool = null;
const pool = () => sharedPool() ?? (ownPool ??= new SimplePool({ enablePing: true, enableReconnect: true }));

/** Annuncio pubblico del torneo (iscrizioni aperte): codice, nome, regole in breve; open = false lo toglie. */
export async function publishListing(code, data, open = true) {
  const { sk } = identity();
  const ev = finalizeEvent({ kind: 30078, created_at: Math.floor(Date.now() / 1000), tags: [["d", `${LIST_TAG}:${cleanCode(code)}`], ["t", LIST_TAG]], content: JSON.stringify({ v: 1, code: cleanCode(code), open, ...data }) }, fromHex(sk));
  await Promise.allSettled(pool().publish(eloRelays(), ev));
}

/** Tornei pubblici con le iscrizioni aperte (annunciati nelle ultime 48 ore). */
export async function fetchListings() {
  const since = Math.floor(Date.now() / 1000) - 48 * 3600;
  const evs = await pool().querySync(eloRelays(), { kinds: [30078], "#t": [LIST_TAG], since, limit: 300 }, { maxWait: 6000 }).catch(() => []);
  const by = new Map();
  for (const ev of evs) {
    if (!verifyEvent(ev)) continue;
    try {
      const d = JSON.parse(ev.content);
      if (!d?.code || typeof d.name !== "string") continue;
      const k = `${ev.pubkey}|${d.code}`;
      if (!by.has(k) || by.get(k).created < ev.created_at) by.set(k, { ...d, host: ev.pubkey, created: ev.created_at });
    } catch {
      /* annuncio non leggibile */
    }
  }
  return [...by.values()].filter((d) => d.open).sort((a, b) => b.created - a.created);
}

// ---------------------------------------------------------------- torneo dal vivo

const HERE_MS = 15000;
const CHALLENGE_MS = 45000;
const rid = () => Math.random().toString(36).slice(2, 10);

// Risultati visti da questo browser: { [codice]: { at (ultima volta che ero aggiornato), ids: { evento: ms },
// unsure: { evento: 1 } } }. Un risultato mai visto con una data precedente a `at` è stato pubblicato (o è arrivato)
// dopo: per i 10 minuti della contestazione vale quando l'ho visto. Con una data di quando il torneo qui era chiuso non
// si sa se è vera (unsure): vale quando l'ho visto, o prima se lo dice un altro partecipante (deriveTour, knownAt).
const SEEN = "ygoweb.tcgSeen";
const SEEN_MARGIN_MS = 60 * 1000; // orologi poco diversi e ritardo dei relay
export function seenStore(code) {
  const read = () => {
    try {
      const v = JSON.parse(localStorage.getItem(SEEN) || "{}");
      return v && typeof v === "object" ? v : {};
    } catch {
      return {};
    }
  };
  const mine = { at: 0, ids: {}, unsure: {}, ...read()[code] };
  return {
    /** Segna sui risultati quando sono arrivati (campo locale `seen`); synced: ero aggiornato fino ad adesso. */
    mark(recs, synced, now = Date.now()) {
      for (const r of recs) {
        if (r.type !== "result" || !r.eid) continue;
        const made = r.created * 1000;
        if (mine.ids[r.eid] == null) {
          const live = now - mine.at < SEEN_MARGIN_MS; // torneo aperto e aggiornato fino a un attimo fa
          mine.ids[r.eid] = live && made >= mine.at - SEEN_MARGIN_MS ? made : now;
          if (!live && made >= mine.at - SEEN_MARGIN_MS && now - made > SEEN_MARGIN_MS) mine.unsure[r.eid] = 1;
        }
        r.seen = mine.ids[r.eid];
        r.unsure = !!mine.unsure[r.eid];
      }
      if (synced) mine.at = Math.max(mine.at, now);
    },
    save() {
      try {
        const all = Object.entries({ ...read(), [code]: mine }).sort((a, b) => b[1].at - a[1].at);
        localStorage.setItem(SEEN, JSON.stringify(Object.fromEntries(all.slice(0, 20))));
      } catch {
        /* storage pieno: vale finché la pagina è aperta */
      }
    },
  };
}

// Presenza provata: chi entra nella stanza dichiara la sua chiave ("here") e la prova firmando un numero scelto da chi
// lo chiede ("who" → "iam"). La firma vale solo in questa stanza, per questo numero e tra questi due collegamenti:
// non si può riusare con altri né girare a qualcun altro.
const WHO_MS = 10000;
const hereProof = (room, nonce, prover, asker, pk) => sha256Hex(`helios-tcg-here-v1|${room}|${nonce}|${prover}|${asker}|${pk}`);
const isNonce = (n) => typeof n === "string" && /^[0-9a-f]{32}$/.test(n);

/**
 * Apre il torneo `code`: record dai relay (e i nuovi mentre è aperto), presenza nella stanza dal vivo, sfide.
 * hooks: { update(), challenged(pk) → Promise<bool>, play(link, host, pk) → Promise }. Restituisce il controller.
 */
export function openTcgTour(code, hooks) {
  const t = { code: cleanCode(code), hooks, records: [], tour: null, presence: new Map(), peers: new Map(), waiting: new Map(), busy: false, closed: false, synced: false, status: "Connecting to the relays…" };
  let keys = null;
  let net = null;
  let sub = null;
  let timer = 0;
  const me = () => identity().pk;
  const seen = seenStore(t.code);
  const asked = new Map(); // collegamento → { nonce, at }: prova chiesta
  // Record nuovi. Aggiornato = primo scaricamento riuscito (c'è almeno l'info del torneo).
  const addRecords = (recs, synced = t.synced) => {
    t.records = latest([...t.records, ...recs]);
    seen.mark(recs, synced && t.records.some((r) => r.type === "info"));
    seen.save();
  };
  // Risultati di un solo giocatore: chi li vede lo testimonia (record saw), per chi aprirà il torneo dopo. Ognuno aspetta
  // un tempo un po' diverso, così di solito pubblica uno solo.
  const attested = new Set();
  const delay = SAW_MS * (1 + Math.random());
  const witness = () => {
    const tour = t.tour;
    if (!t.synced || !tour?.start || tour.arbiters || !(tour.players.includes(me()) || tour.host === me())) return;
    for (const { record: r } of tour.pendingSingle ?? []) {
      if (!r.eid || r.pk === me() || attested.has(r.eid) || tour.witnessed(r) || Date.now() - (r.seen ?? Date.now()) < delay) continue;
      attested.add(r.eid);
      t.publish({ type: "saw", id: r.eid }).catch(() => attested.delete(r.eid));
    }
  };
  const update = () => !t.closed && t.hooks.update?.();
  const recompute = () => {
    if (!t.host) return update();
    t.tour = deriveTour(t.records, t.code, t.host);
    update();
  };
  const merge = (recs) => {
    addRecords(recs);
    recompute();
  };
  const here = (to = null) => {
    const msg = { t: "here", pk: me(), busy: t.busy };
    if (to) net?.send(to, msg);
    else net?.broadcast(msg);
  };
  t.close = () => {
    if (t.closed) return;
    t.closed = true;
    clearInterval(timer);
    sub?.close();
    net?.leave();
  };
  t.setBusy = (b) => {
    t.busy = b;
    here();
  };
  t.publish = async (rec) => {
    keys ??= await tourKeys(t.code);
    const ev = await publishRecord(keys, rec);
    if (rec.type === "info" && !t.host && (await isTourHost(t.code, me()))) t.host = me();
    merge([openRecord(keys, ev)].filter(Boolean));
    net?.broadcast({ t: "rec" });
  };
  t.online = (pk) => pk === me() || t.presence.has(pk);
  /** Messaggio a un partecipante collegato alla stanza (false se non c'è). */
  t.sendTo = (pk, msg) => {
    const p = t.presence.get(pk);
    if (!p || !net) return false;
    net.send(p.peer, msg);
    return true;
  };
  t.challenge = async (pk) => {
    const p = t.presence.get(pk);
    const name = t.tour?.names.get(pk) ?? "Your opponent";
    if (!p || !net) return t.hooks.toast?.(`${name} is not online`);
    if (p.busy) return t.hooks.toast?.(`${name} is busy`);
    const id = rid();
    t.setBusy(true);
    t.status = `Waiting for ${name} to accept…`;
    update();
    net.send(p.peer, { t: "ch", id, pk: me() });
    const answer = await new Promise((resolve) => {
      t.waiting.set(id, resolve);
      setTimeout(() => resolve({ ok: false, why: "no answer" }), CHALLENGE_MS);
    });
    t.waiting.delete(id);
    if (!answer.ok) {
      t.setBusy(false);
      t.status = "";
      update();
      return t.hooks.toast?.(`${name} did not accept${answer.why ? ` (${answer.why})` : ""}`);
    }
    const iceServers = await resolveIceServers().catch(() => []);
    const c = connectViaNostr({ room: null, iceServers, forceRelay: settings.forceRelay, onStatus: (s) => ((t.status = s), update()) });
    const roomCode = await c.room;
    net.send(p.peer, { t: "ch-go", id, code: roomCode });
    await duel(c, true, pk);
  };
  const duel = async (c, host, pk) => {
    let link;
    try {
      ({ link } = await Promise.race([c.ready, new Promise((_, rej) => setTimeout(() => rej(new Error("The connection did not open")), 60000))]));
    } catch (e) {
      c.cancel();
      t.setBusy(false);
      t.status = "";
      update();
      return t.hooks.toast?.(`Match not started: ${e.message}`);
    }
    t.status = "";
    await t.hooks.play(link, host, pk);
    t.setBusy(false);
  };
  const onMessage = async (msg, from) => {
    if (!msg || t.closed) return;
    switch (msg.t) {
      case "here": {
        if (!isKey(msg.pk) || msg.pk === me()) return;
        // Chiave non ancora provata da questo collegamento: si chiede la firma e per ora non conta.
        if (t.peers.get(from) !== msg.pk) {
          const old = asked.get(from);
          if (old && Date.now() - old.at < WHO_MS) return;
          const nonce = newSalt();
          asked.set(from, { nonce, at: Date.now() });
          net?.send(from, { t: "who", n: nonce });
          return;
        }
        t.presence.set(msg.pk, { peer: from, busy: !!msg.busy, at: Date.now() });
        update();
        break;
      }
      case "who": {
        if (!isNonce(msg.n) || !net) return;
        const pk = me();
        const sig = await signHash(await hereProof(net.code, msg.n, net.selfId, from, pk));
        net?.send(from, { t: "iam", pk, busy: t.busy, sig });
        break;
      }
      case "iam": {
        const ask = asked.get(from);
        if (!ask || !net || !isKey(msg.pk) || msg.pk === me()) return;
        asked.delete(from); // un numero vale per una sola risposta
        if (!(await verifyHash(msg.sig, await hereProof(net.code, ask.nonce, from, net.selfId, msg.pk), msg.pk))) return;
        if (t.closed || !net.peers().includes(from)) return; // uscito mentre si controllava
        const before = t.peers.get(from);
        if (before && before !== msg.pk && t.presence.get(before)?.peer === from) t.presence.delete(before);
        const fresh = !t.presence.has(msg.pk);
        t.peers.set(from, msg.pk);
        t.presence.set(msg.pk, { peer: from, busy: !!msg.busy, at: Date.now() });
        if (fresh) here(from);
        update();
        break;
      }
      case "rec":
        if (keys) fetchRecords(keys, ANYONE).then(async (recs) => {
          addRecords(recs);
          await t.findHost?.();
          recompute();
        });
        break;
      case "ch": {
        const pk = t.peers.get(from);
        if (!pk) return;
        if (t.busy) return net.send(from, { t: "ch-no", id: msg.id, why: "busy" });
        t.setBusy(true);
        const ok = await t.hooks.challenged(pk);
        net.send(from, ok ? { t: "ch-ok", id: msg.id } : { t: "ch-no", id: msg.id, why: "" });
        if (!ok) return t.setBusy(false);
        t.status = "Waiting for the Duel room…";
        update();
        t.pendingGo = { id: msg.id, pk };
        setTimeout(() => {
          if (t.pendingGo?.id !== msg.id) return;
          t.pendingGo = null;
          t.setBusy(false);
          t.status = "";
          update();
        }, 30000);
        break;
      }
      case "ch-ok":
        t.waiting.get(msg.id)?.({ ok: true });
        break;
      case "ch-no":
        t.waiting.get(msg.id)?.({ ok: false, why: msg.why });
        break;
      default:
        // Altri messaggi (es. i duelli eseguiti dall'arbitro, prize/arbiter-desk.js): a chi apre il torneo.
        if (typeof msg.t === "string" && msg.t.startsWith("arb-")) t.hooks.message?.(msg, t.peers.get(from) ?? null);
        break;
      case "ch-go": {
        if (t.pendingGo?.id !== msg.id || t.peers.get(from) !== t.pendingGo.pk) return;
        const pk = t.pendingGo.pk;
        t.pendingGo = null;
        const iceServers = await resolveIceServers().catch(() => []);
        const c = connectViaNostr({ room: msg.code, iceServers, forceRelay: settings.forceRelay, onStatus: (s) => ((t.status = s), update()) });
        await duel(c, false, pk);
        break;
      }
    }
  };
  (async () => {
    keys = await tourKeys(t.code);
    republish(keys).catch(() => {});
    // L'organizzatore: chi tra gli autori dei record ha la chiave scritta nel codice.
    t.findHost = async () => {
      if (t.host) return;
      for (const pk of new Set(t.records.filter((r) => r.type === "info").map((r) => r.pk))) if (await isTourHost(t.code, pk)) t.host = pk;
    };
    fetchRecords(keys, ANYONE).then(async (recs) => {
      addRecords(recs, true);
      await t.findHost();
      t.synced = true;
      t.status = "";
      recompute();
    });
    sub = watchRecords(keys, ANYONE, async (rec) => {
      addRecords([rec]);
      if (rec.type === "info") await t.findHost();
      recompute();
    });
    const iceServers = await resolveIceServers().catch(() => []);
    if (t.closed) return;
    net = await openDraftRoom({ code: keys.room, iceServers, forceRelay: settings.forceRelay });
    if (t.closed) return net.leave();
    net.on(onMessage);
    net.onJoin((peer) => here(peer));
    net.onLeave((peer) => {
      const pk = t.peers.get(peer);
      t.peers.delete(peer);
      asked.delete(peer);
      if (pk && t.presence.get(pk)?.peer === peer) t.presence.delete(pk);
      update();
    });
    here();
    timer = setInterval(() => {
      if (!t.busy && !t.hooks.alive?.()) return t.close();
      here();
      for (const [pk, p] of t.presence) if (Date.now() - p.at > HERE_MS * 3) t.presence.delete(pk);
      addRecords([]);
      // I risultati di un solo giocatore diventano validi col tempo: si ricalcola.
      recompute();
      witness();
    }, HERE_MS);
  })().catch((e) => {
    t.status = `Tournament offline: ${e.message}`;
    update();
  });
  return t;
}
