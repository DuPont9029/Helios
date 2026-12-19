// Torneo TCG/OCG sui relay Nostr: nessun server. Ogni cosa è un record firmato con l'identità di chi lo pubblica e
// cifrato con una chiave che si ricava dal codice del torneo (chi ha il codice legge e partecipa), come i record del
// torneo dei draft (tournament-store.js). Dai record ogni client calcola lo stesso torneo (tour/logic.js).
//
// Record (type, id):
//   info   (host)    nome, struttura, regole, turni, top cut, tempo del turno, massimo di giocatori, pubblico
//   reg    (chiunque) iscrizione: nome e impronta della decklist (sha256 di Main/Extra/Side + sale); unreg la toglie
//   start  (host)    i giocatori, nell'ordine di iscrizione: da qui il torneo è chiuso e il seme è fissato
//   result (giocatori) { id partita, wins: [di a, di b], why? }: lo pubblicano tutti e due a partita finita
//   decide (host)    risultato deciso dall'host (contestazioni)
//   drop   (giocatori) ritiro dopo il turno `after`
// L'host è chi ha pubblicato per primo l'info del torneo (prima di dare il codice a qualcuno).
//
// Un risultato vale: deciso dall'host; oppure uguale da tutti e due; oppure di uno solo e senza risposta da 10 minuti
// (es. l'avversario non si è presentato o se n'è andato). Due risultati diversi = contestazione, decide l'host.
import { publishRecord, fetchRecords, watchRecords, republish, latest } from "./tournament-store.js";
import { identity, sha256Hex, fromHex } from "./identity.js";
import { openDraftRoom } from "./draft-room.js";
import { resolveIceServers } from "./signaling.js";
import { connectViaNostr } from "./nostr-room.js";
import { settings } from "../data/settings.js";
import { tournamentState, hashSeed } from "../tour/logic.js";
import { SimplePool } from "nostr-tools/pool";
import { finalizeEvent, verifyEvent } from "nostr-tools/pure";
import { eloRelays } from "./elo.js";
import { sharedPool } from "./social.js";

export const NO_SHOW_MS = 10 * 60 * 1000;
export const SINGLE_RESULT_MS = 10 * 60 * 1000;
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

/**
 * Il torneo dai record: { info, host, regs, start, players, names, state, results, disputes, drops, readyAt }.
 * host: chiave dell'organizzatore (dal codice, isTourHost). now: per i risultati di un solo giocatore.
 */
