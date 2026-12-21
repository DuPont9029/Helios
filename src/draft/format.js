// Formati di draft (Draft → editor): il pool curato dall'host e le sue regole, salvati nel browser.
// Una modalità decide come si usa il pool: l'Helios Bundle Draft (round 1 bundle, round 2 carte singole, vedi
// "Helios Bundle Draft — Implementation Guide.md") e i formati di "Draft Format Description.md" (Cube, Sealed,
// Rochester, Winston, Grid, Rotisserie), che usano solo le carte singole e i numeri di `settings`.
//
// Formato:
//   { id, name, mode, version, updated,
//     rarities: [{ id, name, color }]            dalla più bassa alla più alta; decide solo la scelta automatica allo
//                                                scadere del tempo e l'animazione quando si apre un pacchetto
//     bundles:  [{ id, name, rarity, tags, main: [codici], extra: [codici] }]   round 1
//     singles:  [{ id, code, rarity, tags }]                                    round 2
//     rules:    [{ id, round, kind: "apart" | "atLeast" | "atMost", a?, b?, tag?, n? }]  regole dei pacchetti
//     settings: { ... }                          solo nelle modalità diverse dal bundle: vedi MODE_SETTINGS }
// Negli oggetti scelti "round" dice il tipo dell'oggetto (1 = bundle, 2 = carta singola), non il round del draft: le
// modalità nuove hanno solo carte singole (round 2) e le loro regole dei pacchetti sono quelle del round 2.
import { getCard, isExtraDeckCard } from "../data/db.js";
import { mergeForSave, forgetItems, storeFailed } from "../data/sync-store.js";

const KEY = "ygoweb.drafts";
export const FORMAT_VERSION = 1;
export const PACK_SIZE = 15;
// Un bundle deve avere almeno tante carte del Main Deck (le carte dell'Extra Deck non contano).
export const BUNDLE_MIN_MAIN = 2;

/** Modalità di draft: l'editor e (più avanti) il tavolo si adattano alla modalità del formato. */
// players: [minimo, massimo] di posti al tavolo; rules: le regole dei pacchetti valgono; online: si gioca anche online.
export const DRAFT_MODES = [
  { id: "bundle", name: "H.B.D.", full: "Helios Bundle Draft", sub: "Helios Bundle Draft · round 1 bundles, round 2 single cards · 15 + 15 picks", available: true, players: [2, 12], rules: true, online: true },
  { id: "cube", name: "Cube Draft", sub: "Rounds of single-card packs passed around the table (left, right, left…)", available: true, players: [2, 12], rules: true },
  { id: "sealed", name: "Sealed", sub: "Open your packs and build a deck from what you get: no picks", available: true, players: [2, 12], rules: true },
  { id: "rochester", name: "Rochester Draft", sub: "One pack at a time, face-up for everyone, picked in snake order", available: true, players: [2, 12], rules: true },
  { id: "winston", name: "Winston Draft", sub: "Two players, face-down piles that grow until someone takes them", available: true, players: [2, 2] },
  { id: "grid", name: "Grid Draft", sub: "Two players, take a row or a column of a 3×3 grid", available: true, players: [2, 2] },
  { id: "rotisserie", name: "Rotisserie Draft", sub: "The whole pool face-up, picked one card at a time in snake order", available: true, players: [2, 12] },
];
export const modeOf = (id) => DRAFT_MODES.find((m) => m.id === id) ?? DRAFT_MODES[0];

/**
 * Numeri delle modalità nuove, scelti dal creatore del formato: [chiave, etichetta, minimo, massimo] e i default.
 * minMain / maxExtra: limiti del mazzo (il bundle usa DRAFT_DECK di runs.js: Main 30+, Extra al massimo 15).
 */
export const MODE_SETTINGS = {
  cube: { fields: [["rounds", "Rounds", 1, 6], ["packSize", "Cards per pack", 5, 30]], defaults: { rounds: 3, packSize: 15, minMain: 40, maxExtra: 15 } },
  sealed: { fields: [["packs", "Packs per player", 1, 12], ["packSize", "Cards per pack", 5, 30]], defaults: { packs: 6, packSize: 15, minMain: 30, maxExtra: 15 } },
  rochester: { fields: [["rounds", "Rounds (each player opens one pack per round)", 1, 6], ["packSize", "Cards per pack", 5, 30]], defaults: { rounds: 3, packSize: 15, minMain: 40, maxExtra: 15 } },
  winston: { fields: [["cards", "Cards in the draft", 15, 300], ["piles", "Piles", 2, 5]], defaults: { cards: 90, piles: 3, minMain: 40, maxExtra: 15 } },
  grid: { fields: [["grids", "Grids (9 cards each)", 2, 40]], defaults: { grids: 18, minMain: 40, maxExtra: 15 } },
  rotisserie: { fields: [["picks", "Picks per player", 5, 120]], defaults: { picks: 45, minMain: 40, maxExtra: 15 } },
};
export const DECK_FIELDS = [["minMain", "Main Deck: at least", 10, 60], ["maxExtra", "Extra Deck: at most", 0, 30]];

