// Sfide dei mazzi: chi vince un duello fa avanzare tutte le carte del mazzo che ha usato (evocate, piazzate o attivate)
// e ne sblocca le rarità, dalla Rare alla Quarter Century Secret Rare. La rarità si vede sulla
// carta in duello, anche dal lato dell'avversario (net/match.js: campo "rarity" del saluto). È solo estetica.
//
// Un progresso per mazzo: { id (del mazzo, o "base:nome": vedi progressOf), name, duels, wins, cards: { codice base: { n: duelli in cui è stata usata, p: punti } } }.
import { artBase, isDefaultDeck } from "../deck/deck.js";
import { DEFAULT_DECKS } from "./default-decks.js";
import { getCard } from "./db.js";
import { LOC, MSG } from "../core/constants.js";
import { mergeForSave, storeFailed } from "./sync-store.js";

/** Rarità in ordine, con i punti che servono in tutto. */
export const RARITIES = [
  { id: "rare", name: "Rare", points: 1 },
  { id: "super", name: "Super Rare", points: 3 },
  { id: "starfoil", name: "Starfoil Rare", points: 6 },
  { id: "parallel", name: "Parallel Rare", points: 10 },
  { id: "ultra", name: "Ultra Rare", points: 15 },
  { id: "gold", name: "Gold Rare", points: 21 },
  { id: "millennium", name: "Millennium Rare", points: 28 },
  { id: "pharaoh", name: "Pharaoh's Rare", points: 36 },
  { id: "secret", name: "Secret Rare", points: 45 },
  { id: "prismatic", name: "Prismatic Secret Rare", points: 55 },
  { id: "ultimate", name: "Ultimate Rare", points: 66 },
  { id: "collector", name: "Collector's Rare", points: 78 },
  { id: "ghost", name: "Ghost Rare", points: 91 },
  { id: "starlight", name: "Starlight Rare", points: 105 },
  { id: "qcsr", name: "Quarter Century Secret Rare", points: 120 },
];
export const MAX_POINTS = RARITIES.at(-1).points;
/** Punti di una vittoria: contro un giocatore vale di più che contro la CPU. */
export const WIN_POINTS = { online: 3, cpu: 1 };

const KEY = "helios.challenges";
const MAX_CARDS = 3000; // carte diverse passate dal mazzo nel tempo
const IDS = new Set(RARITIES.map((r) => r.id));

export const rarityFor = (points) => RARITIES.findLast((r) => points >= r.points) ?? null;
export const nextRarity = (points) => RARITIES.find((r) => points < r.points) ?? null;

// ---------------------------------------------------------------- salvataggio

const int = (v, max) => (Number.isInteger(v) && v > 0 ? Math.min(v, max) : 0);

/** Un progresso letto da fuori (storage, backup del profilo): solo i campi noti; null se non è valido. */
export function cleanProgress(x) {
  if (!x || typeof x !== "object" || typeof x.id !== "string" || !x.id) return null;
  const cards = {};
  for (const [code, c] of Object.entries(x.cards ?? {}).slice(0, MAX_CARDS)) {
    if (/^\d{1,12}$/.test(code) && c && typeof c === "object") cards[code] = { n: int(c.n, 1e6), p: int(c.p, MAX_POINTS) };
  }
  return { id: x.id, name: String(x.name ?? "").slice(0, 100), duels: int(x.duels, 1e6), wins: int(x.wins, 1e6), cards };
}

/** Lo stesso mazzo giocato su due browser: di ogni numero resta il più alto (una rarità sbloccata non si perde). */
export function mergeProgress(a, b) {
  const cards = { ...a.cards };
  for (const [code, c] of Object.entries(b.cards)) cards[code] = { n: Math.max(c.n, cards[code]?.n ?? 0), p: Math.max(c.p, cards[code]?.p ?? 0) };
  return { ...a, ...b, duels: Math.max(a.duels, b.duels), wins: Math.max(a.wins, b.wins), cards };
}

export function loadChallenges() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(v) ? v.map(cleanProgress).filter(Boolean) : [];
  } catch {
    return [];
  }
}

/** Scrive l'elenco così com'è (anche il ripristino dal backup del profilo). */
export function writeChallengesRaw(list) {
  localStorage.setItem(KEY, JSON.stringify(list));
}

/**
 * Base deck da cui viene il mazzo: quello con lo stesso nome o con quasi tutte le stesse carte (è stato rinominato).
 * I Base decks hanno un id diverso su ogni browser (e a ogni lettura, finché non si salvano): il progresso di quelli non
 * modificati sta sotto "base:nome".
 */
