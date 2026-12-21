// Torneo TCG/OCG (Online Duel → Tournaments): regole senza rete né interfaccia. Ogni client calcola da sé abbinamenti,
// classifica e tabellone dagli stessi dati (giocatori, seme, risultati pubblicati sui relay, vedi net/tcg-tour.js),
// quindi tutti vedono lo stesso torneo e nessuno può scegliere gli abbinamenti.
//
// Strutture:
//   swiss   turni svizzeri (numero dalla tabella ufficiale o scelto dall'host), poi un tabellone finale (top 4 / top 8)
//           o nessuno. Vittoria 3 punti, pareggio 1, bye = vittoria 2-0. Spareggi: punti, OMW% (media delle percentuali
//           di vittoria degli avversari, almeno 33%), OOMW% (la stessa cosa per gli avversari degli avversari).
//   single  eliminazione diretta; tabellone a potenza di 2, i bye ai primi del sorteggio.
//   double  eliminazione doppia: tabellone dei vincenti, dei perdenti e finale (con la rivincita se vince chi arriva
//           dai perdenti).
//
// Partite: { id, a, b, round, stage } con a e b = chiave del giocatore o null (bye). I risultati arrivano come
// { wins: [di a, di b] } (pareggio = vittorie uguali, solo nei turni svizzeri).

/** Generatore pseudo-casuale con seme (mulberry32, come draft/packs.js): stessi abbinamenti su ogni client. */
function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const WIN = 3;
export const DRAW = 1;
export const MIN_PLAYERS = 4;
export const MAX_PLAYERS = 64;
const FLOOR = 1 / 3;

/** Turni svizzeri dalla tabella ufficiale: 4-8 giocatori 3 turni, 9-16 4, 17-32 5, 33-64 6. */
export const swissRounds = (n) => Math.max(3, Math.ceil(Math.log2(Math.max(2, n))));

/** Numero da una stringa (seme): FNV-1a a 32 bit. */
export function hashSeed(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0;
  return h;
}

function shuffled(list, rnd) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Esito di una partita per il giocatore p: "win" | "loss" | "draw" | null (non finita). */
export function outcome(m, res, p) {
  if (!m.a || !m.b) return m.a === p || m.b === p ? "win" : null; // bye
  if (!res) return null;
  const [wa, wb] = res.wins;
  if (wa === wb) return "draw";
  return (wa > wb) === (m.a === p) ? "win" : "loss";
}

/** Vincitore e perdente di una partita finita (null se pareggio o non finita). */
export function winnerOf(m, res) {
  if (!m.a && !m.b) return { winner: null, loser: null, done: true };
  if (!m.a || !m.b) return { winner: m.a ?? m.b, loser: null, done: true };
  if (!res) return { winner: null, loser: null, done: false };
  const [wa, wb] = res.wins;
  if (wa === wb) return { winner: null, loser: null, done: true, draw: true };
  return wa > wb ? { winner: m.a, loser: m.b, done: true } : { winner: m.b, loser: m.a, done: true };
}

// ---------------------------------------------------------------- classifica dei turni svizzeri

/**
 * Classifica dopo le partite svizzere date: [{ pk, points, wins, losses, draws, played, mwp, omw, gwp, oomw }] dal
 * primo all'ultimo. players: [pk]; matches: partite svizzere; results: Map id → risultato; tie: ordine a caso per i
 * pari merito (seme del torneo). rules: 1 = tornei partiti con le versioni vecchie (spareggi confrontati con gli
 * arrotondamenti): restano come sono, così tutti continuano a vedere gli stessi abbinamenti.
 */
