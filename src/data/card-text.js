// Lettura del testo inglese delle carte per Card Tools (come ygo-decklab: per schemi, non simulando il duello).
// Codice puro (niente DOM né db.js): lo usano gli strumenti in src/ui/card-tools/ e si prova da Node.
//  - effetti: il testo diviso in frasi, con dove si attiva ogni effetto (mano, campo, GY, attivazione di Magie/Trappole);
//  - azioni: "add / Special Summon / send / Set … from your Deck …" con il requisito della carta presa;
//  - requisiti: "Level 4 or lower Warrior monster", "LIGHT or DARK Synchro Monsters", "1 "X" Spell/Trap"… letti in
//    vincoli (nome, archetipo, "che menziona", Livello, ATK/DEF, Attributo, Tipo, tipo di carta) che si controllano su
//    una carta; quello che non si riesce a leggere rende il requisito "conditional" (da leggere sulla carta);
//  - materiali Fusion (Super Polymerization) e restrizioni ("you cannot Special Summon, except …").
import { TYPE, ATTRIBUTES, RACES } from "../core/constants.js";

// ------------------------------------------------------------------ indice

/** Indice di nomi e archetipi: buildIndex(db.list, db.strings.setname). */
export function buildIndex(list, setnames = {}) {
  const byName = new Map();
  for (const c of list) {
    const k = c.name.toLowerCase();
    const cur = byName.get(k);
    // il codice base (non gli artwork alternativi), ufficiale prima
    if (!cur || (cur.alias && !c.alias) || (cur.source !== 0 && c.source === 0)) byName.set(k, c);
  }
  const sets = new Map();
  for (const [code, raw] of Object.entries(setnames ?? {})) {
    for (const name of String(raw).split("|")) {
      const k = name.trim().toLowerCase();
      if (k && !sets.has(k)) sets.set(k, +code);
    }
  }
  const byCode = new Map(list.map((c) => [c.code, c]));
  const known = new Set(sets.values());
  const guessed = new Map();
  // Archetipi recenti senza nome nelle stringhe di EDOPro (es. "Elfnote"): il setcode più comune tra le carte che
  // hanno quel nome nel loro (almeno 2), altrimenti null (si controllerà il nome delle carte).
  const guessSet = (raw) => {
    const k = raw.toLowerCase();
    if (guessed.has(k)) return guessed.get(k);
    const count = new Map();
    for (const c of list) {
      if (!c.name.toLowerCase().includes(k)) continue;
      for (const x of c.setcodes) if (!known.has(x)) count.set(x, (count.get(x) ?? 0) + 1);
    }
    const best = [...count].sort((a, b) => b[1] - a[1])[0];
    const set = best && best[1] >= 2 ? best[0] : null;
    guessed.set(k, set);
    return set;
  };
  return { byName, byCode, sets, list, guessSet };
}

/** Un setcode di una carta appartiene all'archetipo s (anche i sotto-archetipi: 0x1048 è anche 0x48). */
export const inSet = (x, s) => (x & 0xfff) === (s & 0xfff) && (x & s & 0xf000) === (s & 0xf000);

// ------------------------------------------------------------------ testo ed effetti

/** Testo pulito: senza le note "* The above text is unofficial…", con il testo Pendulum separato. */
export function cardText(c) {
  let t = String(c?.desc ?? "").replace(/\r/g, "");
  t = t.split("\n").filter((l) => !/^\s*\*\s/.test(l)).join("\n").trim();
  const m = t.match(/\[\s*Pendulum Effect\s*\]\s*\n([\s\S]*?)\n-{5,}\s*\n\[\s*(?:Monster Effect|Flavor Text)\s*\]\s*\n?([\s\S]*)$/i);
  return m ? { pend: m[1].trim(), main: m[2].trim() } : { pend: null, main: t };
}

/** Frasi di un testo: si divide a ". " fuori dalle virgolette (non dopo un'iniziale come "D.D."), e a capo. */
export function sentences(text) {
  const out = [];
  for (const line of String(text ?? "").split("\n")) {
    let cur = "";
    let q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      cur += ch;
      if (ch === '"') q = !q;
      if (ch === "." && !q && line[i + 1] === " " && /[A-Z●("]/.test(line[i + 2] ?? "") && !/(^|[\s"(.])[A-Z]\.$/.test(cur.slice(-3))) {
        out.push(cur.trim());
        cur = "";
      }
    }
    if (cur.trim()) out.push(cur.trim());
  }
  return out.filter(Boolean);
}

const isST = (c) => (c.type & (TYPE.SPELL | TYPE.TRAP)) !== 0;
const HOPT = /^You can only (use|activate|Special Summon|control|apply)\b/i;

/**
 * Effetti di una carta: [{ text, where, activated }]. where: "hand" | "field" | "gy" | "banished" | "pzone" |
 * "activation" (l'attivazione di una Magia/Trappola) | "materials" (la riga dei materiali). activated: effetto che si
 * attiva (con ":" o ";"), non continuo.
 */
export function effects(c) {
  const { pend, main } = cardText(c);
  const out = [];
  const extra = (c.type & (TYPE.FUSION | TYPE.SYNCHRO | TYPE.XYZ | TYPE.LINK)) !== 0;
  const add = (text, section) => {
    let listing = false; // "includes any of these effects:" seguito dall'elenco ● (Ash Blossom, Ghost Belle): non sono azioni
    sentences(text).forEach((s, i) => {
      if (HOPT.test(s)) return;
      if (/^●/.test(s) && listing) return;
      if (!/^●/.test(s)) listing = /\bany of these effects\b|\bincludes? (?:an|any) effects? that\b/i.test(s);
      // Prima riga di un mostro dell'Extra Deck (o di un Rituale con i materiali): i materiali, non un effetto.
      if (section === "main" && i === 0 && extra && !/[:;]/.test(s) && !/\bcannot\b|\bmust\b/i.test(s)) return out.push({ text: s, where: "materials", activated: false });
      const activated = /[:;]/.test(s) || /\(Quick Effect\)/i.test(s);
      let where;
      if (section === "pend") where = "pzone";
      else if (/\bthis card is banished\b|\bthis banished card\b|\bthis card is in your banishment\b/i.test(s)) where = "banished";
      else if (/\bthis card (is|was) (sent|in)\b[^.:;]*\b(GY|Graveyard)\b|\bthis card in your (GY|Graveyard)\b|\bbanish this card from (your|the) (GY|Graveyard)\b|\bthis card from your (GY|Graveyard)\b|\bshuffle this card from your (GY|Graveyard)\b|\bIf this card is in your (GY|Graveyard)\b/i.test(s)) where = "gy";
      else if (/\bdiscard this card\b|\breveal this card in your hand\b|\bthis card in your hand\b|\bthis card is in your hand\b|\bsend this card from your hand\b|\bSpecial Summon this card from your hand\b|\bthis card from your hand\b|\bbanish this card from your hand\b/i.test(s)) where = "hand";
      else if (isST(c)) where = (c.type & (TYPE.CONTINUOUS | TYPE.FIELD | TYPE.EQUIP)) && activated ? "field" : activated || !/^(While|As long as|Monsters? you control|Each|Your|All)\b/.test(s) ? "activation" : "field";
      else where = "field";
      out.push({ text: s, where, activated: where === "activation" ? true : activated });
    });
  };
  if (pend) add(pend, "pend");
  add(main, "main");
  return out;
}

