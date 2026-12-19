// Duelli dei tornei a premi eseguiti dall'arbitro. Nei duelli normali i due browser eseguono lo stesso motore
// (lockstep), quindi ognuno sa mano e Deck dell'altro; qui il motore è solo nel browser dell'arbitro, e ogni
// giocatore riceve la sua vista (view-filter.js) e manda le sue risposte, firmate con la sua chiave.
//
// Protocollo (giocatore ↔ arbitro, un collegamento per giocatore):
//   g→a  a-hello   { name, deck {main, extra, side}, salt, commit, sleeve, pendulum, moai }   (o a-rejoin { id })
//   a→g  a-commit  { commit, commits: [di A, di B] }         impegni di tutti, poi
//   g→a  a-reveal  { rand }                                  a→g a-seed { rands: [A, B] }: il seed
//                                                            = sha256(A:B:arbitro), nessuno lo sceglie da solo.
//                                                            La parte dell'arbitro resta segreta fino a fine
//                                                            partita: con il seed e la lista dell'avversario un
//                                                            giocatore ricostruirebbe mano e ordine del suo Deck
//   a→g  a-first?  {} / g→a a-first { first }                chi vince il lancio della moneta sceglie
//   a→g  a-start   { id, me, names, duel {flags, lp, hand, draw}, timer, sleeves, pendulums, moais }
//   a→g  step      { id, step (vista filtrata), seq, prev, clock, cards? }   g→a move { seq, response, sig }
//                  cards: le carte personalizzate dell'avversario appena comparse nella vista (solo allora: il
//                  resto del suo Deck resta segreto). Le sue il giocatore le manda nel a-hello (custom), con
//                  l'impronta pubblicata all'iscrizione (cardsHash), e l'arbitro le carica nel motore
//   chat, moai (inoltrati all'altro), surrender, bye; a→g opp-away { ms | back }
//   a→g  end       { winner (indice del core o null), reason, result, sig, score, over }; a partita finita anche
//                  games: [{ id, rand (parte dell'arbitro), me, winner, replay { duel, history, names } }], così
//                  ognuno controlla il seed di ogni duello (checkSeed) e tiene i replay, solo quando non servono più
// Le mosse sono una catena: ogni giocatore firma sha256("helios-move|id|seq|prev|risposta"), dove prev è l'anello
// prima (anche le mosse dell'avversario, che il giocatore non vede: firma la catena che l'arbitro gli mostra). Così
// basta l'ultima firma di ognuno per controllare tutta la storia, e un altro arbitro riprende il duello da un
// salvataggio (checkpoint) senza poter inventare mosse.
import { EngineClient } from "../duel/engine-client.js";
import { DuelClock, TIMER_PRESETS } from "../duel/clock.js";
import { DATA_URL } from "../data/db.js";
import { STANDALONE, loadArchive } from "../data/bundle.js";
import { MSG } from "../core/constants.js";
import { identity, sha256Hex, signHash, verifyHash, canonical } from "../net/identity.js";
import { filterStep } from "./view-filter.js";
import { customCardsIn, cleanCard, useRemoteCards, isCustomCode } from "../data/custom-cards.js";

export const AWAY_MS = 3 * 60 * 1000;
const FIRST_MS = 30000;
const WIN_MATCH = 0x20; // motivo di vittoria "Match Victory" (Duel.Win(tp,0x20))
const HELLO_MS = 120000;
// Attesa dell'avversario prima del duello (deve collegarsi anche lui; dopo l'assenza l'arbitro dà la vittoria).
const SETUP_MS = 30 * 60 * 1000;

// I passi del motore contengono BigInt (descrizioni degli effetti, flag): sul collegamento viaggiano come testo.
// Il collegamento (net/peer.js) può aver già riportato i { $big } a BigInt: dec accetta tutte e due le forme.
const bigOut = (k, x) => (typeof x === "bigint" ? { $big: x.toString() } : x);
export const enc = (v) => JSON.parse(JSON.stringify(v, bigOut));
export const dec = (v) => JSON.parse(JSON.stringify(v, bigOut), (k, x) => (x && typeof x === "object" && typeof x.$big === "string" && Object.keys(x).length === 1 ? BigInt(x.$big) : x));