export function standings(players, matches, results, tie = [], rules = 2) {
  const rows = new Map(players.map((pk) => [pk, { pk, points: 0, wins: 0, losses: 0, draws: 0, played: 0, games: [0, 0], opps: [] }]));
  for (const m of matches) {
    const res = results.get(m.id);
    for (const p of [m.a, m.b]) {
      const r = rows.get(p);
      if (!r) continue;
      const o = outcome(m, res, p);
      if (!o) continue;
      r.played++;
      if (o === "win") (r.wins++, (r.points += WIN));
      else if (o === "draw") (r.draws++, (r.points += DRAW));
      else r.losses++;
      // I bye non contano negli spareggi: niente avversario, niente game.
      if (m.a && m.b) {
        r.opps.push(p === m.a ? m.b : m.a);
        const [wa, wb] = res.wins;
        r.games[0] += p === m.a ? wa : wb;
        r.games[1] += p === m.a ? wb : wa;
      }
    }
  }
  const mwp = (r) => Math.max(FLOOR, r.played ? r.points / (WIN * r.played) : 0);
  for (const r of rows.values()) {
    r.mwp = mwp(r);
    const g = r.games[0] + r.games[1];
    r.gwp = Math.max(FLOOR, g ? r.games[0] / g : 0);
  }
  for (const r of rows.values()) r.omw = r.opps.length ? r.opps.reduce((s, o) => s + (rows.get(o)?.mwp ?? FLOOR), 0) / r.opps.length : 0;
  for (const r of rows.values()) r.oomw = r.opps.length ? r.opps.reduce((s, o) => s + (rows.get(o)?.omw ?? 0), 0) / r.opps.length : 0;
  const order = new Map(tie.map((pk, i) => [pk, i]));
  const exact = rules >= 2 ? exactTiebreaks(rows) : null;
  const omw = (x, y) => (exact ? cmpBig(exact.get(y.pk).omw, exact.get(x.pk).omw) : y.omw - x.omw);
  const oomw = (x, y) => (exact ? cmpBig(exact.get(y.pk).oomw, exact.get(x.pk).oomw) : y.oomw - x.oomw);
  return [...rows.values()].sort((x, y) => y.points - x.points || omw(x, y) || oomw(x, y) || (order.get(x.pk) ?? 0) - (order.get(y.pk) ?? 0));
}

const cmpBig = (a, b) => (a > b ? 1 : a < b ? -1 : 0);
// Multiplo di tutti i numeri fino a 15 (il massimo dei turni): le medie degli spareggi diventano interi esatti.
const LCM = 360360n;

/** Spareggi esatti (interi, senza virgola mobile): due percentuali uguali restano uguali. Map pk → { omw, oomw }. */
function exactTiebreaks(rows) {
  const unit = BigInt(WIN) * LCM; // 100% di vittorie
  const third = unit / 3n;
  const mean = (list) => (list.length ? (list.reduce((s, v) => s + v, 0n) * LCM) / BigInt(list.length) : 0n);
  const mwp = new Map();
  for (const r of rows.values()) {
    const v = r.played ? (BigInt(r.points) * LCM) / BigInt(r.played) : 0n;
    mwp.set(r.pk, v > third ? v : third);
  }
  const omw = new Map([...rows.values()].map((r) => [r.pk, mean(r.opps.map((o) => mwp.get(o) ?? third))]));
  return new Map([...rows.values()].map((r) => [r.pk, { omw: omw.get(r.pk), oomw: mean(r.opps.map((o) => omw.get(o) ?? 0n)) }]));
}

// ---------------------------------------------------------------- abbinamenti svizzeri

/**
 * Abbinamenti del turno `round` (da 1): i giocatori ancora in gioco ordinati per punti, abbinati dall'alto evitando
 * le rivincite (con ritorno indietro se serve); se sono dispari il bye va al più basso in classifica che non l'ha
 * ancora avuto. Il primo turno è a caso. Negli spareggi contano anche gli avversari ritirati (rules 1: no, vedi
 * standings).
 */
export function swissPairings(active, previous, results, round, seed, rules = 2) {
  const rnd = seededRandom(hashSeed(`${seed}|swiss|${round}`));
  const met = new Set();
  const hadBye = new Set();
  for (const m of previous) {
    if (m.a && m.b) met.add(`${m.a}|${m.b}`).add(`${m.b}|${m.a}`);
    else hadBye.add(m.a ?? m.b);
  }
  const tie = shuffled(active, rnd);
  const playing = new Set(active);
  const everyone = rules >= 2 ? [...new Set([...active, ...previous.flatMap((m) => [m.a, m.b]).filter(Boolean)])] : active;
  const order = round === 1 ? tie : standings(everyone, previous, results, tie, rules).map((r) => r.pk).filter((p) => playing.has(p));
  let pool = [...order];
  let bye = null;
  if (pool.length % 2) {
    bye = [...pool].reverse().find((p) => !hadBye.has(p)) ?? pool.at(-1);
    pool = pool.filter((p) => p !== bye);
  }
  const pairs = pairUp(pool, met) ?? pairUp(pool, new Set()); // se non si riesce senza rivincite, si accettano
  const matches = pairs.map(([a, b], i) => ({ id: `s${round}:${i + 1}`, a, b, round, stage: "swiss", table: i + 1 }));
  if (bye) matches.push({ id: `s${round}:bye`, a: bye, b: null, round, stage: "swiss", table: matches.length + 1 });
  return matches;
}

