// How to get any card: le carte che possono aggiungere una carta alla mano, Evocarla, mandarla al GY o posizionarla
// prendendola dal Deck o dall'Extra Deck. Letto dal testo (src/data/card-text.js); i recuperi dal GY o dalla zona
// bandita non contano (non danno accesso a una carta che non si ha ancora).
import { TYPE } from "../core/constants.js";
import { actions, cardText, effects, isGeneric, isNamed, matchReq, mentionsName, cannotSpecialFromDeck } from "./card-text.js";

export const ACCESS_ACTIONS = { add: "Adds to hand", summon: "Summons", send: "Sends to GY", set: "Sets" };
export const ACCESS_GROUPS = [
  ["named", "By its name or archetype", "Cards that name this card, its archetype or a card it mentions: its dedicated ways in."],
  ["stats", "By its stats", "Cards that look for its Level, ATK/DEF, Attribute, Type or card type."],
  ["conditional", "Conditional", "The access depends on a condition the tool doesn't check (same Level as another monster, destroyed card, declared name…): read the excerpt."],
  ["generic", "Generic cards", "They take any monster, Spell or Trap (e.g. Foolish Burial): they work with this card as with many others."],
];

let cache = null;

/** Tutte le azioni "da Deck / Extra Deck" di tutte le carte (si legge il testo una volta sola). */
export function accessCache(idx) {
  if (cache?.idx === idx) return cache.rows;
  const rows = [];
  for (const c of idx.list) {
    if (c.type & TYPE.SKILL || c.type & TYPE.TOKEN || c.source !== 0) continue; // solo carte ufficiali
    if (c.alias && Math.abs(c.alias - c.code) < 20 && idx.byCode.has(c.alias)) continue; // artwork alternativo
    for (const e of effects(c)) {
      if (e.where === "materials") continue;
      for (const a of actions(e.text, idx, c)) {
        if (a.self || !a.req) continue;
        if (!a.from.has("deck") && !a.from.has("extra")) continue;
        rows.push({ c, e, a, ignoring: /ignoring (?:its|their) Summoning conditions/i.test(e.text) });
      }
    }
  }
  cache = { idx, rows };
  return rows;
}

/**
 * Modi di prendere la carta target: [{ card, action, from: [...], group, text, phrase }], prima i più popolari.
 * only: Set di codici (es. le carte di un mazzo) per tenere solo quelle.
 */
export function waysToGet(target, idx, { only = null } = {}) {
  const extraCard = (target.type & (TYPE.FUSION | TYPE.SYNCHRO | TYPE.XYZ | TYPE.LINK)) !== 0;
  const mentionsOf = (c, code) => mentionsName(c, code, idx);
  const seen = new Map();
  for (const { c, e, a, ignoring } of accessCache(idx)) {
    if (c.code === target.code || (target.alias && c.code === target.alias)) continue;
    if (only && !only.has(c.code)) continue;
    // la zona giusta: le carte dell'Extra Deck stanno solo lì
    if (extraCard ? !a.from.has("extra") : !a.from.has("deck")) continue;
    if (!matchReq(target, a.req, mentionsOf)) continue;
    if (a.action === "summon" && !ignoring) {
      if (!extraCard && cannotSpecialFromDeck(target)) continue;
      if (extraCard && a.summonKind === "Special" && /\bMust (?:first )?be (?:\w+ )?Summoned\b|\bCannot be Special Summoned\b/i.test(cardText(target).main)) continue;
    }
    if (a.action === "set" && target.type & TYPE.MONSTER && !/\bSet\b[^.]*\bmonster/i.test(a.phrase) && !/\bplace\b/i.test(a.phrase)) continue;
 // Condizione illeggibile su "un mostro qualunque" (stesso nome di quello rivelato, ATK pari al danno…): non dice niente
    // di questa carta, si lascia fuori (come fa ygo-decklab).
    if (a.req.conditional && isGeneric({ ...a.req, conditional: false, unknown: [] })) continue;
    const group = a.req.conditional ? "conditional" : isNamed(a.req) ? "named" : isGeneric(a.req) ? "generic" : "stats";
    const key = `${c.code}|${a.action}`;
    const prev = seen.get(key);
    // la stessa carta con più effetti: il gruppo più dedicato
    const rank = { named: 0, stats: 1, conditional: 2, generic: 3 };
    if (prev && rank[prev.group] <= rank[group]) continue;
    seen.set(key, { card: c, action: a.action, from: [...a.from], group, text: e.text, phrase: a.phrase });
  }
  return [...seen.values()].sort((x, y) => (y.card.pop ?? 0) - (x.card.pop ?? 0) || x.card.name.localeCompare(y.card.name));
}
