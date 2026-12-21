// Classifica ELO senza server: i risultati delle partite classificate sono firmati da entrambi i giocatori
// (identity.js) e pubblicati come eventi Nostr sui relay pubblici; ogni client scarica gli eventi, verifica
// le firme e calcola da sé la classifica, con le stesse regole per tutti.
//
// Una partita classificata ha:
//  - un "start" firmato da entrambi prima di giocare (id della partita = impronta del seed comune, giocatori
//    e nomi): prova che i due hanno accettato di giocarla;
//  - un "result" firmato da entrambi a fine duello (il vincitore lo calcola ognuno con il proprio motore,
//    che è deterministico: se non coincide, nessuno dei due firma);
//  - chi esce (Leave, Surrender, chiusura della scheda) perde: la sua firma della sconfitta è pronta da inizio
//    partita e parte subito, l'avversario la controfirma e il risultato si pubblica come gli altri;
//  - se il collegamento cade, i due client si ritrovano sui relay e il duello riprende (resume-link.js); chi non torna
//    in 10 minuti ha abbandonato, e l'altro pubblica un "abandon" con lo start firmato da entrambi.
// A ogni scelta il giocatore di turno firma "tocca a me" (turnContent): è la prova di chi doveva giocare. Un abandon
//    con la firma di turno dell'altro vale una vittoria piena; senza, chi è sparito perde ma chi lo dichiara non
//    guadagna punti (la firma è solo la sua). Se entrambi lo dichiarano perde chi doveva ancora giocare secondo la
//    firma dell'altro; se non si capisce, tutti e due.
// Regole del rating: tutti partono da 1500, K = 32. Contro lo stesso avversario le prime 5 partite valgono piene, poi
// ognuna la metà di quella prima (contro le partite "pilotate" tra due account propri): conta quante ce ne sono tra le
// ultime 20 di ognuno dei due, quindi il valore risale giocando con altri. La data non c'entra: la scrive chi pubblica.
import { schnorr } from "@noble/secp256k1";
import { settings } from "../data/settings.js";
import { readPages } from "./relay-read.js";
import { identity, canonical, sha256Hex, signHash, verifyHash, fromHex, toHex } from "./identity.js";

export const APP = "helios-elo";
const VERSION = 1;
const TAG = "helios-elo-v1";
const KIND = 30078; // NIP-78: dati di un'applicazione (non compaiono nei feed social)
export const START_RATING = 1500;
const K = 32;
const FULL_PER_PAIR = 5; // partite a valore pieno contro lo stesso avversario
const PAIR_WINDOW = 20; // tra le ultime partite di ogni giocatore
const SINCE = Date.UTC(2026, 9, 21) / 1000; // le classificate non esistevano prima: le date più vecchie valgono come questa
// Amici, inviti, matchmaking e classifica passano da qui: più relay sani = meno messaggi persi. offchain.pub non
// risponde più (ottobre 2026); damus e nos.lol a volte cadono o limitano, restano per i client delle versioni prima.
const DEFAULT_RELAYS = ["wss://relay.damus.io", "wss://nos.lol", "wss://relay.primal.net", "wss://relay.snort.social", "wss://nostr.mom", "wss://nostr.oxtr.dev"];
const OUTBOX = "ygoweb.eloOutbox";