// ------------------------------------------------------------------ requisiti

const NUM = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5 };
const ATTR_NAMES = new Map(ATTRIBUTES.map(([bit, n]) => [n, bit]));
// Tipi dal più lungo (es. "Beast-Warrior" prima di "Beast", "Winged Beast" prima di "Beast")
const RACE_LIST = RACES.map(([bit, n]) => [n, bit]).sort((a, b) => b[0].length - a[0].length);
const MTYPES = [
  ["Normal", TYPE.NORMAL], ["Effect", TYPE.EFFECT], ["Ritual", TYPE.RITUAL], ["Fusion", TYPE.FUSION], ["Synchro", TYPE.SYNCHRO],
  ["Xyz", TYPE.XYZ], ["Link", TYPE.LINK], ["Pendulum", TYPE.PENDULUM], ["Tuner", TYPE.TUNER], ["Gemini", TYPE.GEMINI],
  ["Spirit", TYPE.SPIRIT], ["Union", TYPE.UNION], ["Toon", TYPE.TOON], ["Flip", TYPE.FLIP],
];
const STKINDS = [["Quick-Play", TYPE.QUICKPLAY], ["Continuous", TYPE.CONTINUOUS], ["Field", TYPE.FIELD], ["Equip", TYPE.EQUIP], ["Ritual", TYPE.RITUAL], ["Counter", TYPE.COUNTER]];
// Requisiti che dipendono dal duello: non si possono controllare sulla carta.
const CONDITIONAL = /\bsame (Level|Type|Attribute|name|original|ATK|DEF|Rank|column)\b|\bwhose\b|\bequal to\b|\bless than or equal\b|\bgreater than or equal\b|\bthe number of\b|\bdeclared\b|\bdestroyed\b|\bthat (monster|card|target)\b|\bthose\b|\bthe (sent|banished|revealed|Tributed|chosen|returned|discarded)\b|\bdifferent (name|Type|Attribute|Level)\b|\bmentioned on\b|\bwith a different\b|\bas the\b|\bthan (that|the)\b|\bit\b(?! mentions)|\bits\b/i;

/**
 * Requisito di un'azione ("1 Level 4 or lower Warrior monster", "1 "Angelechy" Spell/Trap, except "X"").
 * @returns {{ any, kind, names, sets, mentions, attrs, races, mtypes, notTypes, stKinds, level, rank, link, atk, def,
 *   normalSummonable, except, conditional, unknown, text }}
 */
