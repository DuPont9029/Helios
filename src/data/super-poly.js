// Super Polymerization: i mostri Fusion con Materiali generici (letti dal testo, src/data/card-text.js) che si possono
// Evocare prendendo come Materiali i mostri di un mazzo avversario. Codice puro, si prova da Node.
import { TYPE } from "../core/constants.js";
import { fusionMaterials, matchReq } from "./card-text.js";

let cache = null;
/** I mostri Fusion con Materiali generici che stanno sul campo (una volta sola per database). */
export function genericFusions(idx) {
  if (cache?.idx === idx) return cache.list;
  const list = [];
  for (const c of idx.list) {
    if (!(c.type & TYPE.FUSION) || c.source !== 0) continue;
    if (c.alias && Math.abs(c.alias - c.code) < 20 && idx.byCode.has(c.alias)) continue;
    const m = fusionMaterials(c, idx);
    if (!m.generic || !m.onField || !m.terms.length) continue;
    list.push({ card: c, mat: m });
  }
  cache = { idx, list };
  return list;
}

const key = { attribute: (c) => c.attribute, race: (c) => c.race, level: (c) => c.level, name: (c) => c.alias || c.code };

/**
 * Si possono riempire i Materiali con i mostri dati? pool: [{ code, card, copies, mine? }]. Restituisce i codici usati
 * (in ordine dei termini) o null. Con allowMine al più un Materiale viene dai mostri "mine".
 */
export function assign(mat, pool, { allowMine = false } = {}) {
  if (!mat.readable) return null;
  const slots = [];
  for (const t of mat.terms) for (let i = 0; i < t.count; i++) slots.push(t.req);
  const cands = slots.map((req) => pool.filter((p) => p.card.type & TYPE.MONSTER && !(p.card.type & TYPE.TOKEN) && matchReq(p.card, req)));
  const used = new Map();
  const picked = [];
  const okPair = (a, b) => mat.same.every((k) => key[k](a) === key[k](b)) && mat.different.every((k) => key[k](a) !== key[k](b));
  let mine = 0;
  const walk = (i) => {
    if (i === slots.length) return mine >= 1 || !allowMine ? true : true;
    for (const p of cands[i]) {
      if ((used.get(p) ?? 0) >= p.copies) continue;
      if (p.mine && (!allowMine || mine >= 1)) continue;
      if (!picked.every((q) => okPair(q.card, p.card))) continue;
      used.set(p, (used.get(p) ?? 0) + 1);
      picked.push(p);
      if (p.mine) mine++;
      if (walk(i + 1)) return true;
      if (p.mine) mine--;
      picked.pop();
      used.set(p, used.get(p) - 1);
    }
    return false;
  };
  return walk(0) ? picked.map((p) => ({ code: p.code, mine: !!p.mine })) : null;
}

/** Mostri di un mazzo come pool di Materiali (Main + Extra Deck; codes: solo quelli scelti). */
export function poolOf(deck, getCard, { codes = null, mine = false } = {}) {
  const count = new Map();
  for (const code of [...deck.main, ...(deck.extra ?? [])]) if (!codes || codes.has(code)) count.set(code, (count.get(code) ?? 0) + 1);
  return [...count].map(([code, copies]) => ({ code, copies, card: getCard(code), mine })).filter((p) => p.card && p.card.type & TYPE.MONSTER);
}

let anyCache = null;
/** "Un tuo mostro qualunque": un mostro per ogni combinazione di Attributo, Tipo, tipo di carta e Livello. */
function anyMonster(idx) {
  if (anyCache?.idx === idx) return anyCache.pool;
  const seen = new Map();
  const mask = TYPE.NORMAL | TYPE.EFFECT | TYPE.RITUAL | TYPE.FUSION | TYPE.SYNCHRO | TYPE.XYZ | TYPE.LINK | TYPE.PENDULUM | TYPE.TUNER;
  for (const card of idx.list) {
    if (!(card.type & TYPE.MONSTER) || card.type & TYPE.TOKEN || card.source !== 0 || card.alias) continue;
    const k = `${card.attribute}|${card.race}|${card.type & mask}|${card.level}`;
    const cur = seen.get(k);
    if (!cur || (card.pop ?? 0) > (cur.pop ?? 0)) seen.set(k, card);
  }
  const pool = [...seen.values()].map((card) => ({ code: card.code, copies: 2, card, mine: true }));
  anyCache = { idx, pool };
  return pool;
}

/**
 * Per ogni Fusion generica e ogni mazzo avversario: "opp" (bastano i loro mostri), "mine" (serve anche uno dei tuoi),
 * "no". mineDeck: il tuo mazzo (null = un tuo mostro qualunque, controllato solo sul requisito del termine).
 * Restituisce [{ card, mat, cells: [{ status, used }], score }], prima le più versatili.
 */
export function superPolyTable(idx, opp, { getCard, selected = [], mineDeck = null, countMine = false }) {
  const pools = opp.map((d, i) => poolOf(d, getCard, { codes: selected[i]?.size ? selected[i] : null }));
  const minePool = mineDeck ? poolOf(mineDeck, getCard, { mine: true }) : anyMonster(idx);
  const rows = [];
  for (const f of genericFusions(idx)) {
    const cells = pools.map((pool) => {
      const used = assign(f.mat, pool);
      if (used) return { status: "opp", used };
      if (!countMine) return { status: "no", used: null };
      const u2 = assign(f.mat, [...pool, ...minePool], { allowMine: true });
      return u2 ? { status: "mine", used: u2 } : { status: "no", used: null };
    });
    const score = cells.reduce((a, c) => a + (c.status === "opp" ? 2 : c.status === "mine" ? 1 : 0), 0);
    if (score) rows.push({ card: f.card, mat: f.mat, cells, score });
  }
  return rows.sort((a, b) => b.score - a.score || (b.card.pop ?? 0) - (a.card.pop ?? 0));
}
