// Draft online (Helios Bundle Draft, vedi "Helios Bundle Draft — Implementation Guide.md" §5): ogni giocatore tiene
// sul suo computer i posti che "ospita" (il suo; l'host anche quelli dei bot) e si passa i pacchetti con i vicini.
// Nessun coordinatore: lo stato pubblico (scelte fatte e pacchetti in coda di ogni posto) gira a tutti, i pacchetti
// e i binder solo a chi servono. Stessa interfaccia di DraftTable (table.js), così il tavolo (draft-table.js) è lo
// stesso del draft contro i bot.
//
// Rete astratta (vedi draft-room.js): { selfId, send(peerId, msg), broadcast(msg), on(fn(msg, from)) } più
// peerLeft(peerId) e peerJoined(peerId) chiamati da fuori.
//
// Anello e caduta di un giocatore (guida §5, con le decisioni del 2026-11-01):
//   - Ogni posto S ha un "custode" (escrow): chi ospita il primo posto dopo S ospitato da un altro computer. A ogni
//     cambiamento chi ospita S gli manda una copia di coda e binder, cifrata (NIP-44) con una chiave nuova che va a
//     tutti gli altri computer ma non a lui: né il custode né gli altri, da soli, possono leggerla (guard, "esc" e
//     "esk"). Con due soli computer non c'è nessun altro a cui dare la chiave e la copia non si manda: chi resta
//     ricostruisce i posti da quello che ha visto lui (takeBlind) e chi rientra riprende le sue carte dal suo browser
//     (saved). Le carte che chi resta non può conoscere sono sostituite da altre a caso (fill).
//   - Se il computer che ospita S cade, gli altri mandano le chiavi al custode ("esr") e lui prende il posto: un
//     fantasma (sceglie solo allo scadere del tempo) o, per un bot, il bot. Finché le chiavi non arrivano il posto è
//     "chiuso" (locked): i pacchetti che gli arrivano aspettano. Se non si riesce ad aprire la copia il draft si annulla.
//     Tutti fanno lo stesso calcolo sulla stessa mappa, quindi non serve accordarsi.
//   - Chi ha passato a S un pacchetto che forse si è perso con lui lo rimanda al custode (sent).
//   - S torna con il suo gettone (session token): il custode gli restituisce coda e binder e il posto torna suo.
//   - Se cade anche un vicino di un posto fantasma (chi lo ospita o il posto prima) il draft si annulla.
//   - I pacchetti hanno un id e il numero di scelte fatte: chi riceve due volte lo stesso pacchetto lo ignora.
import * as nip44 from "nostr-tools/nip44";
import { getCard, isExtraDeckCard } from "../data/db.js";
import { PACK_SIZE, rarityRank } from "./format.js";
import { makePack, seededRandom } from "./packs.js";
import { pickTime, DEFAULT_TIMER, DEFAULT_TIMERS, ROUNDS } from "./table.js";

const KEEP = 4; // copie cifrate, chiavi e pacchetti passati che si tengono per ogni posto (bastano gli ultimi)
const KEYS_WAIT = 4000; // ms: quanto si aspetta la chiave della copia più recente, poi va bene una precedente
const KEYS_MAX = 15000; // ms: senza nessuna chiave il posto non si può riprendere e il draft si annulla