/** Relay usati per la classifica (Settings → eloRelays, uno per riga, sostituisce quelli predefiniti). */
export function eloRelays() {
  const custom = String(settings.eloRelays ?? "").split(/\s+/).filter((u) => /^wss?:\/\//.test(u));
  return custom.length ? custom : DEFAULT_RELAYS;
}

// ---------------------------------------------------------------- contenuti firmati

const HEX64 = /^[0-9a-f]{64}$/;
const cleanName = (n) => String(n ?? "").slice(0, 40) || "Duelist";

/** Start della partita: stesso contenuto (e hash) per i due giocatori. players: [{ pk, name }]. */
export function startContent(match, players) {
  const ps = players.map((p) => ({ pk: p.pk, name: cleanName(p.name) })).sort((a, b) => a.pk.localeCompare(b.pk));
  return { app: APP, v: VERSION, type: "start", match, players: ps };
}
export const hashOf = (content) => sha256Hex(canonical(content));

/** Risultato: winner = chiave pubblica del vincitore, null = pareggio. */
export function resultContent(start, startHash, winner) {
  return { app: APP, v: VERSION, type: "result", match: start.match, start: startHash, winner };
}

/** "Tocca a me": la scelta numero seq del duello è di chi firma. */
const turnContent = (startHash, seq) => ({ app: APP, v: VERSION, type: "turn", start: startHash, seq });

function validStart(s) {
  return s && s.app === APP && s.v === VERSION && s.type === "start" && HEX64.test(s.match) && Array.isArray(s.players) && s.players.length === 2 &&
    s.players.every((p) => p && HEX64.test(p.pk) && typeof p.name === "string" && p.name.length <= 40) && s.players[0].pk < s.players[1].pk;
}

// ---------------------------------------------------------------- eventi Nostr (NIP-01)

async function signEvent(content, tags, after = 0) {
  const { pk, sk } = identity();
  const ev = { pubkey: pk, created_at: Math.max(Math.floor(Date.now() / 1000), after), kind: KIND, tags, content };
  const id = await sha256Hex(JSON.stringify([0, ev.pubkey, ev.created_at, ev.kind, ev.tags, ev.content]));
  return { ...ev, id, sig: toHex(await schnorr.signAsync(fromHex(id), fromHex(sk))) };
}

async function validEvent(ev) {
  if (!ev || ev.kind !== KIND || typeof ev.content !== "string" || !HEX64.test(ev.pubkey) || !Array.isArray(ev.tags)) return false;
  const id = await sha256Hex(JSON.stringify([0, ev.pubkey, ev.created_at, ev.kind, ev.tags, ev.content]));
  return id === ev.id && (await verifyHash(ev.sig, id, ev.pubkey));
}

/** Manda l'evento ai relay; restituisce quanti l'hanno accettato. */
function publishEvent(ev, relays = eloRelays()) {
  return Promise.all(relays.map((url) => new Promise((resolve) => {
    let ws;
    const done = (ok) => {
      clearTimeout(timer);
      try { ws?.close(); } catch { /* già chiuso */ }
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), 6000);
    try {
      ws = new WebSocket(url);
    } catch {
      return done(false);
    }
    ws.onopen = () => ws.send(JSON.stringify(["EVENT", ev]));
    ws.onmessage = (m) => {
      try {
        const [type, id, ok] = JSON.parse(m.data);
        if (type === "OK" && id === ev.id) done(ok === true);
      } catch { /* messaggio non valido */ }
    };
    ws.onerror = () => done(false);
  }))).then((r) => r.filter(Boolean).length);
}

/**
 * Tutti gli eventi della classifica dai relay, a pagine (ogni relay ne manda solo un certo numero per volta): al massimo
 * `ms` di attesa per pagina e `total` per relay. Le copie diverse con lo stesso id restano tutte: una può essere
 * danneggiata, e quale sia quella buona si sa solo controllando la firma.
 */