function baseKey(deck) {
  const main = new Set(deck.main ?? []);
  const close = (d) => d.main.filter((c) => main.has(c)).length >= d.main.length * 0.8;
  const base = DEFAULT_DECKS.find((d) => d.name === deck.name) ?? DEFAULT_DECKS.find(close);
  return base ? `base:${base.name}` : null;
}

/** Il progresso di un mazzo. Un Base deck modificato parte da quello che aveva il Base deck, poi va per conto suo. */
export function progressOf(deck) {
  const list = loadChallenges();
  const base = baseKey(deck);
  const id = base && isDefaultDeck(deck) ? base : deck.id;
  const found = list.find((x) => x.id === id) ?? list.find((x) => x.id === (id === base ? deck.id : base));
  return found ? { ...found, id } : { id, name: deck.name, duels: 0, wins: 0, cards: {} };
}

// ---------------------------------------------------------------- sfide

const codesOf = (deck) => new Set([...(deck.main ?? []), ...(deck.extra ?? []), ...(deck.side ?? [])].map(artBase));

/** Le carte del mazzo già usate, dalla più usata: [{ code, n, p }]. */
export function usedCards(deck, progress = progressOf(deck)) {
  const inDeck = codesOf(deck);
  return Object.entries(progress.cards)
    .map(([code, c]) => ({ code: Number(code), ...c }))
    .filter((c) => c.n > 0 && inDeck.has(c.code) && getCard(c.code))
    .sort((a, b) => b.n - a.n || b.p - a.p || a.code - b.code);
}

/** Le sfide ancora aperte: le carte usate non ancora all'ultima rarità. */
export const activeCards = (used) => used.filter((c) => c.p < MAX_POINTS);

/** Le rarità sbloccate dal mazzo: { codice base: id della rarità }, da mostrare in duello. */
export function deckRarities(deck) {
  const out = {};
  for (const c of usedCards(deck)) {
    const r = rarityFor(c.p);
    if (r) out[c.code] = r.id;
  }
  return out;
}

/** Rarità arrivate dall'avversario: solo carte del suo mazzo e rarità che esistono. */
export function validRarities(v, deck) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out = {};
  for (const code of codesOf(deck ?? {})) if (Object.hasOwn(v, code) && IDS.has(v[code])) out[code] = v[code];
  return out;
}

/**
 * Duello finito. used: Set dei codici usati; points: punti se vinto, a ogni carta usata. Restituisce { cards: [{ code, before, after }] } con le carte avanzate (null = nessuna).
 */
export function recordDuel(deck, used, { won, points }) {
  const progress = progressOf(deck);
  progress.name = deck.name;
  progress.duels++;
  if (won) progress.wins++;
  const inDeck = codesOf(deck);
  for (const code of used) {
    if (!inDeck.has(code)) continue;
    const c = (progress.cards[code] ??= { n: 0, p: 0 });
    c.n++;
  }
  const cards = [];
  if (won) {
    for (const { code, p } of activeCards(usedCards(deck, progress))) {
      if (!used.has(code)) continue;
      const after = Math.min(MAX_POINTS, p + points);
      progress.cards[code].p = after;
      cards.push({ code, before: p, after });
    }
  }
  const list = loadChallenges();
  const i = list.findIndex((x) => x.id === progress.id);
  if (i >= 0) list[i] = progress;
  else list.push(progress);
  try {
    mergeForSave("challenge", loadChallenges(), list, writeChallengesRaw);
  } catch (e) {
    storeFailed("Deck challenges", e);
    return null; // non si annuncia una rarità che non è stata salvata
  }
  return cards.length ? { cards } : null;
}

/** Le carte usate da un giocatore durante il duello (evocate, piazzate o attivate), tenendo conto di "Back". */
export class UsageRecorder {
  constructor(me) {
    this.me = me;
    this.events = []; // { h: risposte già date, code }
  }

  messages(list, h) {
    for (const m of list ?? []) {
      // MOVE: ogni carta che arriva sul campo da fuori, anche coperta o messa lì da un effetto (non i materiali Xyz)
      if (m.type === MSG.MOVE) {
        const { from, to, card } = m;
        const placed = to && to.location & LOC.ONFIELD && !(to.location & LOC.OVERLAY) && !(from && from.location & LOC.ONFIELD);
        if (placed && to.controller === this.me && card) this.events.push({ h, code: artBase(card) });
      } else if (m.type === MSG.CHAINING && m.controller === this.me && m.code) this.events.push({ h, code: artBase(m.code) });
    }
  }

  rewind(h) {
    this.events = this.events.filter((e) => e.h <= h);
  }

  codes() {
    return new Set(this.events.map((e) => e.code));
  }
}
