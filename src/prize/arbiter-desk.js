// Il banco dell'arbitro: nei tornei a premi le partite le esegue il browser di un arbitro (arbiter-duel.js).
//
// - Il giocatore chiede la partita a un arbitro collegato alla stanza del torneo ("arb-req"); l'arbitro apre una
//   stanza per lui ("arb-go" con il codice) e avvisa l'avversario ("arb-call"), che si collega allo stesso arbitro.
// - La partita è al meglio di N: tra un duello e l'altro il Side Deck, controllato con la decklist registrata.
// - Lo stato della partita (punteggio e duello in corso, con le mosse firmate) si salva sui relay cifrato per gli
//   arbitri: se l'arbitro se ne va, un altro riprende il duello dal salvataggio.
// - Il risultato lo firma l'arbitro (record "result" del torneo): niente risultati dei giocatori né contestazioni.
import { SimplePool } from "nostr-tools/pool";
import { finalizeEvent, verifyEvent } from "nostr-tools/pure";
import * as nip44 from "nostr-tools/nip44";
import { identity, fromHex, sha256Hex } from "../net/identity.js";
import { eloRelays } from "../net/elo.js";
import { sharedPool } from "../net/social.js";
import { openTcgTour, tourKeys, deckHash, deckList, sideErrors, NO_SHOW_MS } from "../net/tcg-tour.js";
import { connectViaNostr } from "../net/nostr-room.js";
import { resolveIceServers } from "../net/signaling.js";
import { validateDeck, banlistByName } from "../deck/deck.js";
import { settings } from "../data/settings.js";
import { DUEL_MODES } from "../core/constants.js";
import { prizeUnlocked } from "./unlock.js";
import { myDuties } from "./duty.js";
import { ArbLink, ArbiterDuel, AWAY_MS, cardsHash } from "./arbiter-duel.js";
import { isCustomCode, useRemoteCards } from "../data/custom-cards.js";

const KIND = 30078;
const SIDE_MS = 5 * 60 * 1000; // tempo per il Side Deck tra un duello e l'altro
const SAVE_MS = 3000;
const SAVED_FRESH_MS = 10 * 60 * 1000;
const DESK_EVERY_MS = 60000;
const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const me = () => identity().pk;

let ownPool = null;
const pool = () => sharedPool() ?? (ownPool ??= new SimplePool({ enablePing: true, enableReconnect: true }));

// ---------------------------------------------------------------- partita corrente e arbitro

/** La partita da giocare di pk (con entrambi i giocatori, senza risultato, pronta), o null. */
export function currentMatch(tour, pk) {
  const st = tour?.state;
  if (!st) return null;
  const all = [...(st.swissMatches ?? st.matches ?? []), ...(st.bracket ?? [])];
  return all.find((x) => (x.a === pk || x.b === pk) && x.a && x.b && !tour.results.has(x.id) && (x.ready ?? x.round === st.round)) ?? null;
}

/** Ordine degli arbitri per una partita (uguale per tutti): il primo collegato la esegue. */
export async function arbiterOrder(tour, matchId) {
  const list = tour?.arbiters?.list.map((a) => a.pk) ?? [];
  const keyed = await Promise.all(list.map(async (pk) => [await sha256Hex(`helios-arb-order|${matchId}|${pk}`), pk]));
  return keyed.sort((a, b) => (a[0] < b[0] ? -1 : 1)).map((x) => x[1]);
}

// ---------------------------------------------------------------- salvataggi cifrati per gli arbitri

const conv = new Map();
const convKey = (pk) => {
  if (!conv.has(pk)) conv.set(pk, nip44.v2.utils.getConversationKey(fromHex(identity().sk), pk));
  return conv.get(pk);
};
const cpD = (keys, id) => `helios-arb:${keys.topic}:${id}`;