function fetchEvents(relays = eloRelays(), ms = 7000, total = 30000, filter = { "#t": [TAG] }) {
  const byId = new Map();
  const keep = (evs) => {
    for (const ev of evs) {
      const copies = byId.get(ev.id) ?? [];
      if (!copies.length) byId.set(ev.id, copies);
      const same = (x) => x.sig === ev.sig && x.pubkey === ev.pubkey && x.created_at === ev.created_at && x.kind === ev.kind && x.content === ev.content && JSON.stringify(x.tags) === JSON.stringify(ev.tags);
      if (!copies.some(same)) copies.push(ev);
    }
  };
  return Promise.all(relays.map((url) => new Promise((resolve) => {
    let ws;
    let answer = null; // chi aspetta la pagina in corso: { sub, events, done }
    const close = () => {
      clearTimeout(timer);
      answer?.done(null);
      try { ws?.close(); } catch { /* già chiuso */ }
      resolve();
    };
    const timer = setTimeout(close, total);
    try {
      ws = new WebSocket(url);
    } catch {
      return close();
    }
    const connecting = setTimeout(close, ms);
    const page = (until) => new Promise((ok) => {
      const sub = `elo-${Math.random().toString(36).slice(2, 8)}`;
      const wait = setTimeout(() => answer?.done(null), ms);
      answer = {
        sub,
        events: [],
        done(v) {
          clearTimeout(wait);
          if (!v) keep(this.events); // pagina interrotta: quelli arrivati valgono lo stesso
          answer = null;
          ok(v);
        },
      };
      try {
        ws.send(JSON.stringify(["REQ", sub, { kinds: [KIND], ...filter, limit: 5000, ...(until === undefined ? {} : { until }) }]));
      } catch {
        answer.done(null);
      }
    });
    ws.onopen = () => {
      clearTimeout(connecting);
      readPages(page, keep).then(close, close);
    };
    ws.onmessage = (m) => {
      try {
        const msg = JSON.parse(m.data);
        if (!answer || msg[1] !== answer.sub) return;
        if (msg[0] === "EVENT" && typeof msg[2]?.id === "string") answer.events.push(msg[2]);
        else if (msg[0] === "EOSE") {
          ws.send(JSON.stringify(["CLOSE", answer.sub]));
          answer.done(answer.events);
        } else if (msg[0] === "CLOSED") answer.done(null);
      } catch { /* messaggio non valido */ }
    };
    ws.onerror = ws.onclose = () => {
      clearTimeout(connecting);
      close();
    };
  }))).then(() => [...byId.values()].flat());
}

// ---------------------------------------------------------------- pubblicazione