/** Numeri della modalità del formato (con i default per quelli che mancano); null per il bundle. */
export function modeSettings(f) {
  const m = MODE_SETTINGS[f?.mode];
  return m ? { ...m.defaults, ...(f.settings ?? {}) } : null;
}

/** Limiti del mazzo del formato: { minMain, maxExtra }. */
export function deckLimits(f) {
  const s = modeSettings(f);
  return s ? { minMain: s.minMain, maxExtra: s.maxExtra } : { minMain: 30, maxExtra: 15 };
}

/** Rarità di partenza di un formato nuovo (il creatore le cambia, aggiunge e toglie come vuole). */
export const DEFAULT_RARITIES = [
  { name: "Common", color: "#9aa3b2" },
  { name: "Rare", color: "#38c6ff" },
  { name: "Super Rare", color: "#b56cff" },
  { name: "Ultra Rare", color: "#ffc52e" },
  { name: "Secret Rare", color: "#ff5ac8" },
];

export const RULE_KINDS = {
  apart: "Never in the same pack",
  atLeast: "At least N items with a tag",
  atMost: "At most N items with a tag",
};

export const newId = () => Math.random().toString(36).slice(2, 10);

export function newFormat(mode = "bundle", name = "New Draft") {
  return {
    id: newId(),
    name,
    mode,
    version: FORMAT_VERSION,
    updated: Date.now(),
    rarities: DEFAULT_RARITIES.map((r) => ({ id: newId(), ...r })),
    bundles: [],
    singles: [],
    rules: [],
    ...(MODE_SETTINGS[mode] ? { settings: { ...MODE_SETTINGS[mode].defaults } } : {}),
  };
}

export const newBundle = (rarity = null) => ({ id: newId(), name: "New bundle", rarity, tags: [], main: [], extra: [] });
export const newSingle = (code, rarity = null) => ({ id: newId(), code, rarity, tags: [] });

// ---------------------------------------------------------------- salvataggio

export function loadFormats() {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(list) ? list.map(cleanFormat).filter(Boolean) : [];
  } catch {
    return [];
  }
}

const storedFormats = () => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

/**
 * Salva i cube; quelli già salvati che mancano restano (si cancella con deleteFormat). Se non riesce il giocatore è
 * avvisato e l'errore passa a chi chiama, che così non dice "salvato".
 */
export const saveFormats = (list) => orWarn(() => mergeForSave("cube", storedFormats(), list, writeFormatsRaw));
function orWarn(fn) {
  try {
    fn();
  } catch (e) {
    storeFailed("draft format", e);
    throw e;
  }
}

/** Scrive i cube così come sono (ripristino dal backup del profilo). */
export function writeFormatsRaw(list) {
  localStorage.setItem(KEY, JSON.stringify(list));
}

/** Salva (o aggiunge) un formato. */
export function storeFormat(f) {
  const list = loadFormats();
  const i = list.findIndex((x) => x.id === f.id);
  const copy = { ...structuredClone(f), updated: Date.now() };
  if (i >= 0) list[i] = copy;
  else list.unshift(copy);
  saveFormats(list);
  return copy;
}

export function deleteFormat(id) {
  orWarn(() => writeFormatsRaw(storedFormats().filter((f) => f.id !== id)));
  forgetItems("cube", [id]);
}

// ---------------------------------------------------------------- import / export

const FILE_TYPE = "helios-draft";
const IMPORT_MAX = 20_000_000; // caratteri: molto oltre lo spazio del browser (~5 MB)

export function exportFormat(f) {
  return JSON.stringify({ type: FILE_TYPE, version: FORMAT_VERSION, format: f }, null, 1);
}