const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
const randomHex = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const sha = async (text) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
function seedFrom(bytes) {
  const view = new DataView(bytes.buffer);
  const seed = [0, 8, 16, 24].map((o) => view.getBigUint64(o, true));
  if (seed.every((s) => s === 0n)) seed[0] = 1n;
  return seed.map(String);
}

/**
 * Controllo del seed di un duello a partita finita. proof: { commit (impegno dell'arbitro), rands: [A, B] } preso
 * prima del duello; rand: la parte dell'arbitro svelata alla fine; duel: la configurazione del replay.
 */
export const commitOf = async (rand) => hex(await sha(String(rand)));

export async function checkSeed(proof, rand, duel) {
  if (!proof || typeof rand !== "string") return false;
  if (hex(await sha(rand)) !== proof.commit) return false;
  const seed = seedFrom(await sha(`${proof.rands[0]}:${proof.rands[1]}:${rand}`));
  return JSON.stringify(seed) === JSON.stringify((duel?.seed ?? []).map(String));
}

/**
 * Impronta delle carte personalizzate di una decklist (pubblicata all'iscrizione): l'arbitro accetta solo quelle,
 * così gli script non cambiano dopo. Contano regole e script, non artwork, note e data di modifica.
 */
export async function cardsHash(cards) {
  const list = (Array.isArray(cards) ? cards : [])
    .map(cleanCard)
    .filter(Boolean)
    .map((c) => ({ ...c, art: null, notes: "", updated: 0, scriptAuto: false }))
    .sort((a, b) => a.code - b.code);
  return list.length ? sha256Hex(`helios-cards|${canonical(list)}`) : null;
}
/** Le carte personalizzate della decklist (con quelle nominate dagli script, es. i Token), senza artwork. */
export const deckCustomCards = (list) => customCardsIn([...(list.main ?? []), ...(list.extra ?? []), ...(list.side ?? [])], { art: false });

/** Codici di carta in un passo (anche come BigInt: nei suggerimenti del motore e nelle descrizioni degli effetti). */
function codesIn(v, out = new Set()) {
  if (typeof v === "number") {
    if (isCustomCode(v)) out.add(v);
  } else if (Array.isArray(v)) for (const x of v) codesIn(x, out);
  else if (v && typeof v === "object") {
    if (typeof v.$big === "string") {
      // il codice così com'è (es. nei suggerimenti del motore) o in una descrizione (codice × 16 + indice)
      try {
        const big = BigInt(v.$big);
        for (const n of [Number(big), Number(big >> 4n)]) if (isCustomCode(n)) out.add(n);
      } catch {}
    } else for (const x of Object.values(v)) codesIn(x, out);
  }
  return out;
}

/** Anello della catena delle mosse (quello che il giocatore firma). */
export const moveHash = (id, seq, prev, response) => sha256Hex(`helios-move|${id}|${seq}|${prev}|${canonical(enc(response))}`);
export const chainStart = (id) => sha256Hex(`helios-moves|${id}`);

/**
 * Collegamento con messaggi per tipo (come LinkMux, senza i controlli dei messaggi dei duelli normali: ognuno
 * controlla quello che riceve). link: { send(obj), addEventListener("message"|"close"), close(), closed }.
 */