async function publishSaved(keys, arbiters, id, data) {
  const k = crypto.getRandomValues(new Uint8Array(32));
  const json = JSON.stringify(data);
  const parts = [];
  // NIP-44 cifra al massimo 64 KB per volta: un duello lungo va in più pezzi.
  for (let i = 0; i < json.length; i += 60000) parts.push(nip44.v2.encrypt(json.slice(i, i + 60000), k));
  const wrap = Object.fromEntries(arbiters.map((pk) => [pk, nip44.v2.encrypt(hex(k), convKey(pk))]));
  const ev = finalizeEvent({ kind: KIND, created_at: Math.floor(Date.now() / 1000), tags: [["d", cpD(keys, id)], ["t", `helios-arb-${keys.topic}`]], content: JSON.stringify({ wrap, parts }) }, fromHex(identity().sk));
  await Promise.allSettled(pool().publish(eloRelays(), ev));
}

/** L'ultimo salvataggio della partita fatto da un arbitro del torneo (che io posso leggere), o null. */
async function fetchSaved(keys, arbiters, id) {
  const evs = await pool().querySync(eloRelays(), { kinds: [KIND], "#d": [cpD(keys, id)], authors: arbiters, limit: 20 }, { maxWait: 5000 }).catch(() => []);
  const good = evs.filter((e) => arbiters.includes(e.pubkey) && verifyEvent(e)).sort((a, b) => b.created_at - a.created_at);
  for (const ev of good) {
    try {
      const { wrap, parts } = JSON.parse(ev.content);
      const k = fromHex(nip44.v2.decrypt(wrap[me()], convKey(ev.pubkey)));
      const data = JSON.parse(parts.map((p) => nip44.v2.decrypt(p, k)).join(""));
      if (data?.match === id) return { ...data, arbiter: ev.pubkey };
    } catch {
      /* salvataggio illeggibile: il prossimo */
    }
  }
  return null;
}

// ---------------------------------------------------------------- una partita (al meglio di N)

// Duelli che chiudono tutta la partita: chi esce, o una carta che fa vincere il Match ("Victory Dragon").
const MATCH_END = new Set(["left", "match"]);

class Forfeit extends Error {
  constructor(i, why) {
    super(why);
    this.who = i;
  }
}

/** Tempo del turno finito mentre si preparava un altro duello (Side Deck): la partita si chiude col punteggio. */
class RoundOver extends Error {}

export class ArbiterMatch {
  constructor({ code, room, m, saved }) {
    this.code = code;
    this.room = room;
    this.m = m;
    this.players = [
      { pk: m.a, link: null },
      { pk: m.b, link: null },
    ];
    this.seen = [false, false];
    this.wins = saved?.wins ?? [0, 0];
    this.game = saved?.game ?? 0;
    this.lastLoser = saved?.lastLoser ?? null;
    // Duelli finiti (replay e mia parte del seed): ai giocatori solo a partita finita.
    this.games = saved?.games ?? [];
    this.resumeCp = saved?.cp ?? null;
    this.attachWait = [[], []];
    this.duel = null;
    this.done = false;
    this.saveTimer = 0;
  }

  get tour() {
    return this.room.tour;
  }
  get need() {
    return Math.ceil((this.tour?.info.options.bestOf ?? 1) / 2);
  }

  /** Il giocatore i si è collegato (anche di nuovo, dopo uno scollegamento). */
  attach(i, al) {
    this.seen[i] = true;
    const d = this.duel;
    if (this.resumeCp || (d && (d.started || this.resuming) && !d.over)) {
      // Duello in corso (o da riprendere): si legge il suo "hello" e riceve lo stato attuale.
      al.next("a-hello", AWAY_MS)
        .then(() => {
          if (this.duel && !this.duel.over) this.duel.rejoin(i, al);
          else this.players[i].link = al;
        })
        .catch(() => {});
      return;
    }
    const old = this.players[i].link;
    this.players[i].link = al;
    if (old && old !== al && !old.closed) old.close();
    for (const w of this.attachWait[i].splice(0)) w();
  }