/** Legge un file esportato: un formato pulito con un id nuovo (non sovrascrive quello da cui è stato esportato). */
export function importFormat(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("not a draft file (invalid JSON)");
  }
  if (data?.type !== FILE_TYPE || !data.format) throw new Error("not a Helios draft file");
  if (data.version > FORMAT_VERSION) throw new Error("made with a newer version of Helios");
  if (text.length > IMPORT_MAX) throw new Error("the file is too large");
  const f = cleanFormat(data.format);
  if (!f) throw new Error("the draft file is damaged");
  if (f.bundles.length + f.singles.length > 50_000) throw new Error("too many cards or bundles");
  return { ...f, id: newId() };
}

// Normalizza un formato letto da fuori (file, localStorage, rete): solo i campi noti, con i tipi giusti.
const str = (v, max = 80) => (typeof v === "string" ? v.slice(0, max) : "");
// Le quantità non si tagliano mai: i cube del giocatore passano di qui a ogni lettura e perderebbero carte in silenzio.
// I file importati troppo grandi si rifiutano (importFormat).
const codes = (v) => (Array.isArray(v) ? v.filter((c) => Number.isInteger(c) && c > 0) : []);
const TAG_MAX = 200;
const tags = (v) => (Array.isArray(v) ? [...new Set(v.map((t) => str(t, TAG_MAX).trim()).filter(Boolean))] : []);
const colorOk = (c) => (/^#[0-9a-f]{6}$/i.test(c) ? c : "#9aa3b2");

export function cleanFormat(f) {
  if (!f || typeof f !== "object") return null;
  const rarities = (Array.isArray(f.rarities) ? f.rarities : [])
    .filter((r) => r && typeof r.id === "string")
    .map((r) => ({ id: str(r.id, 20), name: str(r.name, 40) || "Rarity", color: colorOk(r.color) }));
  const known = new Set(rarities.map((r) => r.id));
  const rarity = (v) => (known.has(v) ? v : null);
  const bundles = (Array.isArray(f.bundles) ? f.bundles : []).map((b) => ({
    id: str(b?.id, 20) || newId(),
    name: str(b?.name, 60) || "Bundle",
    rarity: rarity(b?.rarity),
    tags: tags(b?.tags),
    main: codes(b?.main),
    extra: codes(b?.extra),
    // Copertina scelta tra le carte del bundle (null = la prima).
    cover: Number.isInteger(b?.cover) && [...codes(b?.main), ...codes(b?.extra)].includes(b.cover) ? b.cover : null,
  }));
  const singles = (Array.isArray(f.singles) ? f.singles : [])
    .filter((s) => Number.isInteger(s?.code) && s.code > 0)
    .map((s) => ({ id: str(s.id, 20) || newId(), code: s.code, rarity: rarity(s.rarity), tags: tags(s.tags) }));
  const rules = (Array.isArray(f.rules) ? f.rules : []).flatMap((r) => {
    if (!r || !RULE_KINDS[r.kind]) return [];
    const base = { id: str(r.id, 20) || newId(), round: r.round === 2 ? 2 : 1, kind: r.kind };
    if (r.kind === "apart") return [{ ...base, a: str(r.a, 20), b: str(r.b, 20) }];
    return [{ ...base, tag: str(r.tag, TAG_MAX).trim(), n: Math.max(0, Math.min(30, Math.round(+r.n) || 0)) }];
  });
  const mode = DRAFT_MODES.some((m) => m.id === f.mode) ? f.mode : "bundle";
  const settings = cleanSettings(mode, f.settings);
  // Versioni del cube: rev = versione attuale, history = versioni precedenti congelate, parent = da quale formato
  // (e versione) è stato fatto un fork. Il contenuto delle versioni passa dalla stessa pulizia.
  const content = (d) => {
    const c = d && typeof d === "object" ? cleanFormat({ ...d, id: "x", name: "x", mode, history: null, parent: null }) : null;
    return c ? { rarities: c.rarities, bundles: c.bundles, singles: c.singles, rules: c.rules, ...(c.settings ? { settings: c.settings } : {}) } : null;
  };
  const rev = Number.isInteger(f.rev) && f.rev > 0 ? f.rev : 1;
  const history = (Array.isArray(f.history) ? f.history : [])
    .slice(-50)
    .map((v) => ({ rev: Number.isInteger(v?.rev) ? v.rev : 0, at: Number.isFinite(v?.at) ? v.at : 0, data: content(v?.data) }))
    .filter((v) => v.data && v.rev > 0 && v.rev < rev);
  const parent = f.parent && typeof f.parent === "object" ? { id: str(f.parent.id, 20), name: str(f.parent.name, 60), rev: Number.isInteger(f.parent.rev) ? f.parent.rev : 1, data: content(f.parent.data) } : null;
  return {
    id: str(f.id, 20) || newId(),
    name: str(f.name, 60) || "Draft",
    mode,
    version: FORMAT_VERSION,
    updated: Number.isFinite(f.updated) ? f.updated : Date.now(),
    rev,
    ...(history.length ? { history } : {}),
    ...(parent ? { parent } : {}),
    rarities,
    bundles,
    singles,
    rules,
    ...(settings ? { settings } : {}),
  };
}

/** Numeri della modalità: interi nei limiti di MODE_SETTINGS e DECK_FIELDS (null per il bundle). */
function cleanSettings(mode, v) {
  const m = MODE_SETTINGS[mode];
  if (!m) return null;
  const src = v && typeof v === "object" ? v : {};
  const out = {};
  for (const [key, , min, max] of [...m.fields, ...DECK_FIELDS]) {
    const n = Math.round(+src[key]);
    out[key] = Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : m.defaults[key];
  }
  return out;
}

// ---------------------------------------------------------------- versioni e fork

/** Contenuto di una versione del cube (senza nome, id e storia). */
export const formatContent = (f) => ({ rarities: f.rarities, bundles: f.bundles, singles: f.singles, rules: f.rules, ...(f.settings ? { settings: f.settings } : {}) });

/**
 * Impronta del contenuto (16 cifre esadecimali): identifica una versione precisa del cube, anche tra computer diversi
 * (le statistiche globali sono per impronta). Due hash FNV-1a a 32 bit sullo stesso testo canonico.
 */
export function formatHash(f) {
  const c = formatContent(f);
  const text = JSON.stringify({
    r: c.rarities.map((r) => r.id),
    b: c.bundles.map((b) => [b.id, b.rarity, [...b.main].sort(), [...b.extra].sort()]),
    s: c.singles.map((x) => [x.id, x.code, x.rarity]),
    // Solo le modalità nuove hanno i numeri: le impronte dei formati bundle restano quelle di prima.
    ...(c.settings ? { m: [f.mode, c.settings] } : {}),
  });
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 16777619) >>> 0;
    h2 = Math.imul(h2 ^ ch, 2246822519) >>> 0;
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
}