export class ArbLink {
  constructor(link) {
    this.link = link;
    this.handlers = new Map();
    this.queue = new Map();
    this.waiters = new Map();
    link.addEventListener("message", (e) => this.dispatch(e.detail));
  }
  get closed() {
    return this.link.closed;
  }
  dispatch(msg) {
    if (!msg || typeof msg !== "object" || typeof msg.t !== "string") return;
    const w = this.waiters.get(msg.t)?.shift();
    if (w) return w(msg);
    const h = this.handlers.get(msg.t);
    if (h) return h(msg);
    if (!this.queue.has(msg.t)) this.queue.set(msg.t, []);
    if (this.queue.get(msg.t).length < 500) this.queue.get(msg.t).push(msg);
  }
  off(t) {
    this.handlers.delete(t);
  }
  on(t, fn) {
    this.handlers.set(t, fn);
    for (const m of this.queue.get(t)?.splice(0) ?? []) fn(m);
  }
  next(t, ms = HELLO_MS) {
    return this.nextAny([t], ms);
  }
  /** Il primo messaggio di uno dei tipi (gli altri tipi restano in coda per dopo). signal: per smettere di aspettare. */
  nextAny(types, ms = HELLO_MS, signal = null) {
    for (const t of types) {
      const q = this.queue.get(t);
      if (q?.length) return Promise.resolve(q.shift());
    }
    if (this.link.closed) return Promise.reject(new Error("Connection closed"));
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        this.link.removeEventListener("close", onClose);
        for (const t of types) this.waiters.set(t, (this.waiters.get(t) ?? []).filter((w) => w !== take));
      };
      const timer = setTimeout(() => (done(), reject(new Error(`Timed out waiting for "${types[0]}"`))), ms);
      const onClose = () => (done(), reject(new Error("Connection closed")));
      const take = (m) => (done(), resolve(m));
      signal?.addEventListener("abort", () => (done(), reject(new Error("Stopped waiting"))), { once: true });
      this.link.addEventListener("close", onClose, { once: true });
      for (const t of types) {
        if (!this.waiters.has(t)) this.waiters.set(t, []);
        this.waiters.get(t).push(take);
      }
    });
  }
  send(msg) {
    if (!this.link.closed) this.link.send(msg);
  }
  onClose(fn) {
    const l = (e) => fn(e.detail);
    this.link.addEventListener("close", l);
    return () => this.link.removeEventListener("close", l);
  }
  close() {
    this.link.close();
  }
}

// ---------------------------------------------------------------- lato giocatore

/** Motore del giocatore nei duelli con l'arbitro: le chiamate della sessione diventano messaggi. */
export class RemoteEngine {
  constructor(link, id) {
    this.link = link;
    this.id = id;
    this.steps = [];
    this.waiter = null;
    this.last = null;
    this.onEnd = null;
    // In ordine: prima si registrano le carte personalizzate arrivate col passo, poi il passo.
    this.chain = Promise.resolve();
    link.on("step", (m) => {
      if (m.id !== id) return;
      this.chain = this.chain.then(async () => {
        if (Array.isArray(m.cards) && m.cards.length) await useRemoteCards(m.cards).catch(() => {});
        this.push({ ...dec(m.step), seq: m.seq, prev: m.prev, clock: m.clock });
      });
    });
    link.on("end", (m) => {
      if (m.id !== id || this.ended) return;
      this.ended = m;
      this.chain = this.chain.then(() => {
        this.onEnd?.(m);
        this.push({ messages: [{ type: MSG.WIN, player: m.winner ?? 2, reason: m.reason ?? 0 }], prompt: null, ended: true, snapshot: this.last?.snapshot });
      });
    });
  }
  push(step) {
    if (!step.ended) this.last = step;
    if (this.waiter) {
      const w = this.waiter;
      this.waiter = null;
      w(step);
    } else this.steps.push(step);
  }
  nextStep() {
    if (this.steps.length) return Promise.resolve(this.steps.shift());
    return new Promise((r) => (this.waiter = r));
  }
  async call(cmd, args) {
    if (cmd === "init") return {};
    if (cmd === "start" || cmd === "next") return this.nextStep();
    if (cmd === "respond") {
      const seq = this.last?.seq;
      const sig = await signHash(await moveHash(this.id, seq, this.last?.prev, args.response));
      this.link.send({ t: "move", seq, response: enc(args.response), sig });
      return this.nextStep();
    }
    throw new Error(`"${cmd}" is not available in a Duel run by the arbiter`);
  }
  terminate() {
    this.link.off("step");
    this.link.off("end");
  }
}

/**
 * Accordo con l'arbitro prima del duello (lato giocatore). opts: { name, deck {main, extra, side} (quello giocato),
 * list (la decklist registrata), salt, sleeve,
 * pendulum, moai, chooseFirst(won) → Promise<bool> }. Restituisce il messaggio a-start.
 */
