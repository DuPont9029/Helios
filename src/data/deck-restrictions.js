// Deck Restrictions Analyzer: le restrizioni che le carte di un mazzo mettono a chi le gioca (lette dal testo,
// src/data/card-text.js) e le carte del mazzo che ciascuna rende ingiocabili. Codice puro, si prova da Node.
import { TYPE } from "../core/constants.js";
import { restrictions, RESTRICTIONS_VERSION, matchReq, canNormalSummon, cannotSpecialFromDeck, hasActivatedMonsterEffect, actions, effects } from "./card-text.js";

export const WHAT = {
  summon: "Normal or Special Summon",
  pendulum: "Pendulum Summon",
  direct: "Attack directly",
  attack: "Attack",
  kind: "Summon",
  count: "Summon more than once",
  set: "Set cards",
  other: "See the card",
  special: "Special Summon",
  extra: "Special Summon from the Extra Deck",
  normal: "Normal Summon",
  activate: "Activate effects",
  search: "Add from the Deck to the hand",
  battle: "Battle Phase",
  attack: "Attack",
};
const DURATION_ORDER = { duel: 0, next: 1, turn: 2, rest: 3, play: 4 };

/** Tipo di blocco (per le etichette sulle carte): Summon, attivazione, ricerca, battaglia. */
export const LOCK_TYPES = { summon: "Summon lock", activation: "Effect activation lock", search: "Search lock", battle: "Battle lock", other: "Other lock" };
export const lockType = (what) => ({ activate: "activation", search: "search", battle: "battle", attack: "battle", direct: "battle", set: "other", other: "other" })[what] ?? "summon";

function binom(n, k) {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return r;
}

const isExtraCard = (c) => (c.type & (TYPE.FUSION | TYPE.SYNCHRO | TYPE.XYZ | TYPE.LINK)) !== 0;
const isMon = (c) => (c.type & TYPE.MONSTER) !== 0;
/** Mostro del Main Deck che si Evoca Specialmente (non si può Evocare Normalmente, o si evoca da solo). */
const specialSummoned = (c, idx) => !canNormalSummon(c) || effects(c).some((e) => actions(e.text, idx, c).some((a) => a.self));
const searches = (c, idx) => effects(c).some((e) => actions(e.text, idx, c).some((a) => a.action === "add" && a.from.has("deck")));
const activates = (c, target) => {
  if (target === "monster") return hasActivatedMonsterEffect(c);
  if (target === "st") return (c.type & (TYPE.SPELL | TYPE.TRAP)) !== 0;
  return isMon(c) ? hasActivatedMonsterEffect(c) : true;
};

/** La carta c è bloccata dalla restrizione r? (false se la restrizione non riguarda carte del mazzo) */
function locks(r, c, idx) {
  const inScope = r.scope ? matchReq(c, r.scope) : false;
  switch (r.what) {
    case "kind": {
      const t = { Fusion: TYPE.FUSION, Synchro: TYPE.SYNCHRO, Xyz: TYPE.XYZ, Link: TYPE.LINK, Ritual: TYPE.RITUAL }[r.kind];
      // Tribute Summon: i mostri di Livello 5 o più nel Main Deck
      if (r.kind === "Tribute") return isMon(c) && !isExtraCard(c) && !(c.type & TYPE.RITUAL) && (c.level ?? 0) >= 5 && !(r.scope && inScope);
      return !!t && isMon(c) && (c.type & t) !== 0 && !(r.scope && inScope);
    }
    case "summon":
      return isMon(c) && !(r.scope && inScope);
    case "pendulum":
      // con la Pendulum Summon si evocano i mostri dalla mano (e i Pendulum scoperti dall'Extra Deck)
      return isMon(c) && (!isExtraCard(c) || (c.type & TYPE.PENDULUM) !== 0) && !(c.type & (TYPE.XYZ | TYPE.LINK)) && !(r.scope && inScope);
    case "special":
      if (!isMon(c) || (r.scope && inScope)) return false;
      return isExtraCard(c) || specialSummoned(c, idx);
    case "extra":
      return isExtraCard(c) && !(r.scope && inScope);
    case "normal":
      return isMon(c) && !isExtraCard(c) && canNormalSummon(c) && !(r.scope && inScope);
    case "activate":
      // effetti nel GY: i mostri con un effetto che si attiva dal Cimitero
      if (r.target === "gy") return effects(c).some((e) => e.activated && e.where === "gy");
      if (r.target === "st" && r.stKind && r.stKind !== "spell/trap") return (c.type & (r.stKind === "spell" ? TYPE.SPELL : TYPE.TRAP)) !== 0;
      if (r.invert) return isMon(c) && inScope && hasActivatedMonsterEffect(c);
      return activates(c, r.target) && !(r.scope && inScope);
    case "search":
      return searches(c, idx);
    default:
      return false;
  }
}