  /** Aspetta il collegamento del giocatore i fino a deadline (ms), poi perde la partita. */
  waitAttach(i, deadline) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Forfeit(i, this.seen[i] ? "away" : "noshow")), Math.max(0, deadline - Date.now()));
      this.attachWait[i].push(() => (clearTimeout(timer), resolve()));
    });
  }

  /** "hello" del giocatore i per il duello che inizia: mazzo dalla decklist registrata, Side compreso. */
  async hello(i) {
    for (let tries = 0; tries < 20; tries++) {
      const link = this.players[i].link;
      if (!link || link.closed) {
        const deadline = this.seen[i] ? Date.now() + AWAY_MS : Math.max(Date.now() + AWAY_MS, this.tour.readyAt(this.m) + NO_SHOW_MS);
        await this.waitAttach(i, deadline);
        continue;
      }
      let h;
      try {
        h = await link.nextAny(["a-hello", "a-concede"], this.game ? SIDE_MS : AWAY_MS);
      } catch (e) {
        if (link.closed || this.players[i].link !== link) continue;
        throw new Forfeit(i, "time");
      }
      // Resa dal Side Deck: la partita è persa.
      if (h.t === "a-concede") throw new Forfeit(i, "surrender");
      const errs = await this.check(i, h);
      if (errs.length) {
        link.send({ t: "a-reject", reason: errs.slice(0, 6).join("\n") });
        continue;
      }
      if (this.game && this.timeUp()) throw new RoundOver("round");
      return h;
    }
    throw new Forfeit(i, "away");
  }

  async check(i, h) {
    const errs = [];
    const reg = this.tour.regs.get(this.players[i].pk);
    const list = h.list;
    if (!reg || !list || !h.deck) return ["Send the decklist registered for the tournament."];
    if ((await deckHash(list, h.salt)).toString() !== reg.hash) errs.push("This is not the decklist registered for the tournament.");
    errs.push(...sideErrors(h.deck, deckList(list)));
    const o = this.tour.info.options;
    // Carte personalizzate (solo se le regole del torneo le permettono): quelle dell'impronta dell'iscrizione.
    const custom = [...(list.main ?? []), ...(list.extra ?? []), ...(list.side ?? [])].filter(isCustomCode);
    if (custom.length) {
      if (!o.allowUnofficial) return [...errs, "Custom cards are not allowed in this tournament."];
      const cards = Array.isArray(h.custom) ? h.custom : [];
      if (!reg.cards || (await cardsHash(cards)) !== reg.cards) return [...errs, "Your custom cards are not the ones registered for the tournament (were they edited?)."];
      if (custom.some((code) => !cards.some((c) => c?.code === code))) return [...errs, "Some custom cards of your Deck are missing."];
      await useRemoteCards(cards);
    } else h.custom = [];
    const banlist = o.banlist ? banlistByName(o.banlist) : null;
    errs.push(...validateDeck({ main: h.deck.main, extra: h.deck.extra, side: [] }, banlist, { allowUnofficial: o.allowUnofficial, pointCap: o.pointCap }));
    return errs;
  }

  timeUp() {
    const t = this.tour;
    return !!(t.info.roundTime && this.m.stage === "swiss" && Date.now() > t.readyAt(this.m) + t.info.roundTime * 60000);
  }

  /** Salvataggio per gli altri arbitri (al massimo ogni SAVE_MS; subito a fine duello). */
  save(cp, now = false) {
    this.pending = { match: this.m.id, game: this.game, wins: this.wins, lastLoser: this.lastLoser, games: this.games, cp, done: this.done, at: Date.now() };
    const go = async () => {
      this.saveTimer = 0;
      const data = this.pending;
      const keys = await tourKeys(this.code);
      await publishSaved(keys, this.tour.arbiters.list.map((a) => a.pk), this.m.id, data).catch(() => {});
    };
    if (now) {
      clearTimeout(this.saveTimer);
      return go();
    }
    this.saveTimer ||= setTimeout(go, SAVE_MS);
  }

  /** I duelli finiti dal lato del giocatore i (me e winner come indici del core di quel duello). */
  gamesFor(i, list) {
    const core = (g, x) => (g.first === 0 ? x : 1 - x);
    return list.map((g) => ({ id: g.id, rand: g.rand, replay: g.replay, me: core(g, i), winner: g.winnerAB === 0 || g.winnerAB === 1 ? core(g, g.winnerAB) : null }));
  }

  async run() {
    // Flag del motore dalla modalità (non dal record dell'organizzatore).
    const o = { ...this.tour.info.options, flags: String(DUEL_MODES[this.tour.info.options.mode]?.flags ?? DUEL_MODES.MR5.flags) };
    let why = null;
    try {
      let retries = 0;
      while (Math.max(...this.wins) < this.need && !this.timeUp()) {
        const id = `${this.m.id}:${this.game}`;
        const wins = this.wins;
        const need = this.need;
        const duel = (this.duel = new ArbiterDuel({
          id,
          players: this.players,
          options: o,
          timer: o.timer,
          firstAB: this.game === 0 ? null : this.lastLoser,
          hello: (i) => this.hello(i),
          score: () => ({ wins: this.wins, game: this.wins[0] + this.wins[1] + 1 }),
          onCheckpoint: (st) => this.save(st),
          // Punteggio della partita nel messaggio di fine duello (per ciascuno dal suo lato).
          // A partita finita anche i replay di tutti i duelli, con la mia parte di ogni seed.
          endExtra: (r, rec) => {
            const nw = [...wins];
            if (r.winnerAB === 0 || r.winnerAB === 1) nw[r.winnerAB] = MATCH_END.has(r.reason) ? need : nw[r.winnerAB] + 1;
            const over = Math.max(...nw) >= need || this.timeUp();
            const list = rec ? [...this.games, rec] : this.games;
            if (over) this.sentOver = true;
            return [0, 1].map((i) => ({ score: [nw[i], nw[1 - i]], over, ...(over ? { games: this.gamesFor(i, list) } : {}) }));
          },
        }));
        let r;
        try {
          if (this.resumeCp?.id === id) {
            this.resuming = true;
            const cp = this.resumeCp;
            this.resumeCp = null;
            r = await duel.resume(cp);
          } else r = await duel.run();
        } catch (e) {
          this.resuming = false;
          if (e instanceof Forfeit) throw e;
          if (e instanceof RoundOver) break;
          // Duello non partito (collegamento caduto durante l'accordo): si riprova.
          if (!duel.started && retries++ < 5) {
            console.warn("arbiter: game setup failed, retrying:", e.message);
            continue;
          }
          throw e;
        }
        this.resuming = false;
        retries = 0;
        if (duel.record) this.games = [...this.games, duel.record];
        if (r.winnerAB === 0 || r.winnerAB === 1) {
          this.wins = [...this.wins];
          this.wins[r.winnerAB] = MATCH_END.has(r.reason) ? this.need : this.wins[r.winnerAB] + 1;
          this.lastLoser = 1 - r.winnerAB;
          if (r.reason === "left") why = "left";
        } else this.lastLoser = null;
        this.game++;
        this.save(null, true);
      }
      // Tempo del turno scaduto tra due duelli: la fine della partita (con i replay) non è ancora arrivata.
      if (!this.sentOver) this.players.forEach((p, i) => p.link?.send({ t: "end", id: `${this.m.id}:${this.game}`, winner: null, why: "round", match: true, over: true, won: this.wins[i] > this.wins[1 - i], score: [this.wins[i], this.wins[1 - i]], games: this.gamesFor(i, this.games) }));
    } catch (e) {
      if (!(e instanceof Forfeit)) {
        console.warn("arbiter: match stopped:", e.message);
        this.done = true;
        return null;
      }
      // Chi non si presenta, non torna o non manda il mazzo perde la partita.
      this.wins = [0, 0];
      this.wins[1 - e.who] = this.need;
      why = e.message;
      this.players.forEach((p, i) => p.link?.send({ t: "end", id: `${this.m.id}:${this.game}`, winner: null, why: e.message, match: true, over: true, won: i !== e.who, score: [this.wins[i], this.wins[1 - i]], games: this.gamesFor(i, this.games) }));
    }
    this.done = true;
    // Torneo annullato durante la partita: niente risultati dopo l'annullamento (la quota torna ai giocatori).
    if (this.tour?.cancel) {
      setTimeout(() => this.players.forEach((p) => p.link?.close()), 60000);
      return null;
    }
    await this.room.publish({ type: "result", id: this.m.id, vs: [this.m.a, this.m.b], wins: this.wins, ...(why ? { why } : {}) });
    await this.save(null, true);
    setTimeout(() => this.players.forEach((p) => p.link?.close()), 60000);
    return this.wins;
  }
}