/** Abbinamento dall'alto con ritorno indietro: [[a, b]] o null se le rivincite non si possono evitare. */
function pairUp(list, met) {
  if (!list.length) return [];
  const [first, ...rest] = list;
  for (let i = 0; i < rest.length; i++) {
    if (met.has(`${first}|${rest[i]}`)) continue;
    const sub = pairUp([...rest.slice(0, i), ...rest.slice(i + 1)], met);
    if (sub) return [[first, rest[i]], ...sub];
  }
  return null;
}

// ---------------------------------------------------------------- tabelloni a eliminazione

/** Ordine dei semi in un tabellone da `size` (1 contro size, poi i migliori lontani fino alla finale). */
export function seedOrder(size) {
  let order = [1];
  while (order.length < size) {
    const n = order.length * 2;
    order = order.flatMap((s) => [s, n + 1 - s]);
  }
  return order;
}

/**
 * Tabellone: lista di nodi { id, stage, round, label, src: [sorgente A, sorgente B] } con sorgente = { seed } o
 * { winner: id } o { loser: id }. seeds: [pk] dal primo seme. Restituisce { nodes, size }.
 */
export function buildBracket(seeds, kind = "single", prefix = "b") {
  const size = 2 ** Math.ceil(Math.log2(Math.max(2, seeds.length)));
  const k = Math.log2(size);
  const order = seedOrder(size);
  const nodes = [];
  const wb = [];
  const roundName = (r, rounds, double) => {
    const left = rounds - r;
    if (left === 0) return double ? "Winners final" : "Final";
    if (left === 1) return double ? "Winners semifinal" : "Semifinal";
    if (left === 2) return double ? "Winners quarterfinal" : "Quarterfinal";
    return `${double ? "Winners round" : "Round"} ${r}`;
  };
  for (let r = 1; r <= k; r++) {
    const list = [];
    const count = size / 2 ** r;
    for (let i = 0; i < count; i++) {
      const src = r === 1 ? [{ seed: order[2 * i] }, { seed: order[2 * i + 1] }] : [{ winner: wb[r - 2][2 * i].id }, { winner: wb[r - 2][2 * i + 1].id }];
      const node = { id: `${prefix}W${r}-${i + 1}`, stage: "winners", round: r, label: roundName(r, k, kind === "double"), src };
      list.push(node);
      nodes.push(node);
    }
    wb.push(list);
  }
  if (kind !== "double") return { nodes, size, final: wb[k - 1][0].id };
  // Tabellone dei perdenti: round dispari tra i perdenti, round pari contro chi scende dal tabellone dei vincenti.
  let prev = null;
  let lr = 0;
  const lb = [];
  const add = (list) => {
    lr++;
    const out = list.map((src, i) => ({ id: `${prefix}L${lr}-${i + 1}`, stage: "losers", round: lr, label: `Losers round ${lr}`, src }));
    nodes.push(...out);
    lb.push(out);
    return out;
  };
  // LB1: i perdenti del primo round dei vincenti, a coppie.
  const l1 = [];
  for (let i = 0; i < wb[0].length; i += 2) l1.push([{ loser: wb[0][i].id }, { loser: wb[0][i + 1]?.id }]);
  prev = size >= 4 ? add(l1) : null;
  for (let r = 2; r <= k; r++) {
    // Chi scende dal round r dei vincenti contro chi viene dai perdenti (ordine invertito, contro le rivincite).
    const down = wb[r - 1].map((m) => ({ loser: m.id }));
    if (r % 2 === 0) down.reverse();
    prev = prev ? add(prev.map((m, i) => [{ winner: m.id }, down[i]])) : add([[down[0], { loser: wb[0][0].id }]]);
    if (r < k) {
      const pairs = [];
      for (let i = 0; i < prev.length; i += 2) pairs.push([{ winner: prev[i].id }, { winner: prev[i + 1].id }]);
      prev = add(pairs);
    }
  }
  if (!prev) return { nodes, size, final: wb[k - 1][0].id }; // tabellone da 2: niente perdenti
  const lbFinal = prev[0];
  lbFinal.label = "Losers final";
  const gf = { id: `${prefix}GF`, stage: "final", round: 1, label: "Grand final", src: [{ winner: wb[k - 1][0].id }, { winner: lbFinal.id }] };
  // Rivincita della finale: solo se vince chi arriva dai perdenti (vedi resolveBracket).
  const reset = { id: `${prefix}GF2`, stage: "final", round: 2, label: "Grand final · reset", src: [{ winner: gf.id }, { loser: gf.id }], reset: true };
  nodes.push(gf, reset);
  return { nodes, size, final: reset.id, gf: gf.id };
}

