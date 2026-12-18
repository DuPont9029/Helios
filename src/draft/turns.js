// Tavoli delle modalità a turni e del Sealed (vedi "Draft Format Description.md"): nessuna interfaccia e nessuna
// rete, come DraftTable (table.js). Chi li usa chiama le azioni del giocatore e tick(), e ascolta onChange.
// Per ora tutti i posti sono su questo computer (giocatore + bot).
//
//   SnakeTable   Rochester (un pacchetto alla volta, scoperto per tutti) e Rotisserie (tutto il pool scoperto): si
//                sceglie una carta a testa a serpentina (1, 2, ... N, N, ... 2, 1, 1, 2, ...). Nel Rochester il
//                pacchetto dopo lo apre il posto successivo; nel Rotisserie l'ordine dei posti è a caso e si finisce
//                dopo le scelte stabilite dal formato o quando il pool è vuoto.
//   WinstonTable 2 posti, mazzo coperto e N pile: si guarda una pila alla volta, la si prende (e si rimpiazza con una
//                carta del mazzo) o la si rifiuta (e ci si aggiunge una carta); rifiutata l'ultima si pesca la prima
//                carta del mazzo. Quando il mazzo è finito l'ultima pila non si può più rifiutare.
//   GridTable    2 posti, griglie 3×3 scoperte: chi inizia prende una riga o una colonna, l'altro una riga o una
//                colonna tra le carte rimaste; il resto si scarta. Chi inizia si alterna a ogni griglia.
//   sealedTable  nessuna scelta: ogni posto apre i suoi pacchetti.
//
// Timer per turno (secondi, scelti dall'host). Allo scadere: Rochester e Rotisserie la selezione confermata o una carta
// a caso tra quelle della rarità più alta; Grid la riga o colonna con più carte della rarità più alta; Winston rifiuta
// la pila (o la prende, se non si può rifiutare).
import { getCard, isExtraDeckCard } from "../data/db.js";
import { modeSettings, rarityRank } from "./format.js";
import { seededRandom, dealPacks, dealCards } from "./packs.js";

export const DEFAULT_TURN = 60;
export const DEFAULT_PILE = 30;