export async function joinArbiter(link, opts) {
  const rand = randomHex();
  const commit = hex(await sha(rand));
  link.send({ t: "a-hello", name: opts.name, deck: opts.deck, list: opts.list, salt: opts.salt, custom: opts.custom ?? [], commit, sleeve: opts.sleeve ?? null, pendulum: opts.pendulum ?? null, moai: opts.moai ?? null });
  // Duello già in corso (ritorno dopo uno scollegamento, o ripreso da un altro arbitro): arriva subito l'inizio.
  // "end": la partita è finita senza giocare (l'avversario non si è presentato, o si è arreso dal Side Deck).
  const c = await link.nextAny(["a-commit", "a-start", "a-reject", "end"], SETUP_MS);
  if (c.t === "a-reject") throw new Error(String(c.reason).slice(0, 500));
  if (c.t === "a-start" || c.t === "end") return c;
  link.send({ t: "a-reveal", rand });
  const s = await link.next("a-seed");
  // Le parti dei giocatori corrispondono ai loro impegni e c'è anche la mia; quella dell'arbitro si controlla a fine
  // partita (checkSeed), quando arriva con i replay.
  const rands = Array.isArray(s.rands) ? s.rands.slice(0, 2).map(String) : [];
  if (rands.length !== 2) throw new Error("The arbiter sent a bad seed");
  for (let i = 0; i < 2; i++) if (hex(await sha(rands[i])) !== String(c.commits[i])) throw new Error("The seed does not match the commitments: the arbiter may be cheating");
  if (!rands.includes(rand)) throw new Error("The arbiter did not use your part of the seed");
  link.on("a-first?", async () => link.send({ t: "a-first", first: !!(await opts.chooseFirst(true)) }));
  const start = await link.next("a-start", HELLO_MS + FIRST_MS);
  link.off("a-first?");
  start.proof = { commit: String(c.commit), rands };
  return start;
}

// ---------------------------------------------------------------- lato arbitro

/**
 * Un duello (una partita della serie) eseguito dall'arbitro. cfg: {
 *   id, players: [{ pk, link }, { … }] (A e B; link: ArbLink, null se scollegato), options { flags, lp, hand, draw },
 *   timer (chiave di TIMER_PRESETS), firstAB (indice A/B di chi inizia; null = lancio della moneta),
 *   hello(i) → Promise<a-hello> (il mazzo del giocatore i, già controllato), onCheckpoint(stato), onEnd(risultato) }.
 */
export class ArbiterDuel {
  constructor(cfg) {
    this.cfg = cfg;
    this.history = []; // { p (indice del core), r (risposta, enc) }
    this.sigs = [null, null]; // ultima firma di A e di B: { seq, sig }
    this.head = null; // ultimo anello della catena
    this.over = false;
    this.started = false;
    this.away = [null, null];
    this.interrupt = null;
    this.cards = [[], []]; // carte personalizzate di A e di B
    this.sentCards = [new Set(), new Set()]; // codici di quelle dell'avversario già mandate a A e a B
  }

  /** Carte personalizzate dei giocatori: nel registro (e quindi nel motore, che le riceve all'avvio). */
  async loadCards() {
    const all = [...this.cards[0], ...this.cards[1]];
    if (all.length) await useRemoteCards(all);
  }

  // indice A/B ↔ indice del core (0 = chi inizia)
  core(i) {
    return this.first === 0 ? i : 1 - i;
  }
  ab(p) {
    return this.first === 0 ? p : 1 - p;
  }
  send(i, msg) {
    this.cfg.players[i].link?.send(msg);
  }