/** Formato da mandare ai giocatori o salvare in un draft: senza le versioni precedenti né il contenuto del genitore. */
export function draftFormat(f) {
  const { history, parent, ...rest } = f;
  return { ...rest, rev: f.rev ?? 1, hash: formatHash(f), ...(parent ? { parent: { id: parent.id, name: parent.name, rev: parent.rev } } : {}) };
}

/** Nuova versione: la versione attuale si congela nella storia e si continua a modificare la successiva. */
export function newVersion(f) {
  f.history = [...(f.history ?? []), { rev: f.rev ?? 1, at: Date.now(), data: structuredClone(formatContent(f)) }].slice(-50);
  f.rev = (f.rev ?? 1) + 1;
  return f;
}

/** Fork: un formato separato con lo stesso contenuto, che ricorda da quale formato e versione viene. */
export function forkFormat(f) {
  const content = structuredClone(formatContent(f));
  return {
    ...structuredClone(content),
    id: newId(),
    name: `${f.name} (fork)`.slice(0, 60),
    mode: f.mode,
    version: FORMAT_VERSION,
    updated: Date.now(),
    rev: 1,
    parent: { id: f.id, name: f.name, rev: f.rev ?? 1, data: content },
  };
}

/**
 * Cambiamenti tra due versioni (contenuti): bundle aggiunti, tolti e modificati (carte, rarità, nome), carte singole
 * aggiunte, tolte o con un'altra rarità, rarità aggiunte o tolte, regole dei pacchetti cambiate.
 */
