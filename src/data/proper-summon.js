// How to get any card con le carte di un mazzo: un mostro dell'Extra Deck si può Evocare nel modo normale (Synchro,
// Xyz, Link, Fusion) con i mostri del mazzo? Si legge la riga dei Materiali (src/data/card-text.js) e si cerca una
// scelta di Materiali tra i mostri del Main e dell'Extra Deck: per i Synchro la somma dei Livelli, per gli Xyz i
// mostri del Livello giusto, per i Link il numero di Materiali (un mostro Link può valere quanto il suo Link Rating),
// per i Fusion anche una carta del mazzo che faccia la Fusion Summon (o la Contact Fusion). Non simula le combo.
import { TYPE } from "../core/constants.js";
import { cardText, materialTerms, matchReq } from "./card-text.js";
import { accessCache, summonOk } from "./card-access.js";

const KINDS = [[TYPE.SYNCHRO, "Synchro"], [TYPE.XYZ, "Xyz"], [TYPE.LINK, "Link"], [TYPE.FUSION, "Fusion"]];
const MAX_NODES = 200000;
const key = { attribute: (c) => c.attribute, race: (c) => c.race, level: (c) => c.level, name: (c) => c.alias || c.code };

/** Tipo di evocazione normale di un mostro dell'Extra Deck ("Synchro", "Xyz", "Link", "Fusion") o null. */
export function properKind(c) {
  return KINDS.find(([bit]) => c?.type & bit)?.[1] ?? null;
}

/**
 * Si può fare l'evocazione normale di target con i mostri del mazzo?
 * @returns {{ kind, status: "yes" | "no" | "read", materials: number[], via: number | null, contact: boolean, line, reason }}
 */
export function properSummon(target, deck, idx, getCard) {
  const kind = properKind(target);
  if (!kind) return null;
  const text = cardText(target).main;
  const m = materialTerms(target, idx);
  const out = { kind, status: "no", materials: [], via: null, contact: false, line: m.line, reason: "" };
  if (new RegExp(`\\bCannot be ${kind} Summoned\\b`, "i").test(text)) return { ...out, reason: `It cannot be ${kind} Summoned.` };
  out.contact = kind === "Fusion" && (/\(You do not use\b/i.test(text) || /\bMust (?:first )?be Special Summoned (?:from your Extra Deck )?(?:\([^)]*\) )?by (?:sending|banishing|shuffling|returning|Tributing)\b/i.test(text));
  if (!m.readable || !m.terms.length) return { ...out, status: "read", reason: "Its Materials are too specific to check: read the card." };

  // Pool: i mostri del mazzo (non Token, non la carta stessa) con le loro copie.
  const count = new Map();
  for (const code of [...deck.main, ...(deck.extra ?? [])]) count.set(code, (count.get(code) ?? 0) + 1);
  const pool = [...count].map(([code, copies]) => ({ code, copies, card: getCard(code) })).filter((p) => p.card && p.card.type & TYPE.MONSTER && !(p.card.type & TYPE.TOKEN) && p.code !== target.code);

  // Fusion: serve una carta del mazzo che la Evochi per Fusione (o la Contact Fusion).
  if (kind === "Fusion" && !out.contact) {
    const inDeck = new Set([...deck.main, ...(deck.extra ?? []), ...(deck.side ?? [])]);
    const row = accessCache(idx).find(({ c, e, a }) => inDeck.has(c.code) && c.code !== target.code && a.action === "summon" && a.summonKind === "Fusion" && a.from.has("extra") && matchReq(target, a.req) && summonOk(target, a, e.text));
    if (!row) return { ...out, reason: "No card of the deck Fusion Summons it (Polymerization or similar)." };
    out.via = row.c.code;
  }

  const level = (c) => c.level ?? 0;
  const isLink = (c) => (c.type & TYPE.LINK) !== 0;
  const hasLevel = (c) => !(c.type & (TYPE.XYZ | TYPE.LINK));
  const cands = m.terms.map((t) => pool.filter((p) => {
    if (!matchReq(p.card, t.req)) return false;
    if ((kind === "Synchro" || kind === "Xyz") && !hasLevel(p.card)) return false;
    return true;
  }));
  /** La scelta finale va bene? (somma dei Livelli, numero di Materiali, vincoli tra i Materiali) */
  const check = (picked) => {
    const cards = picked.map((p) => p.card);
    if (!m.same.every((k) => cards.every((c) => key[k](c) === key[k](cards[0])))) return false;
    if (!m.different.every((k) => new Set(cards.map(key[k])).size === cards.length)) return false;
    if (kind === "Synchro") return cards.reduce((s, c) => s + level(c), 0) === target.level;
    if (kind === "Xyz") return /\bLevel\b/i.test(m.line) || cards.every((c) => level(c) === level(cards[0]));
    if (kind === "Link") {
      // ogni Materiale vale 1, un mostro Link anche il suo Link Rating
      let sums = new Set([0]);
      for (const c of cards) {
        const next = new Set();
        for (const s of sums) {
          next.add(s + 1);
          if (isLink(c)) next.add(s + c.level);
        }
        sums = next;
      }
      return sums.has(target.level);
    }
    return true;
  };
  const used = new Map();
  const picked = [];
  let nodes = 0;
  const maxPlus = kind === "Link" ? Math.max(0, target.level - 1) : 5;
  // termine i: si scelgono tra count e count+maxPlus copie (se "+"), in ordine per non ripetere le stesse scelte
  const walk = (i, k, from) => {
    if (++nodes > MAX_NODES) return false;
    if (i === m.terms.length) return check(picked);
    const t = m.terms[i];
    const max = t.plus ? t.count + maxPlus : t.count;
    if (k >= t.count && walk(i + 1, 0, 0)) return true;
    if (k >= max) return false;
    const list = cands[i];
    for (let j = from; j < list.length; j++) {
      const p = list[j];
      if ((used.get(p) ?? 0) >= p.copies) continue;
      if (kind === "Synchro" && picked.reduce((s, q) => s + level(q.card), 0) + level(p.card) > target.level) continue;
      used.set(p, (used.get(p) ?? 0) + 1);
      picked.push(p);
      if (walk(i, k + 1, j)) return true;
      picked.pop();
      used.set(p, used.get(p) - 1);
    }
    return false;
  };
  if (walk(0, 0, 0)) return { ...out, status: "yes", materials: picked.map((p) => p.code) };
  if (nodes > MAX_NODES) return { ...out, status: "read", reason: "Too many combinations to check: read the card." };
  return { ...out, reason: `The monsters of the deck don't fit its Materials (${m.line}).` };
}