export function parseReq(phrase, idx, self = null) {
  let p = ` ${String(phrase ?? "").replace(/\s+/g, " ").trim()} `;
  const r = { text: phrase, kind: null, names: [], sets: [], mentions: [], attrs: 0, races: 0, mtypes: 0, notTypes: 0, stKinds: 0, level: null, rank: null, link: null, atk: null, def: null, normalSummonable: false, notNormalSummonable: false, notRaces: 0, nameHas: [], except: [], conditional: false, unknown: [] };
  const cut = (re, fn) => {
    p = p.replace(re, (...m) => {
      fn?.(...m);
      return " ";
    });
  };
  const nameOrSet = (raw, kindAfter) => {
    const k = raw.trim().toLowerCase();
    const card = idx.byName.get(k);
    const set = idx.sets.get(k);
    if (kindAfter && set != null) return r.sets.push(set);
    if (card) return r.names.push(card.code);
    if (set != null) return r.sets.push(set);
    const guess = idx.guessSet?.(raw);
    if (guess != null) return r.sets.push(guess);
    // nome sconosciuto (carta non ancora nel database, archetipo senza setcode): le carte con quel nome nel loro
    r.nameHas.push(k);
  };
  // eccezioni e "che menziona"
  cut(/,?\s*except (?:for )?((?:"[^"]+"(?:\s*(?:,|or|and)\s*)*)+)/gi, (_, list) => {
    for (const [, n] of list.matchAll(/"([^"]+)"/g)) {
      const c = idx.byName.get(n.toLowerCase());
      if (c) r.except.push(c.code);
    }
  });
  cut(/,?\s*except (?:this card|Tokens?)\b/gi);
  cut(/\b(?:that|which) (?:mentions?|lists?) ((?:"[^"]+"(?:\s*(?:,|or|and)\s*)*)+|it|this card)/gi, (_, what) => {
    if (/^(it|this card)$/i.test(what.trim())) {
      if (self) r.mentions.push(self.code);
      else r.conditional = true;
    } else for (const [, n] of what.matchAll(/"([^"]+)"/g)) {
      const c = idx.byName.get(n.toLowerCase());
      if (c) r.mentions.push(c.code);
      else r.unknown.push(`"${n}"`);
    }
  });
  cut(/\bthat can be Normal Summoned(?:\/Set)?\b/gi, () => (r.normalSummonable = true));
  cut(/\bthat cannot be Normal Summoned(?:\/Set)?\b/gi, () => (r.notNormalSummonable = true));
  cut(/\b(?:up to \d+ )?copies of\b/gi);
  // nomi tra virgolette, seguiti o no da un tipo di carta (archetipo)
  cut(/((?:"[^"]+"(?:\s*,\s*|\s*,?\s*(?:or|and\/or|and)\s+)?)+)(?=(\s+(?:monsters?|cards?|Spells?|Traps?|Spell\/Traps?|Monster Cards?|(?:Normal|Effect|Ritual|Fusion|Synchro|Xyz|Link|Pendulum|Tuner)\b|Field Spell|Continuous|Quick-Play|Equip))?)/g, (_, list, kind) => {
    for (const [, n] of list.matchAll(/"([^"]+)"/g)) nameOrSet(n, !!kind);
  });
  if (CONDITIONAL.test(p)) r.conditional = true;
  // Livello / Rango / Link
  const range = (min, max, eq) => ({ min, max, eq });
  cut(/\bLevel (\d+) or (?:lower|less)\b/gi, (_, n) => (r.level = range(0, +n)));
  cut(/\bLevel (\d+) or (?:higher|more)\b/gi, (_, n) => (r.level = range(+n, 99)));
  cut(/\bLevels? (\d+)(?:\s*(?:,|or|and)\s*(\d+))*(?:\s*(?:,|or|and)\s*(\d+))?\b/gi, (m) => (r.level = range(0, 99, [...m.matchAll(/\d+/g)].map((x) => +x[0]))));
  cut(/\bRank (\d+) or (?:lower|less)\b/gi, (_, n) => (r.rank = range(0, +n)));
  cut(/\bRank (\d+) or (?:higher|more)\b/gi, (_, n) => (r.rank = range(+n, 99)));
  cut(/\bRank (\d+)\b/gi, (_, n) => (r.rank = range(0, 99, [+n])));
  cut(/\bLink-(\d+) or (?:lower|less)\b/gi, (_, n) => (r.link = range(0, +n)));
  cut(/\bLink-(\d+) or (?:higher|more)\b/gi, (_, n) => (r.link = range(+n, 99)));
  cut(/\bLink-(\d+)\b/gi, (_, n) => (r.link = range(0, 99, [+n])));
  // ATK / DEF
  const stat = (which, v) => (which.toUpperCase() === "ATK" ? (r.atk = v) : (r.def = v));
  cut(/\bwith (?:an? )?(?:original )?(ATK|DEF) of (\d+) or (less|lower|more|higher)\b/gi, (_, w, n, d) => stat(w, /less|lower/i.test(d) ? range(-1, +n) : range(+n, 99999)));
  cut(/\b(?:with )?(\d+) or (less|lower|more|higher) (?:original )?(ATK|DEF)\b/gi, (_, n, d, w) => stat(w, /less|lower/i.test(d) ? range(-1, +n) : range(+n, 99999)));
  cut(/\b(?:with )?(\d+) (ATK|DEF)(?: and (\d+) (ATK|DEF))?\b/gi, (_, n, w, n2, w2) => {
    stat(w, range(0, 99999, [+n]));
    if (n2) stat(w2, range(0, 99999, [+n2]));
  });
  cut(/\b(?:with )?(ATK|DEF) (\d+)\b/gi, (_, w, n) => stat(w, range(0, 99999, [+n])));
  // Attributi (in maiuscolo nel testo)
  cut(/\b(EARTH|WATER|FIRE|WIND|LIGHT|DARK|DIVINE)\b/g, (_, a) => (r.attrs |= ATTR_NAMES.get(a)));
  // Tipi di mostro ("Spellcaster-Type", "Winged Beast", plurali); "non-Spellcaster" prima
  for (const [name, bit] of RACE_LIST) {
    const re = new RegExp(`\\bnon-${name.replace(/[-/]/g, "[-\\s]?")}(?:s|es)?(?:-Type)?(?![\\w-])`, "gi");
    cut(re, () => (r.notRaces |= bit));
  }
  for (const [name, bit] of RACE_LIST) {
    const re = new RegExp(`(?<![\\w-])${name.replace(/[-/]/g, "[-\\s]?")}(?:s|es)?(?:-Type)?(?![\\w-])`, "gi");
    cut(re, () => (r.races |= bit));
  }
  // Magie e Trappole
  cut(/\b(Normal|Quick-Play|Continuous|Field|Equip|Ritual|Counter)(?:\s*(?:,|or)\s*(Normal|Quick-Play|Continuous|Field|Equip|Ritual|Counter))*\s+(Spell\/Traps?|Spells?|Traps?)(?: Cards?)?\b/gi, (m, _a, _b, k) => {
    for (const [n, bit] of STKINDS) if (new RegExp(`\\b${n}\\b`, "i").test(m)) r.stKinds |= bit;
    if (/\bNormal\b/i.test(m)) r.stKinds |= 0x80000000; // "Normal Spell/Trap": senza sottotipo
    r.kind = /Spell\/Trap/i.test(k) ? "st" : /Spell/i.test(k) ? "spell" : "trap";
  });
  cut(/\bSpell\/Traps?(?: Cards?)?\b|\bSpells? or Traps?(?: Cards?)?\b/gi, () => (r.kind ??= "st"));
  cut(/\bSpells?(?: Cards?)?\b/gi, () => (r.kind ??= "spell"));
  cut(/\bTraps?(?: Cards?)?\b/gi, () => (r.kind ??= "trap"));
  // Tipi di carta dei mostri: "non-Effect", "non-Tuner", "Fusion, Synchro, Xyz, or Link Monster"
  cut(/\bnon-(Effect|Tuner|Ritual|Fusion|Synchro|Xyz|Link|Pendulum|Normal|Token)s?\b/gi, (_, t) => {
    const e = MTYPES.find(([n]) => n.toLowerCase() === t.toLowerCase());
    if (e) r.notTypes |= e[1];
    if (/token/i.test(t)) r.notTypes |= TYPE.TOKEN;
  });
  cut(/\b((?:(?:Normal|Effect|Ritual|Fusion|Synchro|Xyz|Link|Pendulum|Tuner|Gemini|Spirit|Union|Toon|Flip)(?:\s*,\s*|\s*,?\s*(?:or|and)\s+|\s+))+)(?=Monsters?\b|monsters?\b|Monster Cards?\b|$|\s*$)/g, (m) => {
    for (const [n, bit] of MTYPES) if (new RegExp(`\\b${n}\\b`).test(m)) r.mtypes |= bit;
    r.kind ??= "monster";
  });
  cut(/\bTuners?\b/g, () => {
    r.mtypes |= TYPE.TUNER;
    r.kind ??= "monster";
  });
  cut(/\b(?:monsters?|Monster Cards?|Monsters?)\b/g, () => (r.kind = r.kind && r.kind !== "monster" ? r.kind : "monster"));
  cut(/\bcards?\b/gi, () => (r.kind ??= "card"));
  // parole che non cambiano il requisito
  p = p.replace(/\b(up to|a|an|one|two|three|\d+|with|on the field|face-up|face-down|in Defense Position|in Attack Position|from|your|the|their|of|and\/or|and|or|that|this|card|other|total|in|to|you|control|controlled|by|it|its|is|are|be|any|each|either|player's|field|own|opponent's|opponent|Type|Attribute|Level|original|name|names|different|except|also|monsters)\b/gi, " ").replace(/[,.()'"/+-]/g, " ").trim();
  if (p) r.unknown.push(...p.split(/\s+/).filter((w) => w.length > 1));
  if (r.unknown.length) r.conditional = true;
  r.kind ??= r.attrs || r.races || r.mtypes || r.level || r.rank || r.link || r.atk || r.def ? "monster" : "card";
  return r;
}

/** Il requisito accetta qualunque mostro/carta/Magia/Trappola (Foolish Burial, Pot of Desires…). */
export function isGeneric(r) {
  return !r.conditional && !r.names.length && !r.sets.length && !r.mentions.length && !r.nameHas.length && !r.notNormalSummonable && !r.notRaces && !r.attrs && !r.races && !r.mtypes && !r.notTypes && !r.stKinds && !r.level && !r.rank && !r.link && !r.atk && !r.def && !r.normalSummonable;
}

/** Requisito per nome, archetipo o "che menziona" (accesso dedicato). */
export const isNamed = (r) => r.names.length > 0 || r.sets.length > 0 || r.mentions.length > 0 || r.nameHas.length > 0;

const inRange = (v, g) => !g || (g.eq ? g.eq.includes(v) : v >= g.min && v <= g.max);

/** La carta c soddisfa il requisito r? (i requisiti "conditional" si controllano solo nella parte leggibile) */
export function matchReq(c, r, mentionsOf = null) {
  if (!c) return false;
  const t = c.type;
  const monster = (t & TYPE.MONSTER) !== 0;
  if (r.kind === "monster" && !monster) return false;
  if (r.kind === "spell" && !(t & TYPE.SPELL)) return false;
  if (r.kind === "trap" && !(t & TYPE.TRAP)) return false;
  if (r.kind === "st" && !(t & (TYPE.SPELL | TYPE.TRAP))) return false;
  if (r.except.includes(c.code) || (c.alias && r.except.includes(c.alias))) return false;
  if (r.names.length && !r.names.includes(c.code) && !(c.alias && r.names.includes(c.alias))) {
    // un nome tra virgolette può anche essere un archetipo che la carta ha nel nome (es. "Dark Magician")
    if (!r.sets.length && !r.nameHas.length) return false;
  }
  if (r.sets.length && !(r.names.length && (r.names.includes(c.code) || r.names.includes(c.alias))) && !r.sets.some((s) => c.setcodes.some((x) => inSet(x, s)))) return false;
  if (r.nameHas.length && !r.nameHas.some((k) => c.name.toLowerCase().includes(k)) && !(r.names.length && (r.names.includes(c.code) || r.names.includes(c.alias)))) return false;
  if (r.mentions.length && !r.mentions.some((m) => (mentionsOf ? mentionsOf(c, m) : false))) return false;
  if (r.attrs && !(monster && c.attribute & r.attrs)) return false;
  if (r.races && !(monster && c.race & r.races)) return false;
  if (r.notRaces && (!monster || c.race & r.notRaces)) return false;
  if (r.mtypes) {
    if (!monster) return false;
    // "Normal Monster": i mostri Normali; "Effect Monster": quelli con effetto
    if (!(t & r.mtypes)) return false;
  }
  if (r.notTypes && t & r.notTypes) return false;
  if (r.notTypes & TYPE.EFFECT && !monster) return false;
  if (r.stKinds) {
    const sub = t & (TYPE.QUICKPLAY | TYPE.CONTINUOUS | TYPE.FIELD | TYPE.EQUIP | TYPE.RITUAL | TYPE.COUNTER);
    const okNormal = r.stKinds & 0x80000000 && !sub;
    if (!(sub & r.stKinds) && !okNormal) return false;
  }
  const xyz = (t & TYPE.XYZ) !== 0;
  const link = (t & TYPE.LINK) !== 0;
  if (r.level && (!monster || xyz || link || !inRange(c.level, r.level))) return false;
  if (r.rank && (!xyz || !inRange(c.level, r.rank))) return false;
  if (r.link && (!link || !inRange(c.level, r.link))) return false;
  if (r.atk && (!monster || !inRange(c.atk, r.atk))) return false;
  if (r.def && (!monster || link || !inRange(c.def, r.def))) return false;
  if (r.normalSummonable && (!monster || !canNormalSummon(c))) return false;
  if (r.notNormalSummonable && (!monster || canNormalSummon(c))) return false;
  return true;
}

/** Il testo della carta nomina il nome m tra virgolette (le carte "che menzionano" X). */
export function mentionsName(c, code, idx) {
  const name = idx.byCode.get(code)?.name;
  if (!name) return false;
  return c.code !== code && String(c.desc).includes(`"${name}"`);
}

// ------------------------------------------------------------------ evocazioni

/** Mostro che non si può Evocare Specialmente (o solo in un modo preciso): niente Evocazioni dal Deck per effetto. */
export function cannotSpecialFromDeck(c) {
  if (!(c.type & TYPE.MONSTER)) return true;
  if (c.type & TYPE.RITUAL) return true;
  const t = cardText(c).main;
  return /\bCannot be Special Summoned\b|\bMust (?:first )?be (?:Special |Ritual |Fusion |Synchro |Xyz |Link )?Summoned\b|\bcannot be Special Summoned except\b/i.test(t);
}
export function canNormalSummon(c) {
  if (!(c.type & TYPE.MONSTER) || c.type & (TYPE.FUSION | TYPE.SYNCHRO | TYPE.XYZ | TYPE.LINK | TYPE.RITUAL | TYPE.TOKEN)) return false;
  return !/\bCannot be Normal Summoned\b/i.test(cardText(c).main);
}

// ------------------------------------------------------------------ azioni

const LOCWORD = "(?:hand|Main Deck|Extra Deck|Deck|GY|Graveyard|banishment|banished (?:cards|monsters)|field|Pendulum Zone|Spell & Trap Zone)";
const LOC = `((?:(?:your|the|either player's|your opponent's|their|both)\\s+)?${LOCWORD}(?:\\s*(?:,|,?\\s*or|,?\\s*and\\/or|,?\\s*and)\\s*(?:(?:your|the|their)\\s+)?${LOCWORD})*)`;
const COUNT = "(?:up to\\s+)?(\\d+|a|an|one|two|three)\\s+";
const ACTION_RES = [
  ["add", new RegExp(`\\b(?:add|take)\\s+${COUNT}(.+?)\\s+from\\s+${LOC}\\b[^.;]*?\\b(?:to|into|and add it to|or add it to)\\b[^.;]*?\\bhand`, "gi")],
  ["add", new RegExp(`\\badd,\\s+from\\s+${LOC}\\s+to your hand,\\s+${COUNT}(.+?)(?=[,.;]|$)`, "gi"), "swap"],
  ["summon", new RegExp(`\\b(?:Special|Fusion|Synchro|Xyz|Link|Ritual) Summon\\s+${COUNT}(.+?)\\s+from\\s+${LOC}`, "gi")],
  ["send", new RegExp(`\\bsend\\s+${COUNT}(.+?)\\s+from\\s+${LOC}\\s+to\\s+the\\s+(?:GY|Graveyard)`, "gi")],
  ["set", new RegExp(`\\bSet\\s+${COUNT}(.+?)\\s+(?:directly\\s+)?from\\s+${LOC}`, "g")],
  ["set", new RegExp(`\\bplace\\s+${COUNT}(.+?)\\s+from\\s+${LOC}\\s+(?:face-up\\s+)?(?:in|on|to)\\b`, "gi")],
];
const TAIL_COND = /\(either\b|\bamong\b|\bthat (?:are|is|has|have|mentions?|lists?)\b|\bwith (?:that|the same|a different|different|its|their)\b|\bwhose\b|\bof the same\b|\bsame (?:Type|Attribute|Level|name|original)\b|\bequal to\b|\bless than\b|\bhigher than\b|\blower than\b/i;
const locsOf = (s) => {
  const out = new Set();
  if (/\bExtra Deck\b/i.test(s)) out.add("extra");
  if (/\b(?<!Extra )(?:Main )?Deck\b/i.test(s.replace(/Extra Deck/gi, ""))) out.add("deck");
  if (/\bhand\b/i.test(s)) out.add("hand");
  if (/\b(GY|Graveyard)\b/i.test(s)) out.add("gy");
  if (/\bbanish/i.test(s)) out.add("banished");
  if (/\bfield\b|\bZone\b/i.test(s)) out.add("field");
  return out;
};

/**
 * Azioni di un effetto che prendono carte da una zona: [{ action, count, req, from: Set, phrase, self }].
 * self: l'azione riguarda la carta stessa ("Special Summon this card").
 */
export function actions(text, idx, card = null) {
  const out = [];
  for (const [action, re, order] of ACTION_RES) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      const [count, phrase, loc] = order === "swap" ? [m[2], m[3], m[1]] : [m[1], m[2], m[3]];
      const from = locsOf(loc);
      if (!from.size) continue;
      // il Deck dell'avversario non dà accesso alle proprie carte
      if (/\b(their|opponent's)\b/i.test(loc) && !/\byour\b(?! opponent)/i.test(loc)) continue;
      const req = parseReq(phrase, idx, card);
      // condizioni scritte dopo la zona: "from your Deck, with the same Type as that monster", "(either a …)"
      const after = (m[0].slice(m[0].indexOf(loc) + loc.length) + text.slice(m.index + m[0].length).split(/[.;]/)[0].slice(0, 120))
        .split(/,?\s*\b(?:but|also|then|and if you do|and you cannot|you cannot|for the rest)\b/i)[0];
      if (TAIL_COND.test(after)) req.conditional = true;
      out.push({ action, count: NUM[String(count).toLowerCase()] ?? (+count || 1), req, from, phrase: m[0], summonKind: action === "summon" ? (m[0].match(/^(\w+)/)?.[1] ?? "Special") : null });
    }
  }
  // Evocazioni di "questa carta" (Nibiru, le hand trap che si evocano da sole…)
  for (const m of text.matchAll(/\bSpecial Summon (?:both )?this card\b(?:\s+from\s+((?:your\s+)?(?:hand|GY|Graveyard|Deck|banishment)(?:\s*(?:,|or|and)\s*(?:your\s+)?(?:hand|GY|Graveyard|Deck|banishment))*))?/gi)) {
    out.push({ action: "summon", count: 1, req: null, from: m[1] ? locsOf(m[1]) : new Set(["self"]), phrase: m[0], self: true, summonKind: "Special" });
  }
  return out;
}

// ------------------------------------------------------------------ materiali Fusion (Super Polymerization)

/**
 * Materiali di un mostro Fusion letti dalla prima riga: { terms: [{ count, plus, req }], same: [...], different: [...],
 * generic, onField, reason }. generic: nessun nome né archetipo; onField: i materiali possono stare sul campo
 * (Super Polymerization li prende solo da lì).
 */
export function fusionMaterials(c, idx) {
  const first = cardText(c).main.split("\n")[0].trim();
  const res = { line: first, terms: [], same: [], different: [], generic: true, onField: true, readable: true, reason: "" };
  if (/\bMust be Special Summoned\b|\bCannot be Fusion Summoned\b|\(You do not use\b/i.test(cardText(c).main)) {
    res.generic = false;
    res.reason = "Cannot be Fusion Summoned with Super Polymerization (Contact Fusion or special Summon)";
    return res;
  }
  if (/"/.test(first)) {
    res.generic = false;
    res.reason = "Named Material";
    return res;
  }
  if (/\bin (?:your|the|your opponent's|either) (?:hand|GY|Graveyard|Deck)\b|\bfrom (?:your|the) (?:hand|GY|Graveyard|Deck)\b|\bin your hand\b/i.test(first)) {
    res.onField = false;
    res.reason = "Materials outside the field";
  }
  const m = materialTerms(c, idx);
  Object.assign(res, { terms: m.terms, same: m.same, different: m.different, readable: m.readable });
  if (m.terms.some((t) => t.req && isNamed(t.req))) res.generic = false;
  return res;
}

/**
 * Materiali di un mostro dell'Extra Deck letti dalla prima riga ("1 Tuner + 1+ non-Tuner monsters",
 * "2 Level 4 monsters", ""Elemental HERO Avian" + "Elemental HERO Burstinatrix""): { line, terms: [{ count, plus, req,
 * text }], same, different, readable }. same/different: vincoli tra i Materiali ("with the same Attribute").
 */
export function materialTerms(c, idx) {
  const first = cardText(c).main.split("\n")[0].trim();
  const res = { line: first, terms: [], same: [], different: [], readable: true };
  let line = first;
  // vincoli tra i materiali: "with the same Attribute but different Types", "with different names"
  const grab = (word) => (word.match(/Attribute/i) ? "attribute" : word.match(/Type/i) ? "race" : word.match(/Level/i) ? "level" : word.match(/name/i) ? "name" : null);
  line = line.replace(/,?\s*with (?:the )?same ((?:Type|Attribute|Level)(?:\s*(?:and|,)\s*(?:Type|Attribute|Level))*)(?:,?\s*but different ((?:Types?|Attributes?|names?|Levels?)(?:\s*(?:and|,)\s*(?:Types?|Attributes?|names?|Levels?))*))?/gi, (_, same, diff) => {
    for (const w of same.split(/\s*(?:and|,)\s*/)) res.same.push(grab(w));
    if (diff) for (const w of diff.split(/\s*(?:and|,)\s*/)) res.different.push(grab(w));
    return "";
  });
  line = line.replace(/,?\s*with different ((?:Types?|Attributes?|names?|Levels?)(?:\s*(?:and|,)\s*(?:Types?|Attributes?|names?|Levels?))*)/gi, (_, diff) => {
    for (const w of diff.split(/\s*(?:and|,)\s*/)) res.different.push(grab(w));
    return "";
  });
  line = line.replace(/,?\s*except Tokens?/gi, "").replace(/\s+on the field\b/gi, "");
  res.same = res.same.filter(Boolean);
  res.different = res.different.filter(Boolean);
  // "2+ monsters, including a DARK monster": un termine per quello richiesto, il resto mostri qualunque
  const inc = line.match(/^(\d+)(\+)?\s+(?:monsters?|Effect Monsters?)\s*,?\s+including (?:a|an|1) (.+)$/i);
  if (inc) {
    const rest = +inc[1] - 1;
    line = `1 ${inc[3]}${rest > 0 || inc[2] ? ` + ${Math.max(rest, 1)}${inc[2] ? "+" : ""} monsters` : ""}`;
    if (!rest && inc[2]) line = line.replace(/\+ 1\+ monsters$/, "+ 0+ monsters");
  }
  for (const raw of line.split(/\s+\+\s+/)) {
    const m = raw.trim().match(/^(\d+)(\+)?\s+(.+)$/) ?? (/^"[^"]+"$/.test(raw.trim()) ? [raw, "1", "", raw.trim()] : null);
    if (!m) {
      res.readable = false;
      res.terms.push({ count: 1, plus: false, req: null, text: raw.trim() });
      continue;
    }
    const req = parseReq(m[3], idx);
    if (req.conditional) res.readable = false;
    res.terms.push({ count: +m[1], plus: !!m[2], req, text: raw.trim() });
  }
  if (!res.terms.length) res.readable = false;
  return res;
}

// ------------------------------------------------------------------ restrizioni

const DURATION = [
  [/\bfor the rest of (?:this|the) Duel\b|\bfor the rest of the Duel\b/i, "duel", "Rest of the Duel"],
  [/\buntil the end of (?:your|the) next turn\b|\buntil your next turn\b/i, "next", "Until the next turn"],
  [/\bthe turn you (?:activate|use|Special Summon|Normal Summon)\b|\bthe turn (?:this card|it) is\b|\bduring the turn you\b/i, "turn", "Whole turn (also before the activation)"],
  [/\bfor the rest of (?:this|the) turn\b|\buntil the end of (?:this|the) turn\b/i, "rest", "Rest of the turn"],
  [/\bwhile (?:this card|you control|it) is\b|\bas long as\b|\bwhile you control\b|\bwhile this (?:card|[\w ]+ monster) is\b/i, "play", "While the card applies"],
];

/**
 * Restrizioni che una carta mette a chi la gioca: [{ what, from, scope, invert, duration, durationLabel, text,
 * readable, dominus, both }]. what: "special" | "extra" | "normal" | "summon" | "pendulum" | "kind" (Fusion/Synchro/…, in
 * kind) | "count" | "activate" | "search" | "battle" | "attack" | "direct" | "set" | "other" (da leggere sulla carta).
 * scope: requisito delle carte permesse ("except …"), o con invert quello delle carte bloccate ("the effects of LIGHT
 * monsters"). Restano fuori i limiti di una volta per turno e i blocchi su un solo nome di carta.
 */
/** Versione del parser delle restrizioni: un data/restrictions.json fatto con un'altra versione si ignora. */
export const RESTRICTIONS_VERSION = 2;

export function restrictions(c, idx) {
  const out = [];
  const text = cardText(c);
  const all = [text.pend, text.main].filter(Boolean).join("\n");
  for (const s of sentences(all)) {
    const parts = s.split(/(?=\b(?:also|and),?\s+(?:for the rest of|you cannot|until)\b)|(?<=;)\s*/i);
    for (const part0 of parts) {
      // "neither player can …" vale come "you cannot …" per entrambi i giocatori
      const both = /\bneither player can\b|\beither player's\b|\bboth players?\b/i.test(part0);
      const part = part0.trim().replace(/\bneither player can\b/gi, "you cannot");
      // forme passive: "cards cannot be added from either player's Main Deck to the hand" (Droll & Lock Bird),
      // "your monsters cannot attack directly" (S:P Little Knight)
      const searchLock = /\bcards? cannot be added from (?:either player's|your|the) (?:Main )?Deck to the hand\b|\byou cannot add cards from the (?:Main )?Deck to their hand\b/i.test(part);
      const directLock = /\byour monsters cannot attack directly\b/i.test(part);
      // "Other monsters you control cannot declare an attack", "Your monsters cannot attack the turn you activate…"
      const attackLock = !directLock && /\b(?:other |your |non-[\w-]+ )?monsters(?: you control)? cannot (?:declare an )?attack\b|\byou can only (?:declare (?:an )?attacks?|attack) with\b/i.test(part);
      if (!searchLock && !directLock && !attackLock && !/\byou cannot\b|\byou can only (?:Special Summon|Normal Summon|attack|activate|declare|conduct)\b/i.test(part)) continue;
      // non sono restrizioni: limiti sul solo nome della carta, condizioni ("If you cannot"), costi, protezioni
      if (/\byou cannot (?:activate|use|apply|discard)\b[^.;]*?(?:with (?:that|the same) (?:original )?name|for the effect of "|of "[^"]+" in the same Chain)|\byou cannot (?:activate|use) "[^"]+"|\bthis card cannot\b|\bif you cannot\b|\bin response to\b|^\(?you cannot (?:activate|use) (?:this card|this effect|both of this card's effects|these effects)\b|\byou cannot (?:Special Summon|Normal Summon) (?:this card|it|that card|that monster)\b|\byou cannot activate (?:that|its|their|the equipped monster's|the effects? of (?:that|the equipped|those))\b|\byou cannot activate (?:that|those) (?:target|monster|card)s?'s\b/i.test(part)
        && !/\byou cannot activate their effects\b/i.test(part)) continue;
      if (/"[^"]+" (?:once|per turn)|\bonce per turn\b|\bper turn\b(?!,)/i.test(part) && !/\byou cannot\b/i.test(part)) continue;
      // senza durata scritta, un effetto continuo (senza ":" né ";") vale finché la carta resta applicata
      const dur = DURATION.find(([re]) => re.test(s)) ?? (/[:;]/.test(s) || /\bthis turn\b/i.test(s) ? null : [null, "play", "While the card applies"]);
      const base = { text: s, duration: dur?.[1] ?? "turn", durationLabel: dur?.[2] ?? "This turn", readable: true, both, dominus: /^Dominus /.test(c.name) || /If you activated this card from your hand, you cannot activate/i.test(s) };
      let m;
      if (searchLock) {
        out.push({ ...base, what: "search", invert: false, scope: null });
        continue;
      }
      if (directLock) {
        out.push({ ...base, what: "direct", invert: false, scope: null });
        continue;
      }
      if (attackLock || /\byou cannot (?:declare (?:an )?)?attacks?\b/i.test(part)) {
        const non = part.match(/\bnon-([\w-]+(?: Beast)?) monsters/i);
        const only = part.match(/\byou can only (?:declare (?:an )?attacks?|attack) with (.+?)(?:,?\s+(?:for the rest|until|the turn|during|also|this turn)\b|[.;]|$)/i);
        const ex = part.match(/,?\s*except (?:with |for )?(.+?)(?:,?\s+(?:for the rest|until|also|and if|then|while|this turn)\b|[.;]|$)/i);
        const scope = non ? parseReq(`${non[1]} monster`, idx) : only ? parseReq(only[1], idx) : ex && !/^by\b/i.test(ex[1]) ? parseReq(ex[1], idx) : null;
        out.push({ ...base, what: "attack", invert: false, scope, readable: true });
        // "Non-Reptile monsters you control cannot attack, also you cannot activate their effects" (Viper's Grudge)
        if (non && /\byou cannot activate their effects\b/i.test(s)) out.push({ ...base, what: "activate", target: "monster", invert: false, scope, readable: true });
        continue;
      }
      // "you cannot Ritual Summon … except Machine monsters", "you cannot Xyz Summon" (blocca quel tipo di evocazione)
      if ((m = part.match(/\byou cannot (Fusion|Synchro|Xyz|Link|Ritual|Tribute) Summon\b/i))) {
        const ex = part.match(/,?\s*except (?:for )?(.+?)(?:,?\s+(?:for the rest|until|the turn|also|and if|then|while)\b|[.;]|$)/i);
        const scope = ex && !/^by\b|^with\b/i.test(ex[1].trim()) ? parseReq(ex[1].replace(/[,\s]+$/, "").replace(/\s+monsters?\s*$/i, " monster"), idx) : null;
        out.push({ ...base, what: "kind", kind: m[1][0].toUpperCase() + m[1].slice(1).toLowerCase(), invert: false, scope, readable: !scope || !scope.conditional });
        continue;
      }
      // "You can only Special Summon once", "you can only Normal Summon/Set once": un limite di numero, non di carte
      if ((m = part.match(/\byou can only (Special|Normal) Summon(?:\/Set)? (?:monsters? )?(from the Extra Deck )?(once|twice)\b/i))) {
        out.push({ ...base, what: "count", kind: m[2] ? "Extra Deck Special" : m[1], times: m[3], invert: false, scope: null, readable: false });
        continue;
      }
      // "For the rest of this turn, you can only Special Summon Level/Rank 3 or higher monsters" (Virtual World)
      if ((m = part.match(/\byou can only Special Summon (?!(?:once|twice)\b)(.+?) monsters?(?! from)(?:,?\s+(?:for the rest|until|the turn|this turn|also|during)\b|[.;]|$)/i))) {
        const scope = parseReq(`${m[1]} monster`, idx);
        out.push({ ...base, what: "special", invert: false, scope, readable: !scope.conditional && !scope.unknown });
        continue;
      }
      // "neither player can activate card effects in the GY" (Exosister Asophiel)
      if (/\byou cannot activate (?:card |monster )?effects (?:of cards )?in the (?:GY|Graveyard)\b/i.test(part)) {
        out.push({ ...base, what: "activate", target: "gy", invert: false, scope: null, readable: true });
        continue;
      }
      // "you cannot activate any other Spell Cards this turn"
      if ((m = part.match(/\byou cannot activate (?:any )?(?:other )?(Spell|Trap|Spell\/Trap)(?: Cards?|s)?\b/i))) {
        out.push({ ...base, what: "activate", target: "st", stKind: m[1].toLowerCase(), invert: false, scope: null, readable: true });
        continue;
      }
      if (/\byou cannot Set\b/i.test(part)) {
        out.push({ ...base, what: "set", invert: false, scope: null, readable: false });
        continue;
      }
      // "You cannot activate non-LIGHT monster effects", "the effects of non-Fiend monsters": solo X resta permesso
      if ((m = part.match(/\byou cannot activate (?:the effects of )?non-([\w-]+(?: Beast)?) monsters?(?:'s?)?(?: effects?)?/i))) {
        const scope = parseReq(`${m[1]} monster`, idx);
        out.push({ ...base, what: "activate", target: "monster", invert: false, scope, readable: !scope.conditional });
        continue;
      }
      // "you cannot Normal or Special Summon monsters" (Super Starslayer TY-PHON): nessuna evocazione
      if (/\byou cannot Normal or Special Summon\b|\byou cannot Summon\b/i.test(part)) {
        const ex = part.match(/,?\s*except (?:for )?(.+?)(?:,?\s+(?:for the rest|until|the turn|also|and if|then|while)\b|[.;]|$)/i);
        const scope = ex && !/^by\b|^with\b/i.test(ex[1].trim()) ? parseReq(ex[1].replace(/[,\s]+$/, ""), idx) : null;
        out.push({ ...base, what: "summon", invert: false, scope, readable: !scope || !scope.conditional });
        continue;
      }
      // "You cannot Pendulum Summon, except LIGHT monsters" (Couplet the Melodious Songstress)
      if (/\byou cannot Pendulum Summon\b/i.test(part)) {
        const ex = part.match(/,?\s*except (?:for )?(.+?)(?:\s*\(|,?\s+(?:for the rest|until|the turn|also|and if|then|while)\b|[.;]|$)/i);
        const scope = ex ? parseReq(ex[1].replace(/[,\s]+$/, "").replace(/\s+monsters?\s*$/i, " monster"), idx) : null;
        out.push({ ...base, what: "pendulum", invert: false, scope, readable: !scope || !scope.conditional });
        continue;
      }
      // "you cannot activate the effects of LIGHT, EARTH, and WIND monsters" (Dominus e simili): blocca quelle
      if ((m = part.match(/\byou cannot activate (?:the )?effects of ([^.;]+?)(?:,?\s+(?:for|until|this|during)\b|[.;]|$)/i))) {
        const scope = parseReq(m[1].replace(/\bmonsters?\b/i, "monster"), idx);
        out.push({ ...base, what: "activate", invert: true, scope, readable: !scope.conditional });
        continue;
      }
      if ((m = part.match(/\byou cannot activate (?:monster effects?|the effects? of monsters?|cards? or effects?|Spells?(?:\/Traps?)?(?: Cards?)?|Spell\/Trap Cards?|Traps?)/i))) {
        const ex = part.match(/,?\s*except (?:those of |the effects of |for )?(.+?)(?:,?\s+(?:for the rest|until|also|and if|then|while)\b|[.;]|$)/i);
        const scope = ex ? parseReq(ex[1], idx) : null;
        out.push({ ...base, what: "activate", target: /monster/i.test(m[0]) ? "monster" : /Spell|Trap/i.test(m[0]) ? "st" : "any", invert: false, scope, readable: ex ? !scope.conditional : true });
        continue;
      }
      if ((m = part.match(/\byou cannot Special Summon(?: monsters?)?(?: from (?:the|your) (Extra Deck|GY|hand|Deck))?/i)) || (m = part.match(/\byou can only Special Summon (.+?) from the (Extra Deck)/i))) {
        const fromExtra = /Extra Deck/i.test(m[0]) || /\bfrom the Extra Deck\b/i.test(part);
        let ex = part.match(/,?\s*except (?:for )?(.+?)(?:,?\s+(?:for the rest|until|the turn|also|and if|then|while)\b|[.;]|$)/i);
        if (/you can only Special Summon/i.test(m[0])) ex = [null, m[1]];
        // "except by its own effect", "except by drawing": non è un insieme di carte
        if (ex && /^by\b|^with\b/i.test(ex[1].trim())) ex = null;
        const scope = ex ? parseReq(ex[1].replace(/[,\s]+$/, "").replace(/\s+monsters?\s*$/i, " monster"), idx) : null;
        out.push({ ...base, what: fromExtra ? "extra" : "special", invert: false, scope, readable: !ex || !scope.conditional });
        continue;
      }
      if (/\byou cannot Normal Summon(?:\/Set)?\b/i.test(part)) {
        const ex = part.match(/,?\s*except (.+?)(?:,?\s+(?:for the rest|until|also|and if|then|while)\b|[.;]|$)/i);
        const scope = ex ? parseReq(ex[1], idx) : null;
        out.push({ ...base, what: "normal", invert: false, scope, readable: !ex || !scope.conditional });
        continue;
      }
      if (/\byou cannot add (?:cards?|monsters?) from (?:your|the) (?:Main )?Deck to (?:your|the) hand\b/i.test(part)) {
        out.push({ ...base, what: "search", invert: false, scope: null, readable: true });
        continue;
      }
      if (/\byou cannot conduct (?:your|their) Battle Phase\b|\byou cannot enter (?:the|your) Battle Phase\b/i.test(part)) {
        out.push({ ...base, what: "battle", invert: false, scope: null, readable: true });
        continue;
      }
      // tutto il resto: una restrizione che c'è ma non si sa a quali carte applicare (da leggere sulla carta)
      if (/\byou cannot\b/i.test(part) && !/\byou cannot be\b|\bcannot be (?:destroyed|targeted|banished|Tributed|negated)\b|\byou cannot (?:target|destroy|declare a name|pay|halve)\b|^\(|\byou cannot activate their effects\b/i.test(part)) out.push({ ...base, what: "other", invert: false, scope: null, readable: false });
    }
  }
  // stessa restrizione scritta due volte nella stessa carta: una sola
  const seen = new Set();
  return out.filter((r) => {
    const k = `${r.what}|${r.scope?.text ?? ""}|${r.invert}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Ha almeno un effetto di mostro che si attiva (per i blocchi sull'attivazione: Dominus e simili). */
export function hasActivatedMonsterEffect(c) {
  if (!(c.type & TYPE.MONSTER) || (c.type & TYPE.NORMAL && !(c.type & TYPE.EFFECT))) return false;
  return effects(c).some((e) => e.activated && e.where !== "pzone" && e.where !== "materials");
}