// ---------------------------------------------------------------- messaggi della stanza del torneo

const desks = new Map(); // code → Map<matchId, ArbiterMatch>
const deskOf = (code) => (desks.has(code) ? desks.get(code) : desks.set(code, new Map()).get(code));

/** Messaggio "arb-…" arrivato nella stanza del torneo code (room: il controller che l'ha ricevuto). */
export async function deskMessage(code, room, msg, pk) {
  if (msg?.t !== "arb-req" || typeof msg.id !== "string" || !pk) return;
  const tour = room.tour;
  const arbiters = tour?.arbiters?.list.map((a) => a.pk) ?? [];
  if (!arbiters.includes(me())) return;
  if (tour.cancel && !tour.state?.done) return room.sendTo(pk, { t: "arb-no", id: msg.id, why: "the tournament was cancelled" });
  const m = currentMatch(tour, pk);
  if (!m || m.id !== msg.id) return room.sendTo(pk, { t: "arb-no", id: msg.id, why: "this is not your current Match" });
  const desk = deskOf(code);
  let am = desk.get(m.id);
  if (!am || am.done) {
    const keys = await tourKeys(code);
    const saved = await fetchSaved(keys, arbiters, m.id);
    // Partita già di un altro arbitro, ancora collegato: si va da lui.
    if (saved && saved.arbiter !== me() && !saved.done && Date.now() - saved.at < SAVED_FRESH_MS && room.online(saved.arbiter)) return room.sendTo(pk, { t: "arb-no", id: m.id, to: saved.arbiter });
    am = desk.get(m.id);
    if (!am || am.done) {
      am = new ArbiterMatch({ code, room, m, saved: saved && !saved.done ? saved : null });
      desk.set(m.id, am);
      am.run().finally(() => desk.get(m.id) === am && desk.delete(m.id));
    }
  }
  const i = m.a === pk ? 0 : 1;
  const iceServers = await resolveIceServers().catch(() => []);
  const c = connectViaNostr({ room: null, iceServers, forceRelay: settings.forceRelay });
  const roomCode = await c.room;
  room.sendTo(pk, { t: "arb-go", id: m.id, code: roomCode });
  room.sendTo(i === 0 ? m.b : m.a, { t: "arb-call", id: m.id, arbiter: me() });
  try {
    const { link } = await Promise.race([c.ready, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 60000))]);
    am.attach(i, new ArbLink(link));
  } catch {
    c.cancel?.();
  }
}