const outbox = () => {
  try {
    const v = JSON.parse(localStorage.getItem(OUTBOX) || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};
const saveOutbox = (list) => {
  try {
    localStorage.setItem(OUTBOX, JSON.stringify(list.slice(-500)));
  } catch { /* storage pieno */ }
};

/**
 * Pubblica un record (risultato o abbandono); resta anche nel browser per ripubblicarlo se i relay non rispondono. Un
 * abbandono no: chi non raggiunge i relay è probabilmente quello che ha perso la connessione, non l'avversario.
 * after: data minima dell'evento (per sostituire quello di prima della stessa partita).
 */
async function publishRecord(record, after = 0) {
  const other = record.start.players.map((p) => p.pk).find((pk) => pk !== identity().pk);
  const ev = await signEvent(JSON.stringify(record), [["d", `${APP}:${record.start.match}`], ["t", TAG], ["p", other]], after);
  let sent = null;
  if (record.kind === "abandon" && !(sent = await publishEvent(ev))) return 0;
  const list = outbox().filter((e) => !(e.pubkey === ev.pubkey && e.tags.some((t) => t[0] === "d" && t[1] === `${APP}:${record.start.match}`)));
  saveOutbox([...list, ev]);
  return sent ?? publishEvent(ev);
}

/** Ripubblica gli eventi rimasti nel browser (es. i relay erano irraggiungibili quando si è giocato). */
export async function republishOutbox() {
  for (const ev of outbox()) await publishEvent(ev);
}

/**
 * Partita classificata in corso (una per duello). Si crea dopo l'accordo iniziale con l'identità
 * dell'avversario; si chiude con `finished(winnerPk)` (risultato firmato da entrambi) o `abandoned()`.
 * send(msg): manda un messaggio all'avversario (LinkMux), handle(msg) riceve i suoi "rank-*".
 */
export class RankedGame {
  constructor({ match, me, opp, send, onStatus = () => {} }) {
    this.start = startContent(match, [me, opp]);
    this.me = me.pk;
    this.opp = opp.pk;
    this.send = send;
    this.onStatus = onStatus;
    this.startSigs = {};
    this.resultSigs = {};
    this.done = false;
    this.claimed = false; // pubblicato un abbandono: una firma dell'avversario in ritardo lo sostituisce
    this.finishing = false;
  }

  /** L'hash è di un risultato di questa partita (in una serie le firme arrivano quando è già cominciata la prossima). */
  owns(hash) {
    return hash === this.winHash || hash === this.lossHash || hash === this.drawHash;
  }

  /** Firma lo start e lo manda; resolve quando ha anche quello (valido) dell'avversario. */
  async begin(nextStart) {
    this.startHash = await hashOf(this.start);
    this.startSigs[this.me] = await signHash(this.startHash);
    this.send({ t: "rank-start", sig: this.startSigs[this.me] });
    const m = await nextStart();
    if (!(await verifyHash(m.sig, this.startHash, this.opp))) throw new Error("Your opponent's ranked signature is not valid: this Duel is not ranked");
    this.startSigs[this.opp] = m.sig;
    // Firma della propria sconfitta, pronta per quando si esce (deve partire subito, anche chiudendo la scheda).
    this.loss = resultContent(this.start, this.startHash, this.opp);
    this.lossHash = await hashOf(this.loss);
    this.lossSig = await signHash(this.lossHash);
    // Hash della sconfitta dell'avversario: se arriva la sua firma, si è arreso o è uscito.
    this.winHash = await hashOf(resultContent(this.start, this.startHash, this.me));
    this.drawHash = await hashOf(resultContent(this.start, this.startHash, null));
  }

  /** Si esce dal duello: si manda la firma della propria sconfitta (sincrono, va bene anche alla chiusura). */
  resign() {
    if (this.done || this.resultHash || this.finishing || !this.lossSig) return;
    this.result = this.loss;
    this.resultHash = this.lossHash;
    this.resultSigs[this.me] = this.lossSig;
    this.send({ t: "rank-result", hash: this.lossHash, sig: this.lossSig });
  }

  /** Fine del duello con un vincitore (o pareggio): si firma il risultato e lo si manda all'avversario. */
  async finished(winner) {
    if (this.done || this.resultHash || this.finishing) return;
    this.finishing = true;
    this.result = resultContent(this.start, this.startHash, winner);
    this.resultHash = await hashOf(this.result);
    this.resultSigs[this.me] = await signHash(this.resultHash);
    this.send({ t: "rank-result", hash: this.resultHash, sig: this.resultSigs[this.me] });
    this.onStatus("Ranked: waiting for your opponent's signature…");
    if (this.pendingOpp) await this.receiveResult(this.pendingOpp);
    this.finishing = false;
  }

  /** Firma del risultato dall'avversario: se coincide con il nostro, si pubblica. */
  async receiveResult(m) {
    if (this.done && !this.claimed) return;
    // L'avversario firma la propria sconfitta prima che il duello finisca qui: è uscito, si vince.
    if (!this.resultHash && !this.finishing && m.hash === this.winHash) {
      this.pendingOpp = m;
      return this.finished(this.me);
    }
    if (!this.resultHash) return void (this.pendingOpp = m);
    this.checking = true;
    const good = m.hash === this.resultHash && (await verifyHash(m.sig, this.resultHash, this.opp));
    this.checking = false;
    if (!good) {
      this.onStatus("Ranked: your opponent's result differs from yours, the Duel does not count", "error");
      return;
    }
    if (this.done && !this.claimed) return; // la stessa firma arrivata due volte
    this.resultSigs[this.opp] = m.sig;
    this.done = true;
    this.claimed = false;
    const n = await publishRecord({ kind: "result", start: this.start, startSigs: this.startSigs, result: this.result, resultSigs: this.resultSigs }, this.claimedAt ? this.claimedAt + 1 : 0);
    this.onStatus(n ? `Ranked result saved (${n} relays)` : "Ranked result signed: it will be published when the relays are reachable", n ? "ok" : "error");
  }

  /** Tocca a me: lo si firma e lo si manda subito, prima di scegliere (è la prova se poi sparisco). */
  async myTurn(seq) {
    if (this.done || !this.startHash) return;
    this.send({ t: "rank-turn", seq, sig: await signHash(await hashOf(turnContent(this.startHash, seq))) });
  }

  /** L'avversario dice che tocca a lui: si tiene la sua ultima firma. */
  async receiveTurn(m) {
    if (this.done || m.seq <= (this.turn?.seq ?? -1)) return;
    if (!(await verifyHash(m.sig, await hashOf(turnContent(this.startHash, m.seq)), this.opp))) return;
    if (m.seq > (this.turn?.seq ?? -1)) this.turn = { seq: m.seq, sig: m.sig };
  }

  /** L'avversario ha già pubblicato il mio abbandono? */
  async reported() {
    const evs = await fetchEvents(eloRelays(), 5000, 10000, { authors: [this.opp], "#d": [`${APP}:${this.start.match}`] });
    for (const ev of evs) if (ev.pubkey === this.opp && (await recordOf(ev))?.kind === "abandon") return true;
    return false;
  }

  /**
   * L'avversario se n'è andato (o non firma): si pubblica la vittoria per abbandono. debt: solo se non è tornato dopo una
   * caduta del collegamento: { seq: scelta in attesa, mine: tocca a me, offline: ero io senza rete }.
   */
  async abandoned(debt = null) {
    if (this.done || !this.startSigs[this.opp]) return;
    if (this.finishing || this.checking) return void setTimeout(() => this.abandoned(debt), 500); // una firma è in arrivo
    if (debt?.mine) return this.onStatus("Ranked: it was your move when the Duel stopped, so you cannot report your opponent", "error");
    // Dopo un duello perso (o pari) non si dichiara l'abbandono dell'avversario: conta solo per chi ha vinto
    // o per chi resta quando l'altro esce durante il duello.
    if (this.result && this.result.winner !== this.me) return;
    this.done = this.claimed = true;
    // Ero io senza rete e l'avversario, che mi ha aspettato, l'ha già dichiarato: ha ragione lui.
    if (debt?.offline && (await this.reported().catch(() => false))) return this.onStatus("Ranked: you did not come back in time, the Duel is recorded as your loss", "error");
    const turn = debt && this.turn?.seq === debt.seq ? this.turn : null;
    const proof = debt ? { answered: debt.seq - 1, ...(turn ? { turn } : {}) } : {};
    this.claimedAt = Math.floor(Date.now() / 1000) + 1;
    const n = await publishRecord({ kind: "abandon", start: this.start, startSigs: this.startSigs, winner: this.me, ...proof }, this.claimedAt);
    if (!this.claimed) return; // intanto è arrivata la firma dell'avversario
    this.onStatus(n && turn ? "Ranked: your opponent did not come back on their turn. The Duel is recorded as your win" : n ? "Ranked: your opponent left without signing. It is recorded as their loss; you gain no rating points" : "Ranked: the relays are not reachable, so your opponent leaving is not recorded", n ? "ok" : "error");
  }
}

// ---------------------------------------------------------------- classifica

// Firme già controllate: i due giocatori pubblicano la stessa partita, con le stesse quattro firme.
const goodSigs = new Set();
async function signedBy(sig, hash, pk) {
  const k = `${sig}:${hash}:${pk}`;
  if (goodSigs.has(k)) return true;
  const ok = await verifyHash(sig, hash, pk);
  if (ok) goodSigs.add(k);
  return ok;
}

/** Record valido dall'evento (firme dell'evento, dello start e del risultato), o null. */
async function recordOf(ev) {
  if (!(await validEvent(ev))) return null;
  let r;
  try {
    r = JSON.parse(ev.content);
  } catch {
    return null;
  }
  if (!r || !validStart(r.start) || !r.startSigs) return null;
  const pks = r.start.players.map((p) => p.pk);
  if (!pks.includes(ev.pubkey)) return null;
  const startHash = await hashOf(r.start);
  for (const pk of pks) if (!(await signedBy(r.startSigs[pk], startHash, pk))) return null;
  if (r.kind === "result") {
    const want = resultContent(r.start, startHash, r.result?.winner ?? null);
    if (!(want.winner === null || pks.includes(want.winner)) || canonical(want) !== canonical(r.result)) return null;
    const h = await hashOf(want);
    for (const pk of pks) if (!(await signedBy(r.resultSigs?.[pk], h, pk))) return null;
    return { id: ev.id, by: ev.pubkey, match: r.start.match, start: r.start, kind: "result", winner: want.winner, at: ev.created_at };
  }
  if (r.kind === "abandon" && r.winner === ev.pubkey) {
    const loser = pks.find((pk) => pk !== r.winner);
    const seq = r.turn?.seq;
    const owed = Number.isInteger(seq) && seq >= 0 && (await signedBy(r.turn.sig, await hashOf(turnContent(startHash, seq)), loser)) ? seq : null;
    return { id: ev.id, by: ev.pubkey, match: r.start.match, start: r.start, kind: "abandon", winner: r.winner, owed, answered: Number.isInteger(r.answered) ? r.answered : -1, at: ev.created_at };
  }
  return null;
}

/**
 * Partite valide, in ordine di tempo, secondo le regole sopra. Una partita è il suo id più i due giocatori: un'altra
 * coppia che riusa lo stesso id non tocca quella vera.
 */
const checked = new Map(); // id dell'evento → record: le firme si controllano una volta sola (sono la parte lenta)
async function matches(events) {
  const byMatch = new Map();
  const known = new Set(); // id degli eventi già accettati (la prima copia valida)
  const limit = Math.floor(Date.now() / 1000) + 3600;
  for (const ev of events) {
    if (known.has(ev?.id)) continue;
    const r = checked.get(ev?.id) ?? (await recordOf(ev));
    if (!r) continue;
    checked.set(ev.id, r);
    known.add(ev.id);
    if (r.at > limit) continue; // con una data futura non vale (ancora)
    const key = [r.match, ...r.start.players.map((p) => p.pk)].join(":");
    if (!byMatch.has(key)) byMatch.set(key, []);
    byMatch.get(key).push(r);
  }
  const out = [];
  for (const rs of byMatch.values()) {
    rs.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id)); // stessa scelta per tutti, in qualunque ordine arrivino
    const results = rs.filter((r) => r.kind === "result");
    const winners = new Set(rs.map((r) => r.winner));
    let m = results[0] ?? rs[0];
    let proven = !results.length && m.owed != null;
    if (!results.length && winners.size > 1) {
      // Tutti e due dichiarano l'altro: perde chi doveva giocare (firma sua) e non dice di averlo fatto.
      const claims = [...winners].map((w) => rs.find((r) => r.winner === w));
      const good = claims.filter((c, i) => c.owed != null && claims[1 - i].answered < c.owed);
      if (good.length === 1) {
        m = good[0];
        proven = true;
        winners.clear();
      }
    }
    // La data (serve solo per l'ordine) la scrive chi pubblica: conta quella di chi ha vinto, così chi perde non può
    // spostare la sconfitta dove vale meno.
    const at = Math.max(SINCE, (rs.find((r) => r.by === m.winner && r.kind === m.kind && r.winner === m.winner) ?? m).at);
    // entrambi dichiarano l'abbandono dell'altro: perdono tutti e due
    out.push({ ...m, at, proven, ...(!results.length && winners.size > 1 ? { bothLose: true } : {}) });
  }
  return out.sort((a, b) => a.at - b.at || a.match.localeCompare(b.match) || a.id.localeCompare(b.id));
}

