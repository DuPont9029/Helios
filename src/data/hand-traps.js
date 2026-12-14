// Which hand trap: le hand trap più giocate e a che cosa reagiscono, controllato sul testo delle carte di un mazzo
// (src/data/card-text.js). Ogni regola dice se una carta del mazzo è un bersaglio e perché (l'effetto citato).
// Codice puro: si usa dalle schermate di Card Tools e si prova da Node.

const ATTRIBUTE = { EARTH: 0x01, WATER: 0x02, FIRE: 0x04, WIND: 0x08, LIGHT: 0x10, DARK: 0x20, DIVINE: 0x40 };
import { TYPE } from "../core/constants.js";
import { actions, effects, canNormalSummon, hasActivatedMonsterEffect } from "./card-text.js";

const WHERE = { hand: "from the hand", field: "on the field", gy: "in the GY", banished: "while banished", pzone: "in the Pendulum Zone", activation: "when the card is activated", materials: "" };

const memo = new Map();
/** Effetti e azioni di una carta (letti una volta sola). */
export function cardInfo(c, idx) {
  let v = memo.get(c.code);
  if (v) return v;
  const effs = effects(c).filter((e) => e.where !== "materials").map((e) => ({ ...e, acts: actions(e.text, idx, c) }));
  v = { effs, monster: (c.type & TYPE.MONSTER) !== 0 };
  memo.set(c.code, v);
  return v;
}

const isMon = (c) => (c.type & TYPE.MONSTER) !== 0;
const isExtra = (c) => (c.type & (TYPE.FUSION | TYPE.SYNCHRO | TYPE.XYZ | TYPE.LINK)) !== 0;
/** Il primo effetto che soddisfa test: { text, where } (il motivo mostrato), o null. */
const find = (info, test) => {
  for (const e of info.effs) if (test(e)) return { text: e.text, where: WHERE[e.where] ?? "" };
  return null;
};
const act = (e, kind, zone) => e.acts.some((a) => (!kind || a.action === kind) && (!zone || zone.some((z) => a.from.has(z))));

/**
 * Le hand trap: { name, reacts (a che cosa reagisce), test(card, info) → { text, where } | null, extraAll (tutto l'Extra
 * Deck conta: si Evoca da lì), banned? (si nasconde se la banlist la proibisce) }.
 */