let uidSeq = 0;
const uid = () => `t${(++uidSeq).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** Carta del pool come oggetto scelto (round 2 = carta singola, vedi format.js). */
function cardItem(x) {
  const main = x.codes.filter((c) => !isExtraDeckCard(getCard(c)));
  const extra = x.codes.filter((c) => isExtraDeckCard(getCard(c)));
  return { uid: uid(), id: x.id, round: 2, label: x.label, rarity: x.rarity, main, extra };
}

const newSeat = (s, i, rounds = 1) => ({ index: i, name: s.name, bot: !!s.bot, queue: [], binder: [], picks: Array(rounds).fill(0), selected: null, deadline: 0, botAt: 0 });

/** Posto nella serpentina alla scelta p (da 0) con n posti: 0..n-1, poi n-1..0, poi di nuovo 0..n-1. */
export function snakeIndex(p, n) {
  const j = p % n;
  return Math.floor(p / n) % 2 ? n - 1 - j : j;
}

/** Base comune: posti, eventi, timer del turno, bot. */
class TurnBase {
  constructor(format, seats, { turnTime = DEFAULT_TURN, seed = (Math.random() * 2 ** 32) >>> 0, now = () => Date.now(), rounds = 1 } = {}) {
    this.format = format;
    this.turnTime = turnTime;
    this.now = now;
    this.rnd = seededRandom(seed);
    this.seats = seats.map((s, i) => newSeat(s, i, rounds));
    this.round = 0;
    this.rounds = rounds;
    this.done = false;
    this.turn = -1; // posto che deve scegliere
    this.deadline = 0;
    this.botAt = 0;
    this.log = []; // scelte pubbliche: { seat, text, codes }
    this.listeners = new Set();
  }
  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  emit(ev) {
    for (const fn of this.listeners) fn(ev);
  }
  /** Tocca a `seat`: parte il timer (e, per un bot, il momento della sua scelta). */
  setTurn(seat) {
    this.turn = seat;
    for (const s of this.seats) s.selected = null;
    const t = this.now();
    const time = this.turnTime * 1000;
    this.deadline = t + time;
    this.botAt = t + Math.min(time - 300, 900 + this.rnd() * 2600);
  }
  /** Secondi rimasti a chi deve scegliere (null se non c'è un turno). */
  turnLeft() {
    return this.done || this.turn < 0 ? null : Math.max(0, (this.deadline - this.now()) / 1000);
  }
  /** Secondi rimasti al posto, se tocca a lui. */
  timeLeft(seatIndex) {
    return seatIndex === this.turn ? this.turnLeft() : null;
  }
  tick() {
    if (this.done || this.turn < 0) return;
    const t = this.now();
    const s = this.seats[this.turn];
    if (s.bot && t >= this.botAt) this.botMove();
    else if (t >= this.deadline) this.timeout();
  }
  finish() {
    this.done = true;
    this.turn = -1;
    for (const s of this.seats) s.queue = [];
    this.emit({ type: "done" });
  }
  rank(x) {
    return rarityRank(this.format, x.rarity);
  }
  /** A caso tra gli oggetti della rarità più alta. */
  topChoice(items) {
    const ranks = items.map((x) => this.rank(x));
    const top = Math.max(...ranks);
    const best = items.filter((_, i) => ranks[i] === top);
    return best[Math.floor(this.rnd() * best.length)];
  }
  /** Carte scelte da un posto: pubbliche nel Rochester, nel Rotisserie e nel Grid. */
  picksOf(seatIndex) {
    return this.seats[seatIndex].binder;
  }
}

// ---------------------------------------------------------------- Rochester e Rotisserie

export class SnakeTable extends TurnBase {
  constructor(format, seats, opts = {}) {
    const st = modeSettings(format);
    const rochester = format.mode === "rochester";
    super(format, seats, { ...opts, rounds: rochester ? st.rounds : 1 });
    this.rochester = rochester;
    const n = this.seats.length;
    if (rochester) {
      const dealt = dealPacks(format, n * st.rounds, st.packSize, this.rnd);
      if (!dealt) throw new Error(`The pool needs ${n * st.rounds * st.packSize} cards for ${n} players`);
      this.packs = dealt.packs.map((p) => p.map(cardItem));
      this.packSize = st.packSize;
    } else {
      // Rotisserie: un solo "pacchetto" con tutto il pool; ordine dei posti a caso.
      this.packs = [dealCards(format, this.rnd).map(cardItem)];
      this.order = this.seats.map((s) => s.index).sort(() => this.rnd() - 0.5);
      this.quota = st.picks;
      this.packSize = this.packs[0].length;
    }
    this.totalPicks = rochester ? null : this.quota;
    this.packNo = -1;
    this.board = null; // { id, round, items }: il pacchetto (o il pool) scoperto sul tavolo
    this.p = 0; // scelte fatte dal pacchetto sul tavolo
  }
  start() {
    this.openBoard(0);
  }
  /** Chi apre il pacchetto k: il posto k (mod N); nel Rotisserie il primo dell'ordine a caso. */
  seatAt(p) {
    const n = this.seats.length;
    if (!this.rochester) return this.order[snakeIndex(p, n)];
    return (this.packNo + snakeIndex(p, n)) % n;
  }
  openBoard(k) {
    this.packNo = k;
    this.p = 0;
    const round = this.rochester ? Math.floor(k / this.seats.length) + 1 : 1;
    const newRound = round !== this.round;
    this.round = round;
    this.board = { id: uid(), round, items: this.packs[k] };
    this.nextTurn();
    if (newRound) this.emit({ type: "round", round });
    this.emit({ type: "board" });
  }
  nextTurn() {
    for (const s of this.seats) s.queue = [];
    const seat = this.seatAt(this.p);
    this.seats[seat].queue = [this.board];
    this.setTurn(seat);
    this.emit({ type: "turn", seat });
  }
  select(seatIndex, itemUid) {
    if (seatIndex !== this.turn || !this.board.items.some((x) => x.uid === itemUid)) return;
    this.seats[seatIndex].selected = itemUid;
    this.emit({ type: "select", seat: seatIndex });
  }
  pick(seatIndex, itemUid, auto = false) {
    if (this.done || seatIndex !== this.turn) return false;
    const i = this.board.items.findIndex((x) => x.uid === itemUid);
    if (i < 0) return false;
    const s = this.seats[seatIndex];
    const [item] = this.board.items.splice(i, 1);
    const r = this.round - 1;
    s.picks[r]++;
    s.binder.push({ ...item, pickNo: this.rochester ? this.p + 1 : s.picks[r], auto });
    this.log.push({ seat: seatIndex, text: item.label, codes: [...item.main, ...item.extra] });
    this.p++;
    this.emit({ type: "pick", seat: seatIndex, item, auto });
    this.advance();
    return true;
  }
  advance() {
    if (this.rochester) {
      if (this.board.items.length) return this.nextTurn();
      if (this.packNo + 1 < this.packs.length) return this.openBoard(this.packNo + 1);
      return this.finish();
    }
    // Rotisserie: finito quando ognuno ha le sue scelte o il pool è vuoto.
    const full = this.seats.every((s) => s.picks[0] >= this.quota);
    if (full || !this.board.items.length) return this.finish();
    // Chi ha già tutte le sue scelte salta il turno (succede solo se il pool finisce in modo diseguale: qui no).
    let guard = 0;
    while (this.seats[this.seatAt(this.p)].picks[0] >= this.quota && guard++ < this.seats.length * 2) this.p++;
    this.nextTurn();
  }
  timeout() {
    const s = this.seats[this.turn];
    const sel = this.board.items.find((x) => x.uid === s.selected);
    this.pick(this.turn, (sel ?? this.topChoice(this.board.items)).uid, true);
  }
  botMove() {
    const items = this.board.items;
    const x = this.rnd() < 0.75 ? this.topChoice(items) : items[Math.floor(this.rnd() * items.length)];
    this.pick(this.turn, x.uid);
  }
}

// ---------------------------------------------------------------- Winston

export class WinstonTable extends TurnBase {
  constructor(format, seats, opts = {}) {
    super(format, seats, { ...opts, turnTime: opts.turnTime ?? DEFAULT_PILE });
    const st = modeSettings(format);
    this.deck = dealCards(format, this.rnd, st.cards).map(cardItem);
    if (this.deck.length < st.cards) throw new Error(`The pool needs ${st.cards} cards`);
    this.piles = Array.from({ length: st.piles }, () => [this.deck.shift()]);
    this.look = 0; // pila che sta guardando chi è di turno
    this.totalCards = st.cards;
  }
  start() {
    this.round = 1;
    this.startTurn(Math.floor(this.rnd() * 2));
    this.emit({ type: "round", round: 1 });
  }
  firstPile(from = 0) {
    for (let i = from; i < this.piles.length; i++) if (this.piles[i].length) return i;
    return -1;
  }
  startTurn(seat) {
    this.look = this.firstPile();
    if (this.look < 0) return this.finish();
    this.setTurn(seat);
    this.emit({ type: "turn", seat });
  }
  /** La pila guardata si può rifiutare? (Serve un'altra pila dopo o una carta nel mazzo da pescare.) */
  canPass() {
    return this.firstPile(this.look + 1) >= 0 || this.deck.length > 0;
  }
  /** La pila che sta guardando chi è di turno (solo lui la vede). */
  pile() {
    return this.piles[this.look] ?? [];
  }
  take(seatIndex, auto = false) {
    if (this.done || seatIndex !== this.turn) return false;
    const s = this.seats[seatIndex];
    const got = this.piles[this.look];
    for (const x of got) s.binder.push({ ...x, pickNo: s.binder.length + 1, auto });
    s.picks[0] += got.length;
    this.piles[this.look] = this.deck.length ? [this.deck.shift()] : [];
    this.log.push({ seat: seatIndex, text: `took pile ${this.look + 1} (${got.length} card${got.length > 1 ? "s" : ""})` });
    this.emit({ type: "pick", seat: seatIndex, item: { label: `pile ${this.look + 1}`, main: got.flatMap((x) => x.main), extra: got.flatMap((x) => x.extra) }, auto, cards: got });
    this.startTurn(1 - seatIndex);
    return true;
  }
  pass(seatIndex, auto = false) {
    if (this.done || seatIndex !== this.turn) return false;
    if (!this.canPass()) return this.take(seatIndex, auto);
    if (this.deck.length) this.piles[this.look].push(this.deck.shift());
    const next = this.firstPile(this.look + 1);
    if (next >= 0) {
      this.look = next;
      this.setTurn(seatIndex);
      this.emit({ type: "look", seat: seatIndex });
      return true;
    }
    // Rifiutata l'ultima pila: si pesca la prima carta del mazzo, senza poterla rifiutare.
    const s = this.seats[seatIndex];
    const x = this.deck.shift();
    if (x) {
      s.binder.push({ ...x, pickNo: s.binder.length + 1, auto });
      s.picks[0]++;
    }
    this.log.push({ seat: seatIndex, text: "refused every pile and drew the top card of the deck" });
    this.emit({ type: "pick", seat: seatIndex, item: x ?? { label: "nothing", main: [], extra: [] }, auto, blind: true, cards: x ? [x] : [] });
    this.startTurn(1 - seatIndex);
    return true;
  }
  timeout() {
    this.canPass() ? this.pass(this.turn, true) : this.take(this.turn, true);
  }
  botMove() {
    const pile = this.pile();
    const top = this.format.rarities.length - 1;
    const good = pile.some((x) => this.rank(x) >= top - 1 && top >= 1);
    const take = !this.canPass() || pile.length >= 3 || good || this.rnd() < 0.12;
    take ? this.take(this.turn) : this.pass(this.turn);
  }
}

// ---------------------------------------------------------------- Grid

/** Righe (0-2) e colonne (3-5) della griglia: indici delle celle. */
export const GRID_LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8]];
export const lineName = (l) => (l < 3 ? `row ${l + 1}` : `column ${l - 2}`);

export class GridTable extends TurnBase {
  constructor(format, seats, opts = {}) {
    super(format, seats, opts);
    const st = modeSettings(format);
    const cards = dealCards(format, this.rnd, st.grids * 9).map(cardItem);
    if (cards.length < st.grids * 9) throw new Error(`The pool needs ${st.grids * 9} cards`);
    this.grids = Array.from({ length: st.grids }, (_, g) => cards.slice(g * 9, g * 9 + 9));
    this.g = -1;
    this.cells = null; // griglia sul tavolo: 9 oggetti o null (già presi)
    this.stage = 0; // 0 = sceglie chi inizia, 1 = l'altro
    this.first = Math.floor(this.rnd() * 2);
    this.rounds = st.grids;
  }
  start() {
    this.nextGrid();
  }
  nextGrid() {
    this.g++;
    if (this.g >= this.grids.length) return this.finish();
    this.cells = [...this.grids[this.g]];
    this.stage = 0;
    this.round = this.g + 1;
    this.setTurn((this.first + this.g) % 2);
    this.emit({ type: "round", round: this.round });
  }
  /** Carte rimaste nella riga o colonna. */
  lineCards(l) {
    return GRID_LINES[l].map((i) => this.cells[i]).filter(Boolean);
  }
  canTake(l) {
    return !this.done && this.lineCards(l).length > 0;
  }
  take(seatIndex, l, auto = false) {
    if (this.done || seatIndex !== this.turn || !this.canTake(l)) return false;
    const s = this.seats[seatIndex];
    const got = this.lineCards(l);
    for (const i of GRID_LINES[l]) this.cells[i] = null;
    for (const x of got) s.binder.push({ ...x, pickNo: this.g + 1, auto });
    s.picks[0] += got.length;
    this.log.push({ seat: seatIndex, text: `took ${lineName(l)} of grid ${this.g + 1}`, codes: got.flatMap((x) => [...x.main, ...x.extra]) });
    this.emit({ type: "pick", seat: seatIndex, item: { label: lineName(l), main: got.flatMap((x) => x.main), extra: got.flatMap((x) => x.extra) }, auto, cards: got });
    if (this.stage === 0) {
      this.stage = 1;
      this.setTurn(1 - seatIndex);
      this.emit({ type: "turn" });
    } else this.nextGrid(); // le carte rimaste si scartano
    return true;
  }
  /** Riga o colonna migliore: più carte della rarità più alta della griglia, poi più carte, poi a caso. */
  bestLine() {
    const left = this.cells.filter(Boolean);
    const top = Math.max(...left.map((x) => this.rank(x)));
    const score = (l) => {
      const c = this.lineCards(l);
      return c.filter((x) => this.rank(x) === top).length * 10 + c.length + this.rnd() * 0.5;
    };
    const lines = GRID_LINES.map((_, l) => l).filter((l) => this.canTake(l));
    return lines.sort((a, b) => score(b) - score(a))[0];
  }
  timeout() {
    this.take(this.turn, this.bestLine(), true);
  }
  botMove() {
    const lines = GRID_LINES.map((_, l) => l).filter((l) => this.canTake(l));
    this.take(this.turn, this.rnd() < 0.8 ? this.bestLine() : lines[Math.floor(this.rnd() * lines.length)]);
  }
}

// ---------------------------------------------------------------- Sealed

/** Sealed: ogni posto riceve i suoi pacchetti (seat.packs) e il pool è tutto quello che contengono. */
export function sealedTable(format, seats, { seed = (Math.random() * 2 ** 32) >>> 0 } = {}) {
  const st = modeSettings(format);
  const rnd = seededRandom(seed);
  const dealt = dealPacks(format, seats.length * st.packs, st.packSize, rnd);
  if (!dealt) throw new Error(`The pool needs ${seats.length * st.packs * st.packSize} cards for ${seats.length} players`);
  return {
    format,
    done: true,
    seats: seats.map((s, i) => {
      const packs = dealt.packs.slice(i * st.packs, (i + 1) * st.packs).map((p) => p.map(cardItem));
      return { ...newSeat(s, i), packs, binder: packs.flat().map((x, k) => ({ ...x, pickNo: (k % st.packSize) + 1 })) };
    }),
  };
}