/** Partite che sto arbitrando nel torneo code (per l'interfaccia). */
export const deskMatches = (code) => [...(desks.get(code)?.values() ?? [])].filter((x) => !x.done).length;

// ---------------------------------------------------------------- in sottofondo

const rooms = new Map(); // code → controller della stanza aperto dal banco
let timer = 0;

/** All'avvio (se sbloccato): resta nella stanza dei tornei che arbitro, per ricevere le richieste delle partite. */
export function startDesk() {
  if (timer || !prizeUnlocked()) return;
  const run = () => {
    const codes = new Set(myDuties());
    for (const [code, r] of rooms) {
      if (!codes.has(code) || r.tour?.state?.done) {
        if (!deskMatches(code)) {
          r.close();
          rooms.delete(code);
        }
      }
    }
    for (const code of codes) {
      if (rooms.has(code)) continue;
      const r = openTcgTour(code, {
        update() {},
        alive: () => true,
        challenged: async () => false,
        play: async () => {},
        message: (msg, pk) => deskMessage(code, r, msg, pk),
      });
      rooms.set(code, r);
    }
  };
  timer = setInterval(run, DESK_EVERY_MS);
  run();
}

/** L'ultimo salvataggio leggibile della partita matchId del torneo code (fatto da uno degli arbitri). */
export async function loadSaved(code, arbiters, matchId) {
  return fetchSaved(await tourKeys(code), arbiters, matchId);
}