/**
 * Partite del tabellone con i giocatori al loro posto: [{ ...nodo, a, b, done, winner, loser, ready }]. ready = si
 * può giocare (due giocatori, nessun risultato). dropped: giocatori ritirati (perdono le partite ancora da giocare).
 */
export function resolveBracket(bracket, seeds, results, dropped = new Set()) {
  const by = new Map();
  const value = (s) => {
    if (s.seed) return { p: seeds[s.seed - 1] ?? null, known: true };
    const m = by.get(s.winner ?? s.loser);
    if (!m || !m.done) return { p: null, known: false };
    return { p: s.winner ? m.winner : m.loser, known: true };
  };
  const out = [];
  for (const n of bracket.nodes) {
    const [A, B] = n.src.map((s) => (s ? value(s) : { p: null, known: true }));
    const m = { ...n, a: A.p, b: B.p, known: A.known && B.known, aKnown: A.known, bKnown: B.known };
    if (n.reset) {
      // Rivincita: si gioca solo se la finale l'ha vinta chi veniva dal tabellone dei perdenti.
      const gf = by.get(n.src[0].winner);
      const lbWon = gf?.done && gf.winner && gf.winner === gf.b;
      if (!gf?.done) Object.assign(m, { done: false, ready: false, skip: false });
      else if (!lbWon) Object.assign(m, { a: gf.winner, b: null, done: true, winner: gf.winner, loser: null, skip: true });
      else {
        m.a = gf.b;
        m.b = gf.a;
        settle(m, results, dropped);
      }
    } else if (!m.known) Object.assign(m, { done: false, ready: false });
    else settle(m, results, dropped);
    by.set(n.id, m);
    out.push(m);
  }
  return out;
}

function settle(m, results, dropped) {
  const res = results.get(m.id);
  // Ritirato prima di giocare: perde la partita (chi c'è passa); se mancano tutti e due, la partita è vuota.
  const aOut = !!m.a && dropped.has(m.a);
  const bOut = !!m.b && dropped.has(m.b);
  if (!res && (aOut || bOut)) {
    const a = aOut ? null : m.a;
    const b = bOut ? null : m.b;
    const winner = a ?? b;
    const loser = winner ? (winner === m.a ? m.b : m.a) : null;
    Object.assign(m, { done: true, winner, loser, forfeit: true, ready: false });
    return;
  }
  const w = winnerOf(m, res);
  // Pareggio nel tabellone: non vale (si rigioca).
  if (w.draw) Object.assign(m, { done: false, winner: null, loser: null, ready: true });
  else Object.assign(m, { done: w.done, winner: w.winner, loser: w.loser, ready: !w.done && !!m.a && !!m.b });
}

// ---------------------------------------------------------------- stato del torneo

/**
 * Stato completo del torneo: { phase, round, matches, current, standings, bracket, done, winner }.
 * t: { structure, rounds, topCut, players: [pk], seed, rules? }; results: Map id → risultato; drops: Map pk → turno
 * del ritiro (rounds + 1 = dopo l'inizio del tabellone finale: il giocatore ci resta e perde le partite da giocare).
 */