  async run() {
    const { players } = this.cfg;
    const hellos = await Promise.all([0, 1].map((i) => this.cfg.hello(i)));
    this.cards = hellos.map((h) => (Array.isArray(h.custom) ? h.custom : []));
    // Seed: impegni di tutti e tre, poi i valori.
    const mine = randomHex();
    const commits = hellos.map((h) => String(h.commit));
    const commit = hex(await sha(mine));
    for (const p of players) p.link.send({ t: "a-commit", commit, commits });
    const reveals = await Promise.all(players.map((p) => p.link.next("a-reveal")));
    for (let i = 0; i < 2; i++) if (hex(await sha(String(reveals[i].rand))) !== commits[i]) throw new Error(`Player ${i + 1} revealed a seed that does not match`);
    const prands = [String(reveals[0].rand), String(reveals[1].rand)];
    // Ai giocatori solo le loro parti: la mia la svelo a fine partita.
    for (const p of players) p.link.send({ t: "a-seed", rands: prands });
    this.mine = mine;
    this.proof = { commit, rands: prands };
    const digest = await sha([...prands, mine].join(":"));
    if (this.cfg.firstAB === 0 || this.cfg.firstAB === 1) this.first = this.cfg.firstAB;
    else {
      // Lancio della moneta: chi vince sceglie se iniziare.
      const winner = digest[31] & 1;
      players[winner].link.send({ t: "a-first?" });
      const choice = await players[winner].link.next("a-first", FIRST_MS).catch(() => ({ first: true }));
      this.first = choice.first !== false ? winner : 1 - winner;
    }
    const o = this.cfg.options;
    const hp = [0, 1].map((p) => hellos[this.ab(p)]);
    this.duel = { flags: String(o.flags), seed: seedFrom(digest), lp: o.lp, hand: o.hand, draw: o.draw, decks: hp.map((h) => ({ main: h.deck.main, extra: h.deck.extra })), shuffle: [true, true] };
    this.names = hp.map((h) => String(h.name ?? "Duelist").slice(0, 40));
    this.meta = { sleeves: hp.map((h) => h.sleeve ?? null), pendulums: hp.map((h) => h.pendulum ?? null), moais: hp.map((h) => h.moai ?? null) };
    this.head = await chainStart(this.cfg.id);
    const preset = TIMER_PRESETS[this.cfg.timer ?? "off"];
    this.clock = preset ? new DuelClock(preset) : null;
    await this.loadCards();
    this.engine = new EngineClient();
    await this.engine.call("init", { dataUrl: DATA_URL, archive: STANDALONE ? (await loadArchive()).bytes : null });
    const step = await this.engine.call("start", this.duel);
    this.begin();
    return this.loop(step);
  }

  /** Stato da salvare (cifrato per gli arbitri) per riprendere il duello altrove. */
  state() {
    return { id: this.cfg.id, first: this.first, mine: this.mine, proof: this.proof, cards: this.cards.map((l) => l.map((c) => ({ ...c, art: null }))), duel: this.duel, names: this.names, meta: this.meta, history: this.history, sigs: this.sigs, clock: this.clock ? { left: [...this.clock.left], bonus: [...this.clock.bonus] } : null };
  }

  /**
   * Ripresa da un salvataggio (di questo o di un altro arbitro): la catena delle mosse si controlla con l'ultima
   * firma di ogni giocatore, poi le mosse si rigiocano nel motore e il duello continua da lì.
   */
  async resume(cp) {
    const pks = this.cfg.players.map((p) => p.pk);
    this.first = cp.first;
    this.mine = cp.mine;
    this.proof = cp.proof;
    this.cards = Array.isArray(cp.cards) ? cp.cards : [[], []];
    this.duel = cp.duel;
    this.names = cp.names;
    this.meta = cp.meta;
    let head = await chainStart(this.cfg.id);
    const heads = [];
    for (const [k, mv] of cp.history.entries()) {
      heads.push(head);
      head = await moveHash(this.cfg.id, k, head, dec(mv.r));
    }
    for (let i = 0; i < 2; i++) {
      const mineK = cp.history.map((mv, k) => (this.ab(mv.p) === i ? k : -1)).filter((k) => k >= 0);
      const last = mineK.at(-1);
      if (last == null) continue;
      const sg = cp.sigs?.[i];
      if (!sg || sg.seq !== last || !(await verifyHash(sg.sig, await moveHash(this.cfg.id, last, heads[last], dec(cp.history[last].r)), pks[i]))) throw new Error("The saved Duel does not match the players' signatures");
    }
    this.history = cp.history;
    this.sigs = cp.sigs;
    this.head = head;
    const preset = TIMER_PRESETS[this.cfg.timer ?? "off"];
    this.clock = preset ? new DuelClock(preset) : null;
    if (this.clock && cp.clock) {
      this.clock.left = [...cp.clock.left];
      this.clock.bonus = [...cp.clock.bonus];
    }
    await this.loadCards();
    this.engine = new EngineClient();
    await this.engine.call("init", { dataUrl: DATA_URL, archive: STANDALONE ? (await loadArchive()).bytes : null });
    let step = await this.engine.call("start", this.duel);
    for (const mv of this.history) {
      if (step.ended) break;
      step = await this.engine.call("respond", { response: dec(mv.r) });
      if (step.messages.some((m) => m.type === MSG.MATCH_KILL)) this.matchKill = true;
    }
    this.begin();
    // Senza animazioni: chi torna vede il campo com'è adesso.
    return this.loop({ ...step, messages: step.ended ? step.messages : [] });
  }