export function formatDiff(a, b) {
  const rName = (c, id) => c.rarities.find((r) => r.id === id)?.name ?? "No rarity";
  const multi = (codes) => {
    const m = new Map();
    for (const x of codes) m.set(x, (m.get(x) ?? 0) + 1);
    return m;
  };
  const minus = (x, y) => {
    const out = [];
    const my = multi(y);
    for (const [k, n] of multi(x)) for (let i = 0; i < n - (my.get(k) ?? 0); i++) out.push(k);
    return out;
  };
  const oldB = new Map(a.bundles.map((x) => [x.id, x]));
  const newB = new Map(b.bundles.map((x) => [x.id, x]));
  const bundles = {
    added: b.bundles.filter((x) => !oldB.has(x.id)),
    removed: a.bundles.filter((x) => !newB.has(x.id)),
    changed: b.bundles.flatMap((x) => {
      const o = oldB.get(x.id);
      if (!o) return [];
      const cardsIn = minus([...x.main, ...x.extra], [...o.main, ...o.extra]);
      const cardsOut = minus([...o.main, ...o.extra], [...x.main, ...x.extra]);
      const rarity = rName(a, o.rarity) !== rName(b, x.rarity) ? [rName(a, o.rarity), rName(b, x.rarity)] : null;
      const renamed = o.name !== x.name ? o.name : null;
      return cardsIn.length || cardsOut.length || rarity || renamed ? [{ bundle: x, cardsIn, cardsOut, rarity, renamed }] : [];
    }),
  };
  // Carte singole: per codice (con le copie); rarità cambiata = la stessa carta ora in un'altra rarità.
  const sAdded = minus(b.singles.map((x) => x.code), a.singles.map((x) => x.code));
  const sRemoved = minus(a.singles.map((x) => x.code), b.singles.map((x) => x.code));
  const rarityOfCode = (c, code) => c.singles.filter((x) => x.code === code).map((x) => rName(c, x.rarity)).sort().join(", ");
  const both = [...new Set(b.singles.map((x) => x.code))].filter((code) => a.singles.some((x) => x.code === code));
  const sRarity = both.flatMap((code) => {
    const from = rarityOfCode(a, code);
    const to = rarityOfCode(b, code);
    return from !== to ? [{ code, from, to }] : [];
  });
  const rarities = {
    added: b.rarities.filter((r) => !a.rarities.some((x) => x.id === r.id)).map((r) => r.name),
    removed: a.rarities.filter((r) => !b.rarities.some((x) => x.id === r.id)).map((r) => r.name),
  };
  const rulesChanged = JSON.stringify(a.rules) !== JSON.stringify(b.rules);
  const settingsChanged = JSON.stringify(a.settings ?? null) !== JSON.stringify(b.settings ?? null);
  const empty = !bundles.added.length && !bundles.removed.length && !bundles.changed.length && !sAdded.length && !sRemoved.length && !sRarity.length && !rarities.added.length && !rarities.removed.length && !rulesChanged && !settingsChanged;
  return { bundles, singles: { added: sAdded, removed: sRemoved, rarity: sRarity }, rarities, rulesChanged, settingsChanged, empty };
}

// ---------------------------------------------------------------- oggetti dei due round

/** Oggetti del round (1 = bundle, 2 = singole): { id, rarity, tags, label, codes }. */
export function roundItems(f, round) {
  return round === 1
    ? f.bundles.map((b) => ({ id: b.id, rarity: b.rarity, tags: b.tags, label: b.name, codes: [...b.main, ...b.extra], cover: bundleCover(b), item: b }))
    : f.singles.map((s) => ({ id: s.id, rarity: s.rarity, tags: s.tags, label: getCard(s.code)?.name ?? `#${s.code}`, codes: [s.code], item: s }));
}

/** Copertina del bundle: la carta scelta dal creatore, altrimenti la prima (Main Deck, poi Extra Deck). */
export function bundleCover(b) {
  const all = [...(b.main ?? []), ...(b.extra ?? [])];
  return b.cover && all.includes(b.cover) ? b.cover : all[0] ?? null;
}

/** Posizione della rarità (più alta = più rara); senza rarità -1, sotto tutte le altre. */
export const rarityRank = (f, id) => f.rarities.findIndex((r) => r.id === id);
export const rarityOf = (f, id) => f.rarities.find((r) => r.id === id) ?? null;

/** Tutti i tag usati nel formato (per i suggerimenti). */
export function allTags(f) {
  return [...new Set([...f.bundles, ...f.singles].flatMap((x) => x.tags))].sort((a, b) => a.localeCompare(b));
}

/** Carte del bundle nella parte sbagliata (un mostro dell'Extra Deck nel Main o viceversa). */
export function misplaced(b) {
  return [...b.main.filter((c) => isExtraDeckCard(getCard(c))), ...b.extra.filter((c) => getCard(c) && !isExtraDeckCard(getCard(c)))];
}
