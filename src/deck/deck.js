// Mazzi: formati .ydk / ydke:// / codice Omega / lista per nome, salvataggio locale e validazione con le banlist.
import "../data/first-run.js"; // prima di scrivere: vedi il file
import { db, getCard, isExtraDeckCard } from "../data/db.js";
import { TYPE } from "../core/constants.js";
import { DEFAULT_DECKS } from "../data/default-decks.js";
import { mergeForSave, forgetItems, storeFailed } from "../data/sync-store.js";

const KEY = "ygoweb.decks";

export function emptyDeck(name = "New Deck") {
  return { id: crypto.randomUUID(), name, main: [], extra: [], side: [] };
}

// ------------------------------------------------------------- .ydk

export function parseYdk(text, name = "Imported Deck") {
  const deck = emptyDeck(name);
  let part = "main";
  // Si legge a token, non a righe: funziona anche se gli a capo sono andati persi incollando.
  // I commenti ("#created by ...") finiscono al primo codice o alla sezione successiva.
  for (const tok of text.split(/\s+/)) {
    if (!tok) continue;
    if (tok.startsWith("#main")) part = "main";
    else if (tok.startsWith("#extra")) part = "extra";
    else if (tok.startsWith("!side")) part = "side";
    else if (/^\d+$/.test(tok)) deck[part].push(parseInt(tok, 10));
  }
  return deck;
}

// ------------------------------------------------------------- codice di YGO Omega
// base64 → deflate "raw" → [n. carte Main+Extra (1 byte), n. carte Side (1 byte), codici uint32 little-endian].
// Main ed Extra sono mescolati e si separano per tipo di carta. Le versioni recenti aggiungono dopo il Side
// una carta "copertina" non contata, che si ignora.