  startMsg(i) {
    const o = this.cfg.options;
    // Punteggio della partita (dal lato del giocatore) e numero del duello, per chi torna a partita iniziata.
    const score = this.cfg.score?.();
    return { t: "a-start", id: this.cfg.id, me: this.core(i), names: this.names, duel: { flags: this.duel.flags, lp: o.lp, hand: o.hand, draw: o.draw }, timer: this.cfg.timer, ...this.meta, ...(score ? { score: [score.wins[i], score.wins[1 - i]], game: score.game } : {}) };
  }

  begin() {
    this.started = true;
    this.cfg.players.forEach((p, i) => {
      if (p.link && !p.link.closed) {
        p.link.send(this.startMsg(i));
        this.bind(i, p.link);
      } else this.gone(i);
    });
  }

  /** Messaggi di un giocatore durante il duello (chat, Moai, resa, uscita, scollegamento). */
  bind(i, link) {
    link.on("chat", (m) => this.send(1 - i, { t: "chat", text: String(m.text ?? "").slice(0, 300) }));
    link.on("moai", () => this.send(1 - i, { t: "moai" }));
    link.on("surrender", () => this.end(1 - i, "surrender"));
    link.on("bye", () => this.end(1 - i, "left"));
    link.on("move", (m) => this.onMove?.(i, m));
    link.onClose(() => this.cfg.players[i].link === link && this.gone(i));
  }

  /** Giocatore scollegato: ha AWAY_MS per tornare, poi perde. */
  gone(i) {
    if (this.over || this.away[i]) return;
    this.send(1 - i, { t: "opp-away", ms: AWAY_MS });
    this.away[i] = setTimeout(() => this.end(1 - i, "away"), AWAY_MS);
  }

  /** Il giocatore i torna con un nuovo collegamento: riceve l'inizio e lo stato attuale (senza animazioni). */
  rejoin(i, link) {
    if (this.over) return false;
    clearTimeout(this.away[i]);
    this.away[i] = null;
    this.cfg.players[i].link = link;
    // Pagina forse ricaricata: le carte personalizzate dell'avversario già viste si rimandano.
    this.sentCards[i] = new Set();
    if (!this.started) return true;
    this.bind(i, link);
    link.send(this.startMsg(i));
    if (this.lastStep) link.send(this.stepFor(i, { ...this.lastStep, messages: [] }));
    this.send(1 - i, { t: "opp-away", back: true });
    return true;
  }

  stepFor(i, step) {
    const p = this.core(i);
    const now = performance.now();
    const clock = this.clock ? { left: [0, 1].map((q) => this.clock.view(q, now).left), bonus: [...this.clock.bonus] } : null;
    const view = enc(filterStep(p, step));
    // Carte personalizzate dell'avversario comparse nella vista: si mandano adesso, una volta sola.
    const opp = this.cards[1 - i];
    let cards;
    if (opp.length) {
      const seen = codesIn(view);
      cards = opp.filter((c) => seen.has(c.code) && !this.sentCards[i].has(c.code));
      for (const c of cards) this.sentCards[i].add(c.code);
    }
    return { t: "step", id: this.cfg.id, step: view, seq: this.history.length, prev: this.head, clock, ...(cards?.length ? { cards } : {}) };
  }