const rid = () => [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** Oggetto di un pacchetto, con le carte divise tra Main ed Extra Deck secondo il loro tipo (come in table.js). */
function packItem(x, round) {
  const main = x.codes.filter((c) => !isExtraDeckCard(getCard(c)));
  const extra = x.codes.filter((c) => isExtraDeckCard(getCard(c)));
  return { uid: rid(), id: x.id, round, label: x.label, rarity: x.rarity, main, extra, ...(x.cover ? { cover: x.cover } : {}) };
}

export async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export class NetDraft {
  /**
   * @param net    rete (vedi sopra)
   * @param start  messaggio "start" dell'host: { format, seats: [{ name, bot, peer }], hashes, timers, seed, bestOf, pool }
   * @param opts   { me: il mio posto (null per chi rientra), now(), saved: vedi sotto }
   */
  constructor(net, start, { me = null, now = () => Date.now(), saved = null } = {}) {
    this.saved = saved; // chi rientra: le carte scelte prima di cadere, salvate nel suo browser
    this.onSave = null; // onSave(binder): da salvare nel browser a ogni cambiamento del mio posto
    this.net = net;
    this.format = start.format;
    this.timers = start.timers ?? DEFAULT_TIMERS;
    this.hashes = start.hashes ?? [];
    this.settings = { seed: start.seed, bestOf: start.bestOf, pool: start.pool, code: start.code, host: start.host };
    this.now = now;
    this.rnd = seededRandom((Math.random() * 2 ** 32) >>> 0);
    this.me = me;
    // Vista pubblica di ogni posto (per il giro del tavolo); i posti ospitati qui hanno anche coda e binder veri.
    this.seats = start.seats.map((s, i) => ({
      index: i,
      name: s.name,
      bot: !!s.bot,
      peer: s.peer,
      ghost: false,
      queue: [],
      binder: [],
      picks: [0, 0],
      selected: null,
      deadline: 0,
      botAt: 0,
    }));
    this.escrow = new Map(); // posto → ultime copie cifrate dei posti di cui sono custode: [{ kid, data, from }]
    this.keys = new Map(); // posto → ultime chiavi delle copie tenute da altri: [{ kid, key, from }]
    this.locked = new Map(); // posto preso ma ancora da aprire → { from, since, waiting, late, reclaim }
    this.released = new Map(); // chiavi arrivate per riprendere un posto: kid → chiave
    this.passed = new Map(); // posto ospitato qui → ultimi pacchetti passati: [{ to, pack }]
    this.sent = new Map(); // posto di un altro computer → ultimi pacchetti che gli ho mandato
    this.early = new Map(); // posto di cui sono custode → pacchetti arrivati qui prima di sapere che chi lo ospita è caduto
    this.openedAt = new Map(); // posto ospitato qui → round di cui ha già aperto il suo pacchetto
    this.seen = new Set(); // "posto:pacchetto:scelte" già ricevuti
    this.got = new Map(); // posto ospitato qui → ultimi pacchetti arrivati, com'erano: [{ id, n, round, uids }]
    this.left = new Map(); // posto ripreso → cosa resta dei pacchetti che chi è caduto aveva già passato: "pacchetto:scelte" → uid
    this.round = 0;
    this.done = false;
    this.aborted = null;
    this.opened = new Set(); // round già aperti qui
    this.listeners = new Set();
    this.offNet = net.on((msg, from) => this.onMessage(msg, from));
  }

  get n() {
    return this.seats.length;
  }

  hosted(i) {
    return this.seats[i]?.peer === this.net.selfId;
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(ev) {
    for (const fn of this.listeners) fn(ev);
  }

  close() {
    this.offNet?.();
    this.onSave = null;
    this.listeners.clear();
  }

  // ---------------------------------------------------------------- anello

  /** Custode del posto i: chi ospita il primo posto dopo i ospitato da un altro computer (null se non c'è). */
  escrowOf(i) {
    const owner = this.seats[i].peer;
    for (let k = 1; k < this.n; k++) {
      const p = this.seats[(i + k) % this.n].peer;
      if (p && p !== owner) return p;
    }
    return null;
  }

  nextSeat(i, round) {
    return (i + (round === 1 ? 1 : this.n - 1)) % this.n;
  }

  // ---------------------------------------------------------------- round e pacchetti

  start() {
    this.openRound(1);
  }

  /** Apre il round: ogni posto ospitato qui apre il suo pacchetto (nessun altro sa cosa contiene). */
  openRound(round) {
    if (this.opened.has(round) || this.done) return;
    this.opened.add(round);
    this.round = round;
    for (const s of this.seats) this.openPack(s.index, round);
    this.emit({ type: "round", round });
    this.publish();
  }

  /** Il posto i (ospitato qui) apre il suo pacchetto del round, se non l'ha già fatto (anche da un altro computer). */
  openPack(i, round) {
    if (!this.hosted(i) || this.locked.has(i)) return; // chiuso: si vede in unlock
    const opened = this.openedAt.get(i) ?? new Set();
    if (opened.has(round)) return;
    const p = makePack(this.format, round, this.rnd);
    if (!p) throw new Error(`Round ${round} has no items`);
    this.openedAt.set(i, opened.add(round));
    this.deliver(i, { id: rid(), round, n: 0, items: p.items.map((x) => packItem(x, round)) });
  }

  /** Un pacchetto va al posto `to`: a chi lo ospita. Se è un altro computer se ne tiene una copia, da rimandare se cade. */
  deliver(to, pack) {
    const host = this.seats[to].peer;
    if (host === this.net.selfId) return this.receive(to, pack);
    this.sent.set(to, [...(this.sent.get(to) ?? []).slice(1 - KEEP), structuredClone(pack)]);
    if (host) this.net.send(host, { t: "pack", seat: to, pack });
  }

  receive(i, pack) {
    const lock = this.locked.get(i);
    if (lock) return void lock.late.push(pack); // si guarda dopo, quando si sa cosa aveva già il posto (unlock)
    const key = `${i}:${pack.id}:${pack.n}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.got.set(i, [...(this.got.get(i) ?? []).slice(1 - KEEP * 2), { id: pack.id, n: pack.n, round: pack.round, uids: pack.items.map((x) => x.uid) }]);
    const s = this.seats[i];
    s.queue.push(pack);
    this.settle(i);
    if (s.queue.length === 1) this.show(s);
    this.guard(i);
    this.emit({ type: "pack", seat: i });
    this.publish();
  }

  show(s) {
    const pack = s.queue[0];
    s.selected = null;
    if (!pack) return;
    const t = this.now();
    const time = pickTime(pack.items.length, this.timers[pack.round - 1] ?? DEFAULT_TIMER) * 1000;
    s.deadline = t + time;
    s.botAt = t + Math.min(time - 300, 1200 + this.rnd() * 3800);
  }

  select(i, uid) {
    const s = this.seats[i];
    if (!this.hosted(i) || !s.queue[0]?.items.some((x) => x.uid === uid)) return;
    s.selected = uid;
    this.emit({ type: "select", seat: i });
  }

  pick(i, uid, auto = false) {
    const s = this.seats[i];
    if (!this.hosted(i)) return false;
    const pack = s.queue[0];
    const k = pack?.items.findIndex((x) => x.uid === uid) ?? -1;
    if (k < 0) return false;
    const [item] = pack.items.splice(k, 1);
    s.binder.push({ ...item, pickNo: s.picks[pack.round - 1] + 1, auto, n: pack.n });
    s.picks[pack.round - 1]++;
    s.queue.shift();
    // Prima la copia al custode, poi il pacchetto al vicino: se questo computer cade in mezzo, nella copia c'è già
    // cosa è stato scelto e il resto del pacchetto, che il custode può far arrivare lui.
    pack.n++;
    const to = this.nextSeat(i, pack.round);
    if (pack.items.length) this.passed.set(i, [...(this.passed.get(i) ?? []).slice(1 - Math.max(KEEP, this.n)), { to, pack: structuredClone(pack) }]);
    this.guard(i);
    if (pack.items.length) this.deliver(to, pack);
    this.show(s);
    this.emit({ type: "pick", seat: i, item, auto });
    this.publish();
    this.checkRound();
    return true;
  }

  autoChoice(pack) {
    const ranks = pack.items.map((x) => rarityRank(this.format, x.rarity));
    const top = Math.max(...ranks);
    const best = pack.items.filter((_, k) => ranks[k] === top);
    return best[Math.floor(this.rnd() * best.length)];
  }

  botChoice(pack) {
    return this.rnd() < 0.75 ? this.autoChoice(pack) : pack.items[Math.floor(this.rnd() * pack.items.length)];
  }

  /** Scelte dei bot e scadenze dei timer dei posti ospitati qui. Un fantasma sceglie solo allo scadere del tempo. */
  tick() {
    if (this.done || this.aborted || !this.round) return;
    if (this.locked.size) this.tryUnlock();
    const t = this.now();
    for (const s of this.seats) {
      if (!this.hosted(s.index)) continue;
      const pack = s.queue[0];
      if (!pack) continue;
      if (s.bot && t >= s.botAt) this.pick(s.index, this.botChoice(pack).uid);
      else if (t >= s.deadline) {
        const sel = s.ghost ? null : pack.items.find((x) => x.uid === s.selected);
        this.pick(s.index, (sel ?? this.autoChoice(pack)).uid, true);
      }
    }
  }

  timeLeft(i) {
    const s = this.seats[i];
    return this.hosted(i) && s.queue.length ? Math.max(0, (s.deadline - this.now()) / 1000) : null;
  }

  pool(i) {
    return this.seats[i].binder;
  }

  // ---------------------------------------------------------------- stato pubblico

  /** Scelte fatte e pacchetti in coda dei posti ospitati qui, a tutti. */
  publish() {
    const st = this.seats.filter((s) => this.hosted(s.index)).map((s) => [s.index, s.picks, s.queue.length]);
    if (st.length) this.net.broadcast({ t: "st", st });
  }

  status(st, from) {
    for (const [i, picks, q] of st) {
      const s = this.seats[i];
      if (!s || s.peer !== from) continue;
      s.picks = picks;
      // Posti degli altri: la coda è solo un numero (i pacchetti non si vedono).
      s.queue = Array(q).fill(null);
    }
    this.emit({ type: "status" });
    this.checkRound();
  }

  checkRound() {
    if (this.done || this.aborted || !this.round || this.locked.size) return;
    const r = this.round;
    // 15 scelte nel round = nessun pacchetto di quel round in coda (le code possono già avere quelli del round dopo,
    // aperti da chi se n'è accorto prima).
    if (!this.seats.every((s) => s.picks[r - 1] >= PACK_SIZE)) return;
    if (r < ROUNDS) this.openRound(r + 1);
    else {
      this.done = true;
      this.emit({ type: "done" });
    }
  }

  // ---------------------------------------------------------------- custode

  /** Gli altri computer del draft (una volta sola ognuno). */
  others() {
    return [...new Set(this.seats.map((s) => s.peer).filter((p) => p && p !== this.net.selfId))];
  }

  /** Pacchetti già arrivati al posto i ("pacchetto:scelte"). */
  seenAt(i) {
    return [...this.seen].filter((k) => k.startsWith(`${i}:`)).map((k) => k.slice(`${i}:`.length));
  }

  /** Copia cifrata del posto i (ospitato qui) al suo custode, la chiave a tutti gli altri. */
  guard(i) {
    const s = this.seats[i];
    const keeper = this.escrowOf(i);
    if (!this.hosted(i) || this.locked.has(i)) return;
    if (i === this.me) this.onSave?.(s.binder);
    const holders = this.others().filter((p) => p !== keeper);
    if (!keeper || !holders.length) return; // due soli computer: vedi takeBlind
    const kid = rid();
    const key = crypto.getRandomValues(new Uint8Array(32));
    const hex = [...key].map((b) => b.toString(16).padStart(2, "0")).join("");
    const state = { queue: s.queue, binder: s.binder, picks: s.picks, passed: (this.passed.get(i) ?? []).slice(-KEEP), seen: this.seenAt(i), opened: [...(this.openedAt.get(i) ?? [])] };
    const data = nip44.v2.encrypt(JSON.stringify(state), key);
    // Prima le chiavi: una copia senza chiave non servirebbe.
    for (const p of holders) this.net.send(p, { t: "esk", seat: i, kid, key: hex });
    this.net.send(keeper, { t: "esc", seat: i, kid, data });
  }

  /** La mappa dei posti è cambiata: custodi e computer con le chiavi possono essere altri, le copie si rifanno. */
  guardAll() {
    for (const s of this.seats) this.guard(s.index);
  }

  /** Gli ultimi pacchetti arrivati qui dal posto i (chi lo ospitava è caduto): dicono cosa aveva già scelto. */
  gotFrom(i) {
    return [...this.got].flatMap(([to, list]) => list.filter((g) => g.n > 0 && this.nextSeat(i, g.round) === to).map(({ id, n, round, uids }) => ({ id, n, round, uids })));
  }

  /** Cosa resta dei pacchetti passati dal posto i, da un altro computer o da questo. */
  learn(i, list) {
    const known = this.left.get(i) ?? new Map();
    for (const g of Array.isArray(list) ? list.slice(0, KEEP * 4) : []) if (Array.isArray(g?.uids)) known.set(`${g.id}:${g.n}`, Object.assign(new Set(g.uids), { n: g.n, round: g.round }));
    this.left.set(i, known);
  }

  /**
   * Scelte che chi è caduto aveva fatto ma che la sua ultima copia non ha (persa con lui): il pacchetto è già dal vicino
   * con una carta in meno, quella è sua. Sceglierne un'altra darebbe la stessa carta a due giocatori.
   */
  settle(i) {
    const known = this.left.get(i);
    const s = this.seats[i];
    if (!known?.size || !this.hosted(i) || this.locked.has(i)) return;
    const first = s.queue[0];
    s.queue = s.queue.filter((pack) => {
      const uids = known.get(`${pack.id}:${pack.n + 1}`);
      const gone = uids ? pack.items.filter((x) => !uids.has(x.uid)) : [];
      if (gone.length !== 1 || uids.size !== pack.items.length - 1) return true;
      s.binder.push({ ...gone[0], pickNo: s.picks[pack.round - 1] + 1, auto: false, n: pack.n });
      s.picks[pack.round - 1]++;
      return false;
    });
    // Pacchetto del round già aperto e passato, ma la copia non lo sa: non se ne apre un altro. Quale carta avesse preso
    // non lo sa nessuno: al suo posto una a caso, come da un pacchetto nuovo.
    const opened = this.openedAt.get(i) ?? new Set();
    for (const { n, round } of known.values()) {
      if (n !== 1 || !(round >= 1 && round <= ROUNDS) || opened.has(round)) continue;
      const item = makePack(this.format, round, this.rnd)?.items[0];
      if (!item) continue;
      this.openedAt.set(i, opened.add(round));
      s.binder.push({ ...packItem(item, round), pickNo: s.picks[round - 1] + 1, auto: true, n: 0 });
      s.picks[round - 1]++;
    }
    if (s.queue[0] !== first) this.show(s);
  }

  store(map, i, entry) {
    if (!this.seats[i]) return;
    // KEEP per ogni mittente: vale solo quello che arriva da chi ospitava il posto quando è caduto.
    const list = [...(map.get(i) ?? []), entry];
    const same = list.filter((e) => e.from === entry.from);
    map.set(i, same.length > KEEP ? list.filter((e) => e !== same[0]) : list);
  }

  // ---------------------------------------------------------------- cadute e rientri

  /** Un computer è uscito dalla stanza: i suoi posti passano ai custodi (o il draft si annulla). */
  peerLeft(peer) {
    if (this.done || this.aborted) return;
    const lost = this.seats.filter((s) => s.peer === peer);
    if (!lost.length) return;
    // Annullamento: cade un vicino di un posto fantasma (chi lo ospita o il posto prima).
    for (const g of this.seats.filter((s) => s.ghost)) {
      const prev = this.seats[(g.index - 1 + this.n) % this.n];
      if (g.peer === peer || prev.peer === peer) return this.abort("A second player left next to a seat that was already played by the timer");
    }
    const helpers = this.others().filter((p) => p !== peer); // chi può avere le chiavi
    const keepers = lost.map((s) => this.escrowOf(s.index));
    if (keepers.some((k) => !k || k === peer)) return this.abort("Nobody can take over the seat of the player who left");
    lost.forEach((s, k) => {
      s.peer = keepers[k];
      s.ghost = !s.bot;
      s.selected = null;
    });
    if (!helpers.length) return this.takeBlind(lost, peer);
    // Prima si chiudono tutti i posti presi, poi si manda il resto: quello che arriva nel frattempo aspetta (unlock
    // scarta i pacchetti che il posto aveva già visto, quindi niente arriva due volte).
    for (const s of lost) if (s.peer === this.net.selfId) this.locked.set(s.index, { from: peer, since: this.now(), waiting: new Set(helpers), late: this.early.get(s.index) ?? [], reclaim: null });
    this.early.clear();
    for (const s of lost) {
      if (s.peer !== this.net.selfId) {
        const keys = (this.keys.get(s.index) ?? []).filter((k) => k.from === peer).map(({ kid, key }) => ({ kid, key }));
        this.net.send(s.peer, { t: "esr", seat: s.index, keys, got: this.gotFrom(s.index) });
      } else this.learn(s.index, this.gotFrom(s.index));
      this.keys.delete(s.index);
      const again = this.sent.get(s.index) ?? [];
      this.sent.delete(s.index);
      for (const pack of again) this.deliver(s.index, pack);
    }
    this.guardAll();
    this.emit({ type: "ghost", seats: lost.map((s) => s.index) });
    this.publish();
    this.tryUnlock();
  }

  /** Il pacchetto aperto dal posto `origin` ha n scelte: in che posto è. */
  seatAt(origin, round, n) {
    return (((origin + (round === 1 ? n : -n)) % this.n) + this.n) % this.n;
  }

  /**
   * Con due soli computer: chi resta prende i posti dell'altro senza averne una copia. Di ogni pacchetto si sa solo
   * l'ultima volta che è passato di qui: riparte da lì, e quelli mai arrivati si riaprono. Le scelte che l'altro aveva
   * fatto dopo si rifanno; quelle di prima sono carte sconosciute, sostituite da altre a caso (fill) finché non rientra.
   */
  takeBlind(lost, peer) {
    // Anche i posti presi da poco e ancora chiusi: chi aveva le chiavi non c'è più.
    lost = [...lost, ...[...this.locked.keys()].map((i) => this.seats[i])];
    this.locked.clear();
    const gone = new Set(lost.map((s) => s.index));
    this.stale = peer; // i suoi pacchetti in ritardo non valgono più
    const at = new Map(); // "round:posto che l'ha aperto" → { n, pack? }
    const note = (seat, round, n, held, pack = null) => {
      // held: il posto ha il pacchetto con n scelte; se no l'ha già passato (con n scelte, compresa la sua)
      const key = `${round}:${this.seatAt(seat, round, -(held ? n : n - 1))}`;
      const old = at.get(key);
      if (!old || n > old.n || (n === old.n && pack && !old.pack)) at.set(key, { n, pack });
    };
    for (const s of this.seats) {
      if (gone.has(s.index)) continue;
      for (const x of s.binder) note(s.index, x.round, x.n + 1, false);
      for (const { pack } of this.passed.get(s.index) ?? []) note(s.index, pack.round, pack.n, false, pack);
      for (const pack of s.queue) note(s.index, pack.round, pack.n, true, pack);
    }
    const fresh = (round) => makePack(this.format, round, this.rnd).items.map((x) => packItem(x, round));
    for (const s of lost) {
      const i = s.index;
      Object.assign(s, { queue: [], binder: [], picks: [0, 0] });
      for (const map of [this.escrow, this.keys, this.sent, this.early, this.passed, this.left, this.got]) map.delete(i);
      for (const key of [...this.seen]) if (key.startsWith(`${i}:`)) this.seen.delete(key);
      const opened = new Set();
      for (let round = 1; round <= ROUNDS; round++) {
        if (round < this.round || at.has(`${round}:${i}`)) opened.add(round);
        for (let n = 0; n < PACK_SIZE; n++) {
          const pos = round < this.round ? PACK_SIZE : (at.get(`${round}:${this.seatAt(i, round, -n)}`)?.n ?? 0);
          if (n >= pos) continue;
          const items = fresh(round);
          const item = s.bot ? this.autoChoice({ items }) : items[0];
          s.binder.push({ ...item, pickNo: ++s.picks[round - 1], auto: true, n, fill: true });
        }
      }
      this.openedAt.set(i, opened);
    }
    for (const [key, { n, pack }] of at) {
      const [round, origin] = key.split(":").map(Number);
      const to = this.seatAt(origin, round, n);
      if (round < this.round || n >= PACK_SIZE || !gone.has(to)) continue;
      this.receive(to, pack ? structuredClone(pack) : { id: rid(), round, n, items: fresh(round).slice(n) });
    }
    for (const s of lost) for (const round of this.opened) this.openPack(s.index, round);
    this.emit({ type: "ghost", seats: [...gone] });
    this.publish();
    this.checkRound();
  }

  /** Posti presi e ancora chiusi: si aprono con la copia più recente di cui c'è la chiave (vedi KEYS_WAIT e KEYS_MAX). */
  tryUnlock() {
    for (const [i, lock] of [...this.locked]) {
      if (this.aborted) return;
      const waited = this.now() - lock.since;
      const copies = (this.escrow.get(i) ?? []).filter((e) => e.from === lock.from);
      const all = !lock.waiting.size || waited > KEYS_WAIT;
      // Si aspettano tutti anche con la chiave già qui: dicono pure cosa era già stato scelto (settle).
      for (let k = all ? copies.length - 1 : -1; k >= 0; k--) {
        const state = this.openCopy(copies[k]);
        if (!state) continue;
        this.unlock(i, state);
        break;
      }
      if (this.locked.has(i) && (waited > KEYS_MAX || (!lock.waiting.size && waited > KEYS_WAIT))) {
        const reason = "The seat of the player who left could not be recovered";
        this.net.broadcast({ t: "abort", reason });
        this.abort(reason);
      }
    }
  }

  openCopy(copy) {
    if (copy?.state) return copy.state;
    const hex = this.released.get(copy?.kid);
    if (!hex) return null;
    try {
      return JSON.parse(nip44.v2.decrypt(copy.data, Uint8Array.from(hex.match(/../g), (x) => parseInt(x, 16))));
    } catch {
      return null;
    }
  }

  /** Questo computer riprende il posto i dalla copia: coda, binder, pacchetti arrivati intanto e quelli forse persi. */
  unlock(i, state) {
    const s = this.seats[i];
    const lock = this.locked.get(i);
    this.locked.delete(i);
    this.escrow.delete(i);
    s.queue = state.queue;
    s.binder = state.binder;
    s.picks = state.picks;
    for (const key of state.seen) this.seen.add(`${i}:${key}`);
    this.passed.set(i, state.passed);
    this.openedAt.set(i, new Set(state.opened));
    this.settle(i);
    this.show(s);
    this.guard(i);
    for (const round of this.opened) this.openPack(i, round);
    for (const pack of lock.late) this.receive(i, pack);
    for (const r of state.passed) this.deliver(r.to, structuredClone(r.pack));
    this.publish();
    this.checkRound();
    if (lock.reclaim) this.reclaim(...lock.reclaim);
  }

  abort(reason) {
    if (this.aborted) return;
    this.aborted = reason;
    this.emit({ type: "abort", reason });
  }

  /** Chi rientra chiede il suo posto a tutti (lo restituisce chi lo ospita, se il gettone è giusto). */
  askSeat(seat, token, to = null) {
    this.reclaiming = seat;
    const msg = { t: "reclaim", seat, token };
    if (to) this.net.send(to, msg);
    else this.net.broadcast(msg);
  }

  /** Rientro con il gettone: chi ospita il posto glielo restituisce. */
  async reclaim(msg, from) {
    const i = msg.seat;
    const s = this.seats[i];
    if (!s || s.bot || !s.ghost || !this.hosted(i)) return;
    if ((await sha256(String(msg.token))) !== this.hashes[i]) return;
    if (!s.ghost || !this.hosted(i)) return; // cambiato mentre si controllava il gettone
    const lock = this.locked.get(i);
    if (lock) return void (lock.reclaim = [msg, from]); // si risponde appena il posto è aperto
    const back = structuredClone({ queue: s.queue, binder: s.binder, picks: s.picks, seen: this.seenAt(i), passed: (this.passed.get(i) ?? []).slice(-KEEP), opened: [...(this.openedAt.get(i) ?? [])] });
    this.net.send(from, { t: "handback", seat: i, state: this.snapshot(), ...back });
    this.net.broadcast({ t: "seat", seat: i, peer: from });
    this.reassign(i, from);
    // Se cade di nuovo prima di mandare la sua prima copia vale questa (questo computer la conosceva già).
    this.escrow.set(i, [{ from, state: back }]);
  }

  reassign(i, peer) {
    const s = this.seats[i];
    s.peer = peer;
    s.ghost = false;
    if (peer !== this.net.selfId) {
      s.queue = Array(s.queue.length).fill(null);
      s.binder = [];
      this.passed.delete(i);
    }
    this.guardAll();
    this.emit({ type: "seat", seat: i });
  }

  /** Stato pubblico del tavolo, per chi rientra. */
  snapshot() {
    return {
      round: this.round,
      opened: [...this.opened],
      seats: this.seats.map((s) => ({ name: s.name, bot: s.bot, peer: s.peer, ghost: s.ghost, picks: s.picks, q: s.queue.length })),
    };
  }

  /** Rientrato: il posto torna mio, con coda e binder tenuti dal custode. */
  restore(msg) {
    const st = msg.state;
    this.round = st.round;
    for (const r of st.opened) this.opened.add(r);
    st.seats.forEach((x, i) => {
      Object.assign(this.seats[i], { peer: x.peer, ghost: x.ghost, picks: x.picks, queue: Array(x.q).fill(null) });
    });
    const s = this.seats[msg.seat];
    this.me = msg.seat;
    s.peer = this.net.selfId;
    s.ghost = false;
    s.queue = msg.queue;
    // Chi teneva il posto non conosceva queste carte: sono quelle salvate qui (stesso round, stesso pacchetto).
    const mine = Array.isArray(this.saved) ? this.saved.filter((x) => x && !x.fill) : [];
    s.binder = msg.binder.map((x) => {
      const own = x.fill && mine.find((y) => y.round === x.round && y.n === x.n);
      return own ? { ...own, pickNo: x.pickNo } : x;
    });
    s.picks = msg.picks;
    for (const p of s.queue) this.seen.add(`${s.index}:${p.id}:${p.n}`);
    for (const key of msg.seen ?? []) this.seen.add(`${s.index}:${key}`);
    this.passed.set(s.index, msg.passed ?? []);
    this.openedAt.set(s.index, new Set(msg.opened ?? st.opened));
    this.show(s);
    this.guard(s.index);
    this.emit({ type: "restored" });
    this.publish();
  }

  // ---------------------------------------------------------------- messaggi

  onMessage(msg, from) {
    if (!msg || this.aborted) return;
    switch (msg.t) {
      case "pack":
        if (from === this.stale && !this.seats.some((s) => s.peer === from)) break; // caduto: vedi takeBlind
        if (this.hosted(msg.seat)) this.receive(msg.seat, msg.pack);
        else if (this.seats[msg.seat]) {
          // Sono il custode: forse chi lo ospitava è caduto e qui non si sa ancora. Si tiene per quando lo si prende.
          if (this.escrowOf(msg.seat) === this.net.selfId) this.early.set(msg.seat, [...(this.early.get(msg.seat) ?? []).slice(1 - KEEP * 2), msg.pack]);
          // Arrivato a chi non ospita più quel posto (la mappa è cambiata nel frattempo): lo si inoltra.
          if (this.seats[msg.seat].peer && this.seats[msg.seat].peer !== from) this.net.send(this.seats[msg.seat].peer, msg);
        }
        break;
      case "esc":
        if (typeof msg.data === "string") this.store(this.escrow, msg.seat, { kid: msg.kid, data: msg.data, from });
        break;
      case "esk":
        this.store(this.keys, msg.seat, { kid: msg.kid, key: msg.key, from });
        break;
      case "esr":
        // Può arrivare prima che questo computer si accorga della caduta: le chiavi si tengono comunque.
        for (const k of Array.isArray(msg.keys) ? msg.keys : []) this.released.set(k.kid, k.key);
        this.learn(msg.seat, msg.got);
        if (this.hosted(msg.seat)) this.settle(msg.seat);
        this.locked.get(msg.seat)?.waiting.delete(from);
        this.tryUnlock();
        break;
      case "st":
        this.status(msg.st, from);
        break;
      case "reclaim":
        this.reclaim(msg, from);
        break;
      case "handback":
        // Chi rientra non sa chi ospitava il suo posto: vale la prima restituzione del posto che ha chiesto.
        if (this.me == null && msg.seat === this.reclaiming) this.restore(msg);
        break;
      case "seat":
        if (this.seats[msg.seat] && this.seats[msg.seat].peer === from) this.reassign(msg.seat, msg.peer);
        break;
      case "abort":
        this.abort(msg.reason || "The draft was cancelled");
        break;
    }
  }
}