/**
 * Classifica dai relay (più gli eventi propri non ancora pubblicati).
 * Restituisce { players: [{ pk, name, rating, games, wins, losses, draws, abandons }], games: [...] }; in ogni partita
 * delta e deltaB sono i punti di a e di b.
 */
export async function leaderboard() {
  const evs = await fetchEvents();
  evs.push(...outbox()); // le copie uguali le toglie matches()
  const list = await matches(evs);
  const players = new Map();
  const player = (p) => {
    if (!players.has(p.pk)) players.set(p.pk, { pk: p.pk, name: p.name, rating: START_RATING, peak: START_RATING, games: 0, wins: 0, losses: 0, draws: 0, abandons: 0 });
    const x = players.get(p.pk);
    x.name = p.name; // l'ultimo nome usato
    return x;
  };
  const recent = new Map(); // giocatore → avversari delle ultime partite
  /** Quanto vale la prossima partita tra i due (1 = piena); la segna tra le loro ultime. */
  const pairWeight = (a, b) => {
    const ra = recent.get(a) ?? [];
    const rb = recent.get(b) ?? [];
    const n = Math.max(ra.filter((x) => x === b).length, rb.filter((x) => x === a).length);
    recent.set(a, [...ra, b].slice(-PAIR_WINDOW));
    recent.set(b, [...rb, a].slice(-PAIR_WINDOW));
    return n < FULL_PER_PAIR ? 1 : 0.5 ** (n - FULL_PER_PAIR + 1);
  };
  const games = [];
  for (const m of list) {
    const [a, b] = m.start.players.map(player);
    const k = K * pairWeight(a.pk, b.pk);
    if (m.bothLose) {
      // Abbandono contestato: per entrambi conta come una sconfitta contro l'altro.
      const ea = 1 / (1 + 10 ** ((b.rating - a.rating) / 400));
      const da = -k * ea;
      const db = -k * (1 - ea);
      a.rating += da;
      b.rating += db;
      // il rating più alto raggiunto (i titoli da Candidate Master in su restano: src/data/titles.js)
      a.peak = Math.max(a.peak, a.rating);
      b.peak = Math.max(b.peak, b.rating);
      for (const x of [a, b]) {
        x.games++;
        x.losses++;
        x.abandons++;
      }
      games.push({ match: m.match, at: m.at, a: a.pk, b: b.pk, winner: null, kind: "abandon-both", delta: Math.round(da), deltaB: Math.round(db) });
      continue;
    }
    const sa = m.winner === null ? 0.5 : m.winner === a.pk ? 1 : 0;
    const ea = 1 / (1 + 10 ** ((b.rating - a.rating) / 400));
    const points = k * (sa - ea);
    // Abbandono senza la firma di turno di chi è sparito: gli toglie punti, ma non ne dà a chi lo dichiara.
    const alone = m.kind === "abandon" && !m.proven;
    const delta = alone && sa === 1 ? 0 : points;
    const deltaB = alone && sa === 0 ? 0 : -points;
    a.rating += delta;
    b.rating += deltaB;
    a.peak = Math.max(a.peak, a.rating);
    b.peak = Math.max(b.peak, b.rating);
    for (const [x, s] of [[a, sa], [b, 1 - sa]]) {
      x.games++;
      if (s === 1) x.wins++;
      else if (s === 0) x.losses++;
      else x.draws++;
    }
    if (m.kind === "abandon") (m.winner === a.pk ? b : a).abandons++;
    games.push({ match: m.match, at: m.at, a: a.pk, b: b.pk, winner: m.winner, kind: m.kind, delta: Math.round(delta), deltaB: Math.round(deltaB) });
  }
  const ranked = [...players.values()].filter((p) => p.games > 0).map((p) => ({ ...p, rating: Math.round(p.rating), peak: Math.round(p.peak) })).sort((x, y) => y.rating - x.rating || y.games - x.games);
  return { players: ranked, games: games.reverse() };
}

// Classifica in memoria per due minuti: la usano schede dei giocatori, titoli e nomi in partita.
let cached = null;
let cachedAt = 0;
export function cachedLeaderboard() {
  if (!cached || Date.now() - cachedAt > 120000) {
    cachedAt = Date.now();
    cached = leaderboard().catch((e) => ((cached = null), Promise.reject(e)));
  }
  return cached;
}