export function deriveTour(records, code, host, now = Date.now()) {
  if (!host) return null;
  const fromHost = (type) => records.filter((r) => r.type === type && r.pk === host);
  const info = fromHost("info").filter((r) => STRUCT.has(r.structure) && r.options && typeof r.options === "object").sort((a, b) => b.at - a.at)[0];
  if (!info) return null;
  const start = fromHost("start").filter((r) => Array.isArray(r.players)).sort((a, b) => a.at - b.at)[0] ?? null;
  const kicked = new Set(fromHost("kick").map((r) => r.id));
  // Tornei a premi: gli arbitri sorteggiati dall'host (prize/arbiters.js). Un arbitro non può giocare.
  const arbRec = fromHost("arbiters").filter((r) => Array.isArray(r.list) && r.list.length >= 3 && r.list.length <= 5 && Number.isInteger(r.threshold)).sort((a, b) => a.at - b.at)[0];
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
  for (const r of records.filter((x) => x.type === "reg" || x.type === "unreg").sort((a, b) => a.at - b.at)) {
    if (start && r.at > start.at) continue;
    if (r.type === "reg" && kicked.has(r.pk)) continue;
    if (r.type === "reg" && typeof r.hash === "string") regs.set(r.pk, { pk: r.pk, name: String(r.name ?? "").slice(0, 40) || "Duelist", hash: r.hash, cards: typeof r.cards === "string" && /^[0-9a-f]{64}$/.test(r.cards) ? r.cards : null, at: regs.get(r.pk)?.at ?? r.at });
    else regs.delete(r.pk);
  }
  const players = start ? [...new Set(start.players.filter((p) => typeof p === "string" && /^[0-9a-f]{64}$/.test(p)))] : [...regs.values()].sort((a, b) => a.at - b.at).map((r) => r.pk);
  const names = new Map([...regs.values()].map((r) => [r.pk, r.name]));
  for (const [pk, n] of Object.entries(start?.names && typeof start.names === "object" ? start.names : {})) names.set(pk, String(n).slice(0, 40));
  const out = { info, host, regs, start, players, names, arbiters, results: new Map(), disputes: [], drops: new Map(), state: null };
  if (!start) return out;
  const isPlayer = new Set(players);
  const dropRecs = records.filter((x) => x.type === "drop" && isPlayer.has(x.pk));
  // Tornei a premi: i risultati li firma l'arbitro che ha eseguito il duello (prize/arbiter-desk.js); l'host non
  // decide, i giocatori possono solo concedere (ritiro).
  const decided = arbiters ? new Map() : new Map(fromHost("decide").filter((r) => isWins(r.wins)).map((r) => [r.id, r]));
  const arbSet = new Set(arbiters?.list.map((a) => a.pk) ?? []);
  const byArb = new Map();
  for (const r of records.filter((x) => x.type === "result" && arbSet.has(x.pk) && isWins(x.wins) && typeof x.id === "string").sort((a, b) => a.created - b.created)) if (!byArb.has(r.id)) byArb.set(r.id, r);
  const byId = new Map();
  const ownRound = new Map(); // giocatore → ultimo turno svizzero di cui ha mandato un risultato
  for (const r of records.filter((x) => x.type === "result" && isPlayer.has(x.pk))) {
    if (!isWins(r.wins) || typeof r.id !== "string") continue;
    byId.set(r.id, [...(byId.get(r.id) ?? []), r]);
    ownRound.set(r.pk, Math.max(ownRound.get(r.pk) ?? 0, roundOf(r.id)));
  }
  // Un ritiro non toglie un giocatore dai turni già cominciati (cambierebbero gli abbinamenti di tutti): vale almeno
  // dal turno dei suoi risultati e da quello in corso quando l'ha pubblicato.
  const roundStart = []; // turno → quando è cominciato (ms)
  const dropsNow = () => {
    const d = new Map();
    for (const r of dropRecs) {
      const byTime = roundStart.filter((at) => at != null && at <= r.created * 1000).length;
      d.set(r.pk, Math.max(Math.max(0, Math.round(+r.after) || 0), ownRound.get(r.pk) ?? 0, byTime));
    }
    return d;
  };
  let drops = new Map();
  // I risultati dipendono dalle partite (chi è a e chi è b): si calcola lo stato a passi finché non cambia più.
  // Il seme si ricalcola qui (non si prende quello dell'host): nessuno lo sceglie.
  const t = { structure: info.structure, rounds: info.rounds || 0, topCut: info.topCut || 0, players, seed: tourSeed(code, players) };
  const doneAt = new Map(); // id → quando il risultato è diventato valido (ms)
  let results = new Map();
  let state = null;
  const startAt = start.created * 1000;
  for (let i = 0; i < 300; i++) {
    drops = dropsNow();
    state = tournamentState(t, results, drops);
    const sw = state.swissMatches ?? state.matches ?? [];
    roundStart.length = 0;
    for (let r = 1; r <= (state.rounds ?? 0); r++) {
      const prev = sw.filter((x) => x.round === r - 1);
      roundStart[r - 1] = r === 1 ? startAt : prev.length && prev.every((x) => !x.b || doneAt.has(x.id) || !x.a) ? Math.max(startAt, ...prev.map((x) => doneAt.get(x.id) ?? 0)) : null;
    }
    const matches = [...(state.swissMatches ?? state.matches ?? []), ...(state.bracket ?? [])];
    const next = new Map(results);
    const disputes = [];
    out.pendingSingle = [];
    for (const m of matches) {
      if (!m.a || !m.b || next.has(m.id)) continue;
      const d = decided.get(m.id);
      if (d) {
        next.set(m.id, { wins: d.wins, by: "host" });
        doneAt.set(m.id, d.created * 1000);
        continue;
      }
      if (arbiters) {
        const ar = byArb.get(m.id);
        // Ritiro: chi si ritira concede la partita (il suo record la dà vinta all'avversario).
        const conceded = (byId.get(m.id) ?? []).find((r) => r.why === "drop" && ((r.pk === m.a && r.wins[0] < r.wins[1]) || (r.pk === m.b && r.wins[1] < r.wins[0])));
        const use = ar ?? conceded;
        if (use) {
          next.set(m.id, { wins: use.wins, why: use.why, by: ar ? "arbiter" : undefined });
          doneAt.set(m.id, use.created * 1000);
        }
        continue;
      }
      const recs = (byId.get(m.id) ?? []).filter((r) => r.pk === m.a || r.pk === m.b);
      if (!recs.length) continue;
      // D'accordo sul vincitore (o sul pareggio) basta: il punteggio è quello di chi ha perso.
      const side = (w) => Math.sign(w[0] - w[1]);
      const same = recs.every((r) => side(r.wins) === side(recs[0].wins));
      const loser = side(recs[0].wins) > 0 ? m.b : side(recs[0].wins) < 0 ? m.a : null;
      const rec = recs.find((r) => r.pk === loser) ?? recs[0];
      if (!same) disputes.push({ match: m, records: recs });
      else if (recs.length === 2 || now - Math.max(...recs.map((r) => r.created * 1000)) > SINGLE_RESULT_MS) {
        next.set(m.id, { wins: rec.wins, why: rec.why });
        doneAt.set(m.id, Math.max(...recs.map((r) => r.created * 1000)) + (recs.length === 2 ? 0 : SINGLE_RESULT_MS));
      }
      else out.pendingSingle = [...(out.pendingSingle ?? []), { match: m, record: recs[0] }];
    }
    out.disputes = disputes;
    if (next.size === results.size && dropsNow().size === drops.size && [...dropsNow()].every(([k, v]) => drops.get(k) === v)) break;
    results = next;
  }
  out.drops = drops;
  out.results = results;
  out.state = state;
  // Da quando si può giocare una partita (per il tempo del turno e l'assenza dell'avversario): turno svizzero r =
  // l'ultimo risultato del turno prima; tabellone = l'ultimo risultato delle partite da cui arrivano i giocatori.
  const all = [...(state.swissMatches ?? state.matches ?? [])];
  const lastOf = (ids) => Math.max(startAt, ...ids.map((id) => doneAt.get(id) ?? 0));
  out.readyAt = (m) => {
    if (m.stage === "swiss") return lastOf(all.filter((x) => x.round === m.round - 1).map((x) => x.id));
    const src = (m.src ?? []).map((x) => x?.winner ?? x?.loser).filter(Boolean);
    if (src.length) return lastOf(src);
    // Primo round del top cut: dopo l'ultimo turno svizzero.
    return lastOf(all.filter((x) => x.round === state.rounds).map((x) => x.id));
  };
  out.seed = t.seed;
  return out;
}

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
  const update = () => !t.closed && t.hooks.update?.();
  const recompute = () => {
    if (!t.host) return update();
    t.tour = deriveTour(t.records, t.code, t.host);
    update();
  };
  const merge = (recs) => {
    t.records = latest([...t.records, ...recs]);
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
    merge([{ ...rec, at: Date.now(), pk: me(), created: ev.created_at }]);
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
        if (typeof msg.pk !== "string" || msg.pk === me()) return;
        const fresh = !t.presence.has(msg.pk);
        t.peers.set(from, msg.pk);
        t.presence.set(msg.pk, { peer: from, busy: !!msg.busy, at: Date.now() });
        if (fresh) here(from);
        update();
        break;
      }
      case "rec":
        if (keys) fetchRecords(keys, ANYONE).then(async (recs) => {
          t.records = latest([...t.records, ...recs]);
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
        if (t.pendingGo?.id !== msg.id) return;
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
      t.records = latest([...t.records, ...recs]);
      await t.findHost();
      t.synced = true;
      t.status = "";
      recompute();
    });
    sub = watchRecords(keys, ANYONE, async (rec) => {
      t.records = latest([...t.records, rec]);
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
      if (pk && t.presence.get(pk)?.peer === peer) t.presence.delete(pk);
      update();
    });
    here();
    timer = setInterval(() => {
      if (!t.busy && !t.hooks.alive?.()) return t.close();
      here();
      for (const [pk, p] of t.presence) if (Date.now() - p.at > HERE_MS * 3) t.presence.delete(pk);
      // I risultati di un solo giocatore diventano validi col tempo: si ricalcola.
      recompute();
    }, HERE_MS);
  })().catch((e) => {
    t.status = `Tournament offline: ${e.message}`;
    update();
  });
  return t;
}
