// Pacchetti del draft: 15 oggetti pescati a caso (uniforme) dal pool del round, rispettando le regole del formato.
// La rarità non conta nella composizione. Regole:
//   apart   (a, b)   i due oggetti mai nello stesso pacchetto
//   atLeast (tag, n) almeno n oggetti con il tag in ogni pacchetto
//   atMost  (tag, n) al massimo n oggetti con il tag in ogni pacchetto
// Sicurezze (dalla guida): con meno di 15 oggetti nel pool si ammettono i doppioni; se una regola non si riesce a
// rispettare in un pacchetto (pool cambiato dopo il controllo) la si toglie per quel pacchetto e lo si annota.
//
// Modalità nuove (Cube, Sealed, Rochester, ...): i pacchetti si distribuiscono tutti insieme dal pool delle carte
// singole senza rimettere niente (dealPacks): ogni voce del pool esce una volta sola.
import { PACK_SIZE, roundItems, RULE_KINDS, modeOf, modeSettings } from "./format.js";

/** Generatore pseudo-casuale con seme (mulberry32): stessi pacchetti da uno stesso seme. */
export function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pickOne = (list, rnd) => list[Math.floor(rnd() * list.length)];

/** Un tentativo di pacchetto con tutte le regole date; null se in questo tentativo non si riesce. */
function attempt(pool, rules, rnd, size = PACK_SIZE, dupes = pool.length < size) {
  const pack = [];
  const count = (tag) => pack.filter((x) => x.tags.includes(tag)).length;
  const fits = (x) => {
    if (!dupes && pack.includes(x)) return false;
    for (const r of rules) {
      if (r.kind === "apart" && ((x.id === r.a && pack.some((y) => y.id === r.b)) || (x.id === r.b && pack.some((y) => y.id === r.a)))) return false;
      if (r.kind === "atMost" && x.tags.includes(r.tag) && count(r.tag) + 1 > r.n) return false;
    }
    return true;
  };
  // Prima i minimi (in ordine casuale), poi il resto del pacchetto.
  const mins = rules.filter((r) => r.kind === "atLeast").sort(() => rnd() - 0.5);
  for (const r of mins) {
    while (count(r.tag) < r.n && pack.length < size) {
      const ok = pool.filter((x) => x.tags.includes(r.tag) && fits(x));
      if (!ok.length) return null;
      pack.push(pickOne(ok, rnd));
    }
    if (count(r.tag) < r.n) return null;
  }
  while (pack.length < size) {
    const ok = pool.filter(fits);
    if (!ok.length) return null;
    pack.push(pickOne(ok, rnd));
  }
  // Mescolato: l'ordine non deve tradire quali oggetti sono arrivati per una regola.
  return pack.sort(() => rnd() - 0.5);
}

function tryRules(pool, rules, rnd, tries, size = PACK_SIZE, dupes = undefined) {
  for (let i = 0; i < tries; i++) {
    const p = attempt(pool, rules, rnd, size, dupes ?? pool.length < size);
    if (p) return p;
  }
  return null;
}

/**
 * Pacchetto del round (1 = bundle, 2 = singole). Restituisce { items, dropped } dove dropped sono le regole tolte per
 * riuscire a fare questo pacchetto (vuoto di solito), oppure null se il pool del round è vuoto.
 */
export function makePack(format, round, rnd = Math.random) {
  const pool = roundItems(format, round);
  if (!pool.length) return null;
  const rules = format.rules.filter((r) => r.round === round);
  let active = [...rules];
  const dropped = [];
  for (;;) {
    const items = tryRules(pool, active, rnd, 80);
    if (items) {
      if (dropped.length) console.warn(`Draft: rules dropped for one pack of round ${round}:`, dropped.map((r) => ruleText(r)));
      return { items, dropped };
    }
    // Una regola alla volta, dalla più vincolante (i minimi) finché il pacchetto si fa.
    const next = active.find((r) => r.kind === "atLeast") ?? active.find((r) => r.kind === "atMost") ?? active[0];
    if (!next) return null; // senza regole riesce sempre: qui non si arriva
    active = active.filter((r) => r !== next);
    dropped.push(next);
  }
}

/**
 * Pacchetti delle modalità nuove: `count` pacchetti da `size` carte singole, senza rimettere nel pool quelle già
 * uscite. Le regole del round 2 valgono se la modalità le usa; come in makePack una regola che non si riesce a
 * rispettare si toglie (per i pacchetti che restano) e si annota. Restituisce { packs: [[oggetti]], dropped } oppure
 * null se il pool non ha abbastanza carte.
 */