export const HAND_TRAPS = [
  { name: "Ash Blossom & Joyous Spring", reacts: "Searches, Special Summons from the Deck, sends from the Deck to the GY", test: (c, i) => find(i, (e) => e.activated && (act(e, "add", ["deck"]) || act(e, "summon", ["deck"]) || act(e, "send", ["deck"]))) },
  { name: "Mulcharmy Fuwalos", reacts: "Makes you draw 1 card for each Special Summon from the Deck or the Extra Deck", extraAll: true, test: (c, i) => find(i, (e) => act(e, "summon", ["deck", "extra"])) },
  { name: "Ghost Ogre & Snow Rabbit", reacts: "Monster effects on the field, Continuous and Field Spells / Traps", test: (c, i) => (isMon(c) ? find(i, (e) => e.activated && e.where === "field") : c.type & (TYPE.CONTINUOUS | TYPE.FIELD) ? find(i, () => true) : null) },
  { name: "Effect Veiler", reacts: "Monsters that activate an effect on the field", test: (c, i) => (isMon(c) ? find(i, (e) => e.activated && e.where === "field") : null) },
  { name: "Infinite Impermanence", reacts: "Monsters that activate an effect on the field", test: (c, i) => (isMon(c) ? find(i, (e) => e.activated && e.where === "field") : null) },
  { name: "PSY-Framegear Gamma", reacts: "Activated monster effects, wherever they are", test: (c, i) => (isMon(c) ? find(i, (e) => e.activated && e.where !== "pzone") : null) },
  { name: "Droll & Lock Bird", reacts: "Effects that add a card from the Deck to the hand", test: (c, i) => find(i, (e) => act(e, "add", ["deck"])) },
  { name: "Dominus Purge", reacts: "Effects that add a card from the Deck to the hand", test: (c, i) => find(i, (e) => e.activated && act(e, "add", ["deck"])) },
  { name: "Dominus Impulse", reacts: "Effects that Special Summon", test: (c, i) => find(i, (e) => e.activated && act(e, "summon")) },
  { name: "Nibiru, the Primal Being", reacts: "Effects that Special Summon (it needs 5 Summons in a turn)", extraAll: true, test: (c, i) => find(i, (e) => act(e, "summon")) },
  { name: "Mulcharmy Purulia", reacts: "Makes you draw 1 card for each Normal or Special Summon from the hand", test: (c, i) => find(i, (e) => e.acts.some((a) => a.action === "summon" && a.from.has("hand"))) ?? (canNormalSummon(c) ? { text: "Can be Normal Summoned.", where: "from the hand" } : null) },
  { name: "Mulcharmy Meowls", reacts: "Makes you draw 1 card for each Special Summon from the GY or banishment", test: (c, i) => find(i, (e) => act(e, "summon", ["gy", "banished"])) },
  { name: "D.D. Crow", reacts: "Cards with an effect in the GY", test: (c, i) => find(i, (e) => e.activated && e.where === "gy") },
  { name: "Ghost Belle & Haunted Mansion", reacts: "Effects that add or Special Summon from the GY, or banish from it", test: (c, i) => find(i, (e) => act(e, "add", ["gy"]) || act(e, "summon", ["gy"]) || /\bbanish\b[^.;]*\bfrom (?:your|the|either player's) (?:GY|Graveyard)\b/i.test(e.text)) },
  { name: "Bystial Magnamhut", reacts: "LIGHT or DARK monsters with an effect in the GY", test: (c, i) => (isMon(c) && c.attribute & (ATTRIBUTE.LIGHT | ATTRIBUTE.DARK) ? find(i, (e) => e.activated && e.where === "gy") : null) },
  { name: "Maxx \"C\"", reacts: "Makes you draw 1 card for each Special Summon", extraAll: true, banned: true, test: (c, i) => find(i, (e) => act(e, "summon")) },
];

/** I codici delle hand trap della tabella (e i loro artwork): non contano mai come bersagli. */
export function handTrapCodes(byName) {
  const out = new Set();
  for (const t of HAND_TRAPS) {
    const c = byName.get(t.name.toLowerCase());
    if (c) out.add(c.code);
  }
  return out;
}

/**
 * Bersagli di una hand trap in un mazzo: { main: [{ code, copies, reason }], extra: [...], mainCopies, extraCount }.
 * Le hand trap del mazzo stesso non contano.
 */
export function targetsIn(trap, deck, { getCard, idx, skip }) {
  const out = { main: [], extra: [], mainCopies: 0, extraCount: 0 };
  const count = new Map();
  for (const code of deck.main) count.set(code, (count.get(code) ?? 0) + 1);
  for (const [code, copies] of count) {
    if (skip.has(code)) continue;
    const c = getCard(code);
    if (!c) continue;
    const reason = trap.test(c, cardInfo(c, idx));
    if (reason) {
      out.main.push({ code, copies, reason });
      out.mainCopies += copies;
    }
  }
  for (const code of new Set(deck.extra ?? [])) {
    const c = getCard(code);
    if (!c || !isExtra(c)) continue;
    const reason = trap.extraAll ? { text: "Special Summoned from the Extra Deck.", where: "" } : trap.test(c, cardInfo(c, idx));
    if (reason) {
      out.extra.push({ code, copies: deck.extra.filter((x) => x === code).length, reason });
      out.extraCount++;
    }
  }
  return out;
}

/** Monster che un Dominus attivato dalla mano blocca (Attributi bloccati, effetti di mostro che si attivano). */
export const DOMINUS = [
  { name: "Dominus Impulse", attrs: ATTRIBUTE.LIGHT | ATTRIBUTE.EARTH | ATTRIBUTE.WIND, label: "LIGHT, EARTH, WIND", negates: "Effects that Special Summon" },
  { name: "Dominus Purge", attrs: ATTRIBUTE.DARK | ATTRIBUTE.WATER | ATTRIBUTE.FIRE, label: "DARK, WATER, FIRE", negates: "Effects that add from the Deck to the hand" },
  { name: "Dominus Spark", attrs: ATTRIBUTE.EARTH | ATTRIBUTE.WATER | ATTRIBUTE.FIRE | ATTRIBUTE.WIND, label: "EARTH, WATER, FIRE, WIND", negates: "After a monster effect in the hand or GY: banishes" },
  { name: "Dominus Spiral", attrs: ATTRIBUTE.LIGHT | ATTRIBUTE.DARK, label: "LIGHT, DARK", negates: "After a monster effect in the hand or GY: returns to the hand" },
];

/** Le carte del mazzo bloccate da un insieme di Attributi: { main: [{ code, copies }], extra: [...], mainCopies }. */
export function dominusLocks(attrs, deck, getCard) {
  const out = { main: [], extra: [], mainCopies: 0 };
  for (const part of ["main", "extra"]) {
    const count = new Map();
    for (const code of deck[part] ?? []) count.set(code, (count.get(code) ?? 0) + 1);
    for (const [code, copies] of count) {
      const c = getCard(code);
      if (!c || !(c.attribute & attrs) || !hasActivatedMonsterEffect(c)) continue;
      out[part].push({ code, copies });
      if (part === "main") out.mainCopies += copies;
    }
  }
  return out;
}