  async loop(step) {
    for (;;) {
      if (this.over) return this.ending;
      if (this.clock && step.messages.some((m) => m.type === MSG.NEW_TURN)) this.clock.newTurn();
      // Vittoria del Match per effetto di una carta (es. "Victory Dragon"): vale per tutta la partita.
      if (step.messages.some((m) => m.type === MSG.MATCH_KILL)) this.matchKill = true;
      this.lastStep = step;
      [0, 1].forEach((i) => this.send(i, this.stepFor(i, step)));
      if (step.ended) {
        const win = step.messages.find((m) => m.type === MSG.WIN);
        const w = win ? win.player : step.snapshot?.winner;
        const matchWin = (w === 0 || w === 1) && (this.matchKill || win?.reason === WIN_MATCH);
        return this.end(w === 0 || w === 1 ? this.ab(w) : null, matchWin ? "match" : "duel", win?.reason);
      }
      const q = step.prompt.player; // indice del core
      const i = this.ab(q);
      const seq = this.history.length;
      if (this.clock) this.clock.start(q, performance.now());
      const move = await this.waitMove(i, seq);
      if (this.over) return this.ending;
      if (this.clock) this.clock.act(q, performance.now());
      this.history.push({ p: q, r: enc(move.response) });
      this.sigs[i] = { seq, sig: move.sig };
      this.head = move.hash;
      this.cfg.onCheckpoint?.(this.state());
      step = await this.engine.call("respond", { response: move.response });
    }
  }

  /** Mossa valida del giocatore i per la richiesta seq (firmata da lui sulla catena), o fine per tempo scaduto. */
  waitMove(i, seq) {
    return new Promise((resolve) => {
      let timer = 0;
      const arm = () => {
        if (!this.clock) return;
        const ms = this.clock.msToTimeout(performance.now());
        timer = setTimeout(() => {
          if (this.clock.msToTimeout(performance.now()) > 0) return arm();
          this.end(1 - i, "time");
          resolve(null);
        }, ms + 20);
      };
      arm();
      this.interrupt = () => {
        clearTimeout(timer);
        resolve(null);
      };
      this.onMove = async (from, m) => {
        if (from !== i || m.seq !== seq || this.over) return;
        const response = dec(m.response);
        const hash = await moveHash(this.cfg.id, seq, this.head, response);
        if (!(await verifyHash(m.sig, hash, this.cfg.players[i].pk))) return console.warn("arbiter: move with a bad signature ignored");
        if (this.onMove == null || this.over) return;
        clearTimeout(timer);
        this.onMove = null;
        this.interrupt = null;
        resolve({ response, sig: m.sig, hash });
      };
    });
  }

  /** Fine del duello: risultato firmato dall'arbitro ai due giocatori (il replay e il seed li manda la partita). */
  end(winnerAB, reason, winReason = 0) {
    if (this.over) return this.ending;
    this.over = true;
    this.ending = this.finishEnd(winnerAB, reason, winReason);
    return this.ending;
  }

  async finishEnd(winnerAB, reason, winReason) {
    this.away.forEach((t) => clearTimeout(t));
    this.interrupt?.();
    this.onMove = null;
    const pks = this.cfg.players.map((p) => p.pk);
    const result = { id: this.cfg.id, winner: winnerAB == null ? null : pks[winnerAB], loser: winnerAB == null ? null : pks[1 - winnerAB], winnerAB, reason, moves: this.history.length, arbiter: identity().pk, at: Date.now() };
    const sig = await signHash(await sha256Hex(canonical(result)));
    this.result = { ...result, sig };
    // Il duello per il replay di fine partita, con la mia parte del seed.
    this.record = this.duel && this.first != null ? { id: this.cfg.id, rand: this.mine, first: this.first, winnerAB, replay: { duel: enc(this.duel), names: this.names, history: this.history.map((h) => h.r), custom: [...this.cards[0], ...this.cards[1]].map((c) => ({ ...c, art: null })) } } : null;
    const extra = this.cfg.endExtra?.(this.result, this.record) ?? {};
    [0, 1].forEach((i) => this.send(i, { t: "end", id: this.cfg.id, winner: winnerAB == null || this.first == null ? null : this.core(winnerAB), reason: winReason, why: reason, result, sig, ...(extra[i] ?? {}) }));
    this.engine?.terminate();
    this.cfg.onEnd?.(this.result);
    return this.result;
  }
}