/**
 * Restrizioni del mazzo: [{ source (codice), r, locked: { main: [{ code, copies }], extra: [...] }, lockedCopies, share }],
 * prima quelle che durano tutto il Duel e bloccano più carte. Una restrizione illeggibile non ha carte bloccate.
 */
let precomputed = null;
/** Restrizioni precalcolate (data/restrictions.json); valgono solo se fatte con questa versione del parser. */
export function usePrecomputed(data) {
  precomputed = data?.version === RESTRICTIONS_VERSION ? data.cards : null;
}
const restrictionsOf = (c, idx) => (c.source === 0 && precomputed ? precomputed[c.alias || c.code] ?? [] : restrictions(c, idx));

export function analyzeDeck(deck, idx, getCard) {
  const counts = (part) => {
    const m = new Map();
    for (const code of deck[part] ?? []) m.set(code, (m.get(code) ?? 0) + 1);
    return m;
  };
  const parts = { main: counts("main"), extra: counts("extra") };
  const total = (deck.main?.length ?? 0) + (deck.extra?.length ?? 0);
  const out = [];
  const seenSource = new Set();
  for (const code of [...parts.main.keys(), ...parts.extra.keys()]) {
    const c = getCard(code);
    if (!c || seenSource.has(c.alias || c.code)) continue;
    seenSource.add(c.alias || c.code);
    for (const r of restrictionsOf(c, idx)) {
      const locked = { main: [], extra: [] };
      let lockedCopies = 0;
      if (r.readable) {
        for (const part of ["main", "extra"]) {
          for (const [x, copies] of parts[part]) {
            const xc = getCard(x);
            if (!xc || x === code || !locks(r, xc, idx)) continue;
            locked[part].push({ code: x, copies });
            lockedCopies += copies;
          }
        }
      }
      const mainLocked = locked.main.reduce((a, l) => a + l.copies, 0);
      const N = deck.main?.length ?? 0;
      // con questa carta in mano, un'altra carta bloccata tra le altre 4 (primi) o 5 (secondi) carte
      const odds = (n) => (mainLocked && N > n ? 1 - binom(N - 1 - mainLocked, n - 1) / binom(N - 1, n - 1) : 0);
      out.push({ source: code, r, locked, lockedCopies, share: total ? lockedCopies / total : 0, type: lockType(r.what), heavy: r.duration === "duel" || (total && lockedCopies / total >= 0.5), first: odds(5), second: odds(6), inMain: parts.main.has(code) });
    }
  }
  return out.sort((a, b) => (DURATION_ORDER[a.r.duration] ?? 9) - (DURATION_ORDER[b.r.duration] ?? 9) || b.lockedCopies - a.lockedCopies);
}

/** Frase leggibile della restrizione: "Special Summon from the Extra Deck, except LIGHT or DARK Synchro Monsters". */
export function describe(r) {
  const base = WHAT[r.what] ?? r.what;
  if (r.what === "activate" && !r.invert && r.target === "monster" && r.scope) return `Activate monster effects, except those of ${String(r.scope.text).trim()}`;
  if (r.what === "kind") return `${r.kind} Summon${r.scope ? `, except ${String(r.scope.text).trim()}` : ""}`;
  if (r.what === "count") return `${r.kind} Summon more than ${r.times}`;
  if (r.what === "attack" && r.scope) return `Attack, except with ${String(r.scope.text).trim()}`;
  if (r.what === "activate" && r.target === "gy") return "Activate card effects in the GY";
  if (!r.scope) return r.what === "activate" && r.target === "monster" ? "Activate monster effects" : r.what === "activate" && r.target === "st" ? "Activate Spells/Traps" : base;
  const scope = String(r.scope.text).trim();
  return r.invert ? `Activate the effects of ${scope}` : `${base}, except ${scope}`;
}

export { cannotSpecialFromDeck };
