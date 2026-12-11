// Deck Restrictions Analyzer: le restrizioni che le carte di un mazzo mettono a chi le gioca (lette dal testo,
// src/data/card-text.js) e le carte del mazzo che ciascuna rende ingiocabili. Codice puro, si prova da Node.
import { TYPE } from "../core/constants.js";
import { restrictions, matchReq, canNormalSummon, cannotSpecialFromDeck, hasActivatedMonsterEffect, actions, effects } from "./card-text.js";

export const WHAT = {
  special: "Special Summon",
  extra: "Special Summon from the Extra Deck",
  normal: "Normal Summon",
  activate: "Activate effects",
  search: "Add from the Deck to the hand",
  battle: "Battle Phase",
  attack: "Attack",
};
const DURATION_ORDER = { duel: 0, next: 1, turn: 2, rest: 3, play: 4 };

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
    case "special":
      if (!isMon(c) || (r.scope && inScope)) return false;
      return isExtraCard(c) || specialSummoned(c, idx);
    case "extra":
      return isExtraCard(c) && !(r.scope && inScope);
    case "normal":
      return isMon(c) && !isExtraCard(c) && canNormalSummon(c) && !(r.scope && inScope);
    case "activate":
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
    for (const r of restrictions(c, idx)) {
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
      out.push({ source: code, r, locked, lockedCopies, share: total ? lockedCopies / total : 0 });
    }
  }
  return out.sort((a, b) => (DURATION_ORDER[a.r.duration] ?? 9) - (DURATION_ORDER[b.r.duration] ?? 9) || b.lockedCopies - a.lockedCopies);
}

/** Frase leggibile della restrizione: "Special Summon from the Extra Deck, except LIGHT or DARK Synchro Monsters". */
export function describe(r) {
  const base = WHAT[r.what] ?? r.what;
  if (!r.scope) return r.what === "activate" && r.target === "monster" ? "Activate monster effects" : r.what === "activate" && r.target === "st" ? "Activate Spells/Traps" : base;
  const scope = String(r.scope.text).trim();
  return r.invert ? `Activate the effects of ${scope}` : `${base}, except ${scope}`;
}

export { cannotSpecialFromDeck };