export function tournamentState(t, results, drops = new Map()) {
  const players = t.players;
  const tie = shuffled(players, seededRandom(hashSeed(`${t.seed}|tie`)));
  if (t.structure !== "swiss") {
    const seeds = shuffled(players, seededRandom(hashSeed(`${t.seed}|seeds`)));
    const bracket = buildBracket(seeds, t.structure);
    const ms = resolveBracket(bracket, seeds, results, new Set(drops.keys()));
    return bracketState(ms, bracket, { phase: "bracket", standings: null, seeds });
  }
  const total = t.rounds || swissRounds(players.length);
  const swiss = [];
  let round = 0;
  for (let r = 1; r <= total; r++) {
    const prev = [...swiss];
    if (prev.some((m) => !isDone(m, results))) break;
    const active = players.filter((p) => !drops.has(p) || drops.get(p) >= r);
    if (active.length < 2) break;
    swiss.push(...swissPairings(active, prev, results, r, t.seed, t.rules));
    round = r;
  }
  const table = standings(players, swiss, results, tie, t.rules);
  const swissDone = round === total && swiss.every((m) => isDone(m, results));
  const base = { phase: "swiss", round, rounds: total, matches: swiss, current: swiss.filter((m) => m.round === round), standings: table, done: false };
  if (!swissDone || !t.topCut) return swissDone ? { ...base, done: true, winner: table[0]?.pk ?? null } : base;
  // Tabellone finale: i primi della classifica, senza chi si è ritirato prima che cominciasse. Chi si ritira dopo
  // tiene la sua testa di serie (il tabellone non si rifà).
  const seeds = table.map((r) => r.pk).filter((p) => !drops.has(p) || drops.get(p) > total).slice(0, t.topCut);
  const bracket = buildBracket(seeds, "single", "t");
  const ms = resolveBracket(bracket, seeds, results, new Set(drops.keys()));
  return bracketState(ms, bracket, { ...base, phase: "topcut", seeds, swissMatches: swiss });
}

const isDone = (m, results) => {
  if (!m.a || !m.b) return true;
  return !!results.get(m.id);
};

function bracketState(ms, bracket, base) {
  const final = ms.find((m) => m.id === bracket.final);
  const done = !!final?.done;
  return { ...base, bracket: ms, current: ms.filter((m) => m.ready), done, winner: done ? final.winner : null };
}

/**
 * Ordine finale per i premi: [pk] dal primo all'ultimo. Svizzera senza top cut: la classifica. Con un tabellone:
 * il vincitore, poi chi è uscito più tardi (conta l'ultima sconfitta, così vale anche per la doppia eliminazione:
 * la seconda sconfitta è quella che elimina); a pari turno la classifica svizzera (top cut) o la posizione di partenza.
 * Chi non è entrato nel tabellone viene dopo, in ordine di classifica.
 */
export function placements(state) {
  const table = state.standings ? state.standings.map((r) => r.pk) : null;
  if (!state.bracket) return table ?? [];
  const base = table ?? state.seeds ?? [];
  const rank = new Map(base.map((pk, i) => [pk, i]));
  // Posizione di un turno del tabellone (stesso turno = stessa posizione): l'ordine dei nodi è quello di gioco.
  const turnPos = new Map();
  state.bracket.forEach((m, i) => {
    const k = `${m.stage}|${m.round}`;
    if (!turnPos.has(k)) turnPos.set(k, i);
  });
  const lastLoss = new Map();
  for (const m of state.bracket) if (m.done && m.loser) lastLoss.set(m.loser, Math.max(lastLoss.get(m.loser) ?? -1, turnPos.get(`${m.stage}|${m.round}`)));
  const seeds = state.seeds ?? [];
  const inBracket = seeds.filter((pk) => pk && pk !== state.winner).sort((a, b) => (lastLoss.get(b) ?? -1) - (lastLoss.get(a) ?? -1) || (rank.get(a) ?? 1e9) - (rank.get(b) ?? 1e9));
  const head = state.winner ? [state.winner, ...inBracket] : inBracket;
  const seen = new Set(head);
  return [...head, ...base.filter((pk) => !seen.has(pk))];
}