export async function parseOmega(code, name = "Imported Deck") {
  let bytes;
  try {
    const bin = atob(code.trim().replace(/-/g, "+").replace(/_/g, "/"));
    const stream = new Blob([Uint8Array.from(bin, (c) => c.charCodeAt(0))]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    throw new Error("Invalid Omega deck code");
  }
  if (bytes.length < 2) throw new Error("Invalid Omega deck code");
  const [mainExtra, side] = bytes;
  // Niente limiti di 75 e 15 carte: un mazzo da draft ha tutto il resto del pool nel Side (toOmega lo esporta).
  if (bytes.length < 2 + (mainExtra + side) * 4) throw new Error("Invalid Omega deck code");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const deck = emptyDeck(name);
  for (let i = 0; i < mainExtra + side; i++) {
    const c = view.getUint32(2 + i * 4, true);
    if (i >= mainExtra) deck.side.push(c);
    else if (isExtraDeckCard(getCard(c))) deck.extra.push(c);
    else deck.main.push(c);
  }
  return deck;
}

export async function toOmega(deck) {
  const codes = [...deck.main, ...deck.extra, ...deck.side];
  // I due conteggi sono di un byte: oltre, il codice sarebbe sbagliato.
  if (deck.main.length + deck.extra.length > 255 || deck.side.length > 255) throw new Error("Too many cards for an Omega code (255 in the Main and Extra Deck, 255 in the Side Deck)");
  const raw = new Uint8Array(2 + codes.length * 4);
  raw[0] = deck.main.length + deck.extra.length;
  raw[1] = deck.side.length;
  const view = new DataView(raw.buffer);
  codes.forEach((c, i) => view.setUint32(2 + i * 4, c, true));
  const stream = new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  const out = new Uint8Array(await new Response(stream).arrayBuffer());
  return btoa(String.fromCharCode(...out));
}

// ------------------------------------------------------------- lista per nome ("Recipe" di Omega)

/**
 * Esporta come "Clipboard (Recipe)" di YGO Omega: sezioni Monster / Spell / Trap / Extra / Side
 * (solo quelle non vuote), righe "N Nome" con le copie raggruppate nell'ordine del mazzo.
 */
export function toRecipe(deck) {
  const group = (codes) => {
    const counts = new Map();
    for (const c of codes) counts.set(c, (counts.get(c) ?? 0) + 1);
    return [...counts].map(([code, n]) => `${n} ${getCard(code)?.name ?? code}`);
  };
  const ofType = (t) => deck.main.filter((c) => (getCard(c)?.type ?? 0) & t);
  const sections = [
    ["Monster", ofType(TYPE.MONSTER)],
    ["Spell", ofType(TYPE.SPELL)],
    ["Trap", ofType(TYPE.TRAP)],
    ["Extra", deck.extra],
    ["Side", deck.side],
  ];
  return sections.filter(([, codes]) => codes.length).flatMap(([title, codes]) => [title, ...group(codes)]).join("\n");
}
// Righe "3 Nome carta" (anche "3x Nome"), con intestazioni come "Monster", "Extra", "Side".

const normName = (n) => n.toLowerCase().normalize("NFKC").replace(/[\u2010-\u2015\u2212]/g, "-").replace(/[\u2018\u2019\u201c\u201d"']/g, "").replace(/\s+/g, " ").trim();
let byName = null;

export function parseRecipe(text, name = "Imported Deck") {
  if (!byName) {
    byName = new Map();
    // Prima le carte "originali" (senza alias), così vince il codice principale e non un'arte alternativa.
    for (const c of [...db.list].sort((a, b) => (a.alias ? 1 : 0) - (b.alias ? 1 : 0))) {
      const k = normName(c.name);
      if (!byName.has(k)) byName.set(k, c.code);
    }
  }
  const deck = emptyDeck(name);
  const missing = [];
  let section = "main";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^(\d+)\s*x?\s+(.+)$/i);
    if (!m) {
      if (/side/i.test(line)) section = "side";
      else if (/extra/i.test(line)) section = "extra";
      else if (/monster|spell|trap|main/i.test(line)) section = "main";
      continue;
    }
    const code = byName.get(normName(m[2]));
    if (!code) {
      missing.push(m[2]);
      continue;
    }
    const part = section === "side" ? "side" : isExtraDeckCard(getCard(code)) ? "extra" : "main";
    for (let i = 0; i < Math.min(3, +m[1]); i++) deck[part].push(code);
  }
  return { deck, missing };
}

// ------------------------------------------------------------- riconoscimento automatico

/**
 * Importa un mazzo da testo incollato: ydke://, contenuto .ydk, codice Omega o lista per nome.
 * @returns {Promise<{ deck, format, missing: string[] }>}
 */
export async function parseDeckText(text, name = "Imported Deck") {
  const t = String(text ?? "").trim();
  if (!t) throw new Error("Nothing to import: the text is empty");
  if (t.startsWith("ydke://")) return { deck: parseYdke(t, name), format: "ydke", missing: [] };
  if (/#main|#extra|!side/.test(t) || /^[\d\s]+$/.test(t)) {
    return { deck: parseYdk(t, name), format: "ydk", missing: [] };
  }
  if (/^[A-Za-z0-9+/=_-]{16,}$/.test(t)) return { deck: await parseOmega(t, name), format: "omega", missing: [] };
  const { deck, missing } = parseRecipe(t, name);
  if (!deck.main.length && !deck.extra.length && !deck.side.length) throw new Error("Unrecognized format. Paste a .ydk, a ydke:// link, an Omega deck code or a card list (e.g. \"3 Ash Blossom & Joyous Spring\").");
  return { deck, format: "recipe", missing };
}

export function toYdk(deck) {
  return ["#created by Helios", "#main", ...deck.main, "#extra", ...deck.extra, "!side", ...deck.side, ""].join("\n");
}

// ------------------------------------------------------------- ydke://

function b64ToCodes(s) {
  const bin = atob(s);
  const view = new DataView(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) view.setUint8(i, bin.charCodeAt(i));
  const out = [];
  for (let i = 0; i + 4 <= bin.length; i += 4) out.push(view.getUint32(i, true));
  return out;
}

function codesToB64(codes) {
  const view = new DataView(new ArrayBuffer(codes.length * 4));
  codes.forEach((c, i) => view.setUint32(i * 4, c, true));
  let bin = "";
  for (let i = 0; i < view.byteLength; i++) bin += String.fromCharCode(view.getUint8(i));
  return btoa(bin);
}

export function parseYdke(url, name = "Imported Deck") {
  const m = url.trim().match(/^ydke:\/\/([^!]*)!([^!]*)!([^!]*)!?/);
  if (!m) throw new Error("Invalid ydke:// URL");
  return { ...emptyDeck(name), main: b64ToCodes(m[1]), extra: b64ToCodes(m[2]), side: b64ToCodes(m[3]) };
}

export function toYdke(deck) {
  return `ydke://${codesToB64(deck.main)}!${codesToB64(deck.extra)}!${codesToB64(deck.side)}!`;
}

// ------------------------------------------------------------- storage

const OLD_STARTER_NAMES = { "Starter - Mago Nero": "Starter - Dark Magician", "Starter - Drago Bianco": "Starter - Blue-Eyes" };

export function loadDecks() {
  try {
    const decks = JSON.parse(localStorage.getItem(KEY) || "null");
    if (Array.isArray(decks) && decks.length) {
      // Mazzi starter salvati quando l'interfaccia era in italiano: allinea il nome.
      for (const d of decks) d.name = OLD_STARTER_NAMES[d.name] ?? d.name;
      return decks;
    }
  } catch {
    /* ignore */
  }
  // Primo avvio: una copia dei Base decks del gioco (data/default-decks.js).
  return DEFAULT_DECKS.map((d) => ({ ...emptyDeck(d.name), main: [...d.main], extra: [...d.extra], side: [...d.side], boxColor: d.boxColor }));
}

const storedDecks = () => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

/** Un mazzo com'è salvato adesso (anche da un'altra scheda del browser), o null. */
export const storedDeck = (id) => storedDecks().find((d) => d.id === id) ?? null;

/**
 * Salva i mazzi: decks va letto con loadDecks() subito prima (chi tiene aperto un mazzo usa storeDeck, se no annulla le
 * modifiche fatte in un'altra scheda). Quelli già salvati che mancano restano (si cancella con removeDecks).
 * Restituisce false se non riesce: il giocatore è già avvisato (storeFailed), chi chiama non deve dire "salvato".
 */
export function saveDecks(decks) {
  try {
    mergeForSave("deck", storedDecks(), decks, writeDecksRaw);
    return true;
  } catch (e) {
    storeFailed("decks", e);
    return false;
  }
}

/** Salva (o aggiunge) un solo mazzo, senza toccare gli altri. Restituisce false se non riesce (vedi saveDecks). */
export function storeDeck(deck) {
  const list = storedDecks();
  const i = list.findIndex((d) => d.id === deck.id);
  if (i >= 0) list[i] = deck;
  else list.push(deck);
  return saveDecks(list);
}

/** Cancella i mazzi indicati. Restituisce false se non riesce (vedi saveDecks). */
export function removeDecks(ids) {
  try {
    writeDecksRaw(storedDecks().filter((d) => !ids.includes(d.id)));
  } catch (e) {
    storeFailed("decks", e);
    return false;
  }
  forgetItems("deck", ids);
  return true;
}

/** Scrive i mazzi così come sono (ripristino dal backup del profilo: niente registro). Lancia un errore se non riesce. */
export function writeDecksRaw(decks) {
  localStorage.setItem(KEY, JSON.stringify(decks));
}

/** Il mazzo è uguale a uno dei Base decks (nome e carte): non va nel backup del profilo. */
export function isDefaultDeck(d) {
  const same = (a, b) => (a ?? []).join() === (b ?? []).join();
  return DEFAULT_DECKS.some((x) => x.name === d.name && same(x.main, d.main) && same(x.extra, d.extra) && same(x.side, d.side));
}

// ------------------------------------------------------------- regole

export function banlistByName(name) {
  return db.banlists.find((b) => b.name === name) ?? null;
}

/** Limite di copie per una carta (3 = libera, 0 = proibita). */
export function cardLimit(banlist, code) {
  if (!banlist) return 3;
  const c = getCard(code);
  const key = String(c?.alias && banlist.cards[c.alias] !== undefined ? c.alias : code);
  if (banlist.cards[key] !== undefined) return banlist.cards[key];
  return banlist.whitelist ? 0 : 3;
}

// ------------------------------------------------------------- Genesys
// Banlist a punti (Genesys, da build-data): { points: { codice: punti }, cap, noTypes }. Ogni copia conta, in
// Main, Extra e Side Deck; il tetto si può cambiare nelle regole del duello (pointCap).

/** Punti di una carta in una banlist a punti (0 se non ne ha o la banlist non è a punti). */
export function cardPoints(banlist, code) {
  if (!banlist?.points) return 0;
  const c = getCard(code);
  return banlist.points[String(code)] ?? (c?.alias ? banlist.points[String(c.alias)] : 0) ?? 0;
}

/** Punti del mazzo (null se la banlist non è a punti). */
export function deckPoints(deck, banlist) {
  if (!banlist?.points) return null;
  return [...deck.main, ...deck.extra, ...(deck.side ?? [])].reduce((n, code) => n + cardPoints(banlist, code), 0);
}

const NO_TYPES = { Link: TYPE.LINK, Pendulum: TYPE.PENDULUM };
/** Tipo di mostro vietato dalla banlist (es. Link e Pendulum in Genesys), altrimenti null. */
export function bannedType(banlist, c) {
  for (const t of banlist?.noTypes ?? []) if (NO_TYPES[t] && c?.type & NO_TYPES[t]) return t;
  return null;
}

// ------------------------------------------------------------- formato TCG/OCG
// ot di EDOPro: 0x1 OCG, 0x2 TCG. Una carta con solo uno dei due bit esiste solo in quella regione.
export const OT = { OCG: 0x1, TCG: 0x2 };

/** "OCG" o "TCG" se la carta esiste in una sola delle due regioni, altrimenti null. */
export function cardRegion(c) {
  if (!c) return null;
  const o = c.ot & OT.OCG;
  const t = c.ot & OT.TCG;
  if (o && !t) return "OCG";
  if (t && !o) return "TCG";
  return null;
}

/** Formato di una banlist dedotto dal nome: "TCG", "OCG" o null (Rush, nessuna banlist...). */
export function banlistFormat(banlist) {
  if (banlist?.region) return banlist.region;
  const n = banlist?.name ?? "";
  if (/TCG|Traditional|Worlds|GOAT|Speed/i.test(n)) return "TCG";
  if (/OCG/i.test(n)) return "OCG";
  return null;
}

const baseCode = (code) => {
  const c = getCard(code);
  // Le versioni alternative (alias) contano come la stessa carta.
  return c?.alias && Math.abs(c.alias - code) < 20 ? c.alias : code;
};
/** Copertina del mazzo: la carta scelta (se è ancora nel mazzo), altrimenti la prima del Main (o dell'Extra) Deck. */
export function deckCover(deck) {
  const all = [...(deck?.main ?? []), ...(deck?.extra ?? []), ...(deck?.side ?? [])];
  if (deck?.cover && all.includes(deck.cover) && getCard(deck.cover)) return deck.cover;
  return deck?.main?.find((c) => getCard(c)) ?? deck?.extra?.find((c) => getCard(c)) ?? null;
}

/** Codice base di una stampa: gli artwork alternativi (alias vicino) sono la stessa carta. */
export const artBase = baseCode;

// Artwork della stessa carta: le stampe con lo stesso codice base (NON lo stesso nome: carte diverse possono avere
// lo stesso nome, es. le versioni di "Fallen of the White Dragon"). Indice costruito alla prima richiesta.
let variantIndex = null;
/** Tutti gli artwork della carta (il codice base per primo), solo carte ufficiali. */
export function artVariants(code) {
  if (!variantIndex) {
    variantIndex = new Map();
    for (const c of db.list) {
      if (c.source === 1 || c.source === 3) continue;
      const b = baseCode(c.code);
      if (!variantIndex.has(b)) variantIndex.set(b, []);
      variantIndex.get(b).push(c.code);
    }
    for (const list of variantIndex.values()) list.sort((a, b) => a - b);
  }
  const b = baseCode(code);
  const list = variantIndex.get(b) ?? [code];
  return [b, ...list.filter((c) => c !== b)];
}

/** Restituisce l'elenco dei problemi del mazzo (vuoto = valido). */
/**
 * Errori del mazzo con queste regole. noLimits: nessun limite di deck building (numero di carte, copie, banlist,
 * TCG/OCG, punti), per provare i mazzi del draft; restano i controlli sulle carte (sconosciute, token, Extra Deck).
 */
export function validateDeck(deck, banlist, { allowUnofficial = false, pointCap, noLimits = false } = {}) {
  const errors = [];
  if (noLimits) banlist = null;
  if (!noLimits) {
    if (deck.main.length < 40) errors.push(`Main Deck: ${deck.main.length}/40 cards minimum`);
    if (deck.main.length > 60) errors.push(`Main Deck: ${deck.main.length}/60 cards maximum`);
    if (deck.extra.length > 15) errors.push(`Extra Deck: ${deck.extra.length}/15 cards maximum`);
    if (deck.side.length > 15) errors.push(`Side Deck: ${deck.side.length}/15 cards maximum`);
  }
  const format = noLimits ? null : banlistFormat(banlist);
  const counts = new Map();
  for (const code of [...deck.main, ...deck.extra, ...deck.side]) {
    const c = getCard(code);
    if (!c) {
      errors.push(`Unknown card: ${code}`);
      continue;
    }
    if (c.type & TYPE.TOKEN || c.tokenLook) errors.push(`${c.name}: tokens cannot be in the deck`);
    if (!allowUnofficial && c.source === 1) errors.push(`${c.name}: unofficial card`);
    // Carte personalizzate (data/custom-cards.js): come quelle non ufficiali, solo se le regole lo permettono.
    if (!allowUnofficial && c.source === 3) errors.push(`${c.name}: custom card (allow unofficial cards in the rules)`);
    const region = cardRegion(c);
    if (format && region && region !== format) errors.push(`${c.name} is ${region}-only`);
    const banned = bannedType(banlist, c);
    if (banned) errors.push(`${c.name}: ${banned} Monsters are not allowed in ${banlist.name}`);
    const k = baseCode(code);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  for (const code of deck.main) if (isExtraDeckCard(getCard(code))) errors.push(`${getCard(code).name} belongs in the Extra Deck`);
  for (const code of deck.extra) if (getCard(code) && !isExtraDeckCard(getCard(code))) errors.push(`${getCard(code).name} is not an Extra Deck card`);
  for (const [code, n] of noLimits ? [] : counts) {
    const limit = Math.min(3, cardLimit(banlist, code));
    if (n > limit) errors.push(`${getCard(code)?.name}: ${n} copies (maximum ${limit})`);
  }
  const points = noLimits ? null : deckPoints(deck, banlist);
  const cap = pointCap ?? banlist?.cap;
  if (points != null && points > cap) errors.push(`${banlist.name}: ${points} points (maximum ${cap})`);
  return [...new Set(errors)];
}

export function sortDeckPart(codes) {
  const rank = (c) => (c.type & TYPE.MONSTER ? 0 : c.type & TYPE.SPELL ? 1 : 2);
  return [...codes].sort((a, b) => {
    const ca = getCard(a);
    const cb = getCard(b);
    if (!ca || !cb) return 0;
    return rank(ca) - rank(cb) || (ca.type & TYPE_ORDER) - (cb.type & TYPE_ORDER) || cb.level - ca.level || ca.name.localeCompare(cb.name);
  });
}
const TYPE_ORDER = TYPE.FUSION | TYPE.SYNCHRO | TYPE.XYZ | TYPE.LINK;