export function dealPacks(format, count, size, rnd = Math.random) {
  let left = roundItems(format, 2);
  if (left.length < count * size) return null;
  const rules = modeOf(format.mode).rules ? format.rules.filter((r) => r.round === 2) : [];
  const dropped = [];
  const packs = [];
  for (let i = 0; i < count; i++) {
    let items = null;
    let active = rules;
    for (;;) {
      items = tryRules(left, active, rnd, 60, size, false);
      if (items) break;
      const next = active.find((r) => r.kind === "atLeast") ?? active.find((r) => r.kind === "atMost") ?? active[0];
      if (!next) return null;
      active = active.filter((r) => r !== next);
      dropped.push(next);
    }
    const used = new Set(items);
    left = left.filter((x) => !used.has(x));
    packs.push(items);
  }
  if (dropped.length) console.warn("Draft: rules dropped while dealing the packs:", dropped.map((r) => ruleText(r)));
  return { packs, dropped };
}

/** Carte del pool tutte insieme, mescolate (Winston, Grid, Rotisserie): le prime `n` (tutte se n manca). */
export function dealCards(format, rnd = Math.random, n = Infinity) {
  const all = roundItems(format, 2);
  for (let i = all.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [all[i], all[j]] = [all[j], all[i]];
  }
  return all.slice(0, n);
}

/** Carte del pool che servono per un draft con `seats` posti (0 = nessun minimo). */
export function poolNeed(f, seats) {
  const s = modeSettings(f);
  if (!s) return 0;
  return { cube: seats * s.rounds * s.packSize, sealed: seats * s.packs * s.packSize, rochester: seats * s.rounds * s.packSize, winston: s.cards, grid: s.grids * 9, rotisserie: seats }[f.mode] ?? 0;
}

export function ruleText(r, nameOf = (id) => id) {
  if (r.kind === "apart") return `${nameOf(r.a)} and ${nameOf(r.b)} never in the same pack`;
  return `${r.kind === "atLeast" ? "At least" : "At most"} ${r.n} "${r.tag}" per pack`;
}

/**
 * Problemi del formato che ne impediscono il salvataggio: bundle senza abbastanza carte del Main Deck e regole
 * che non si possono rispettare. Restituisce una lista di messaggi (vuota = tutto a posto).
 */
export function formatErrors(f, { bundleMinMain = 2 } = {}) {
  const errs = [];
  for (const b of f.bundles) {
    if (b.main.length < bundleMinMain) errs.push(`Bundle "${b.name}": it needs at least ${bundleMinMain} Main Deck cards (it has ${b.main.length}).`);
  }
  const mode = modeOf(f.mode);
  const size = modeSettings(f)?.packSize ?? PACK_SIZE;
  for (const round of f.mode === "bundle" ? [1, 2] : mode.rules ? [2] : []) {
    const rules = f.rules.filter((r) => r.round === round);
    if (!rules.length) continue;
    const pool = roundItems(f, round);
    const where = f.mode !== "bundle" ? "Pack rules" : round === 1 ? "Round 1 (bundles)" : "Round 2 (singles)";
    const ids = new Set(pool.map((x) => x.id));
    let broken = false;
    for (const r of rules) {
      if (!RULE_KINDS[r.kind]) continue;
      if (r.kind === "apart" && (!ids.has(r.a) || !ids.has(r.b) || r.a === r.b)) {
        errs.push(`${where}: a "never in the same pack" rule needs two different items of this round.`);
        broken = true;
      }
      if (r.kind !== "apart" && !r.tag) {
        errs.push(`${where}: a rule has no tag.`);
        broken = true;
      }
      if (r.kind === "atLeast" && r.tag && !pool.some((x) => x.tags.includes(r.tag))) {
        errs.push(`${where}: no item has the tag "${r.tag}", so "${ruleText(r)}" can never be met.`);
        broken = true;
      }
    }
    const mins = rules.filter((r) => r.kind === "atLeast").reduce((s, r) => s + r.n, 0);
    if (mins > size) {
      errs.push(`${where}: the "at least" rules ask for ${mins} items, more than a pack holds (${size}).`);
      broken = true;
    }
    // Controllo vero: si prova a fare dei pacchetti con tutte le regole.
    if (!broken && pool.length && !tryRules(pool, rules, seededRandom(12345), 300, size)) {
      errs.push(`${where}: the pack rules cannot all be met with this pool.`);
    }
  }
  return errs;
}

/**
 * Il formato si può usare per un draft? (Pool dei due round non vuoti; nelle modalità nuove abbastanza carte almeno
 * per il tavolo più piccolo.) Messaggi per l'host.
 */
export function readiness(f) {
  const out = [];
  if (f.mode === "bundle") {
    if (!f.bundles.length) out.push("Round 1 has no bundles.");
    if (!f.singles.length) out.push("Round 2 has no single cards.");
  } else {
    const need = poolNeed(f, modeOf(f.mode).players[0]);
    if (f.singles.length < Math.max(1, need)) out.push(`The pool has ${f.singles.length} cards: even the smallest table (${modeOf(f.mode).players[0]} players) needs ${need}.`);
  }
  return out;
}
