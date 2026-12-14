// Converte i dati di ProjectIgnis (CardScripts, BabelCDB, LFLists, strings.conf)
// in file statici serviti dal client web in public/data.
//
// Uso: npm run data            (clona/aggiorna i repo in vendor/ e genera public/data)
//      npm run data -- --offline  (usa solo quello che c'è già in vendor/)
import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseLflist, sortBanlists } from "../src/data/lflist.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const VENDOR = path.join(ROOT, "vendor");
const OUT = path.join(ROOT, "public", "data");
const offline = process.argv.includes("--offline");

const REPOS = {
  CardScripts: "https://github.com/ProjectIgnis/CardScripts.git",
  BabelCDB: "https://github.com/ProjectIgnis/BabelCDB.git",
  LFLists: "https://github.com/ProjectIgnis/LFLists.git",
};
const STRINGS_URL =
  "https://raw.githubusercontent.com/ProjectIgnis/Distribution/master/config/strings.conf";

function git(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

async function syncRepos() {
  fs.mkdirSync(VENDOR, { recursive: true });
  for (const [name, url] of Object.entries(REPOS)) {
    const dir = path.join(VENDOR, name);
    if (offline) continue;
    if (fs.existsSync(path.join(dir, ".git"))) {
      console.log(`aggiorno ${name}...`);
      git(["fetch", "--depth", "1", "origin"], dir);
      git(["reset", "--hard", "FETCH_HEAD"], dir);
    } else {
      console.log(`clono ${name}...`);
      git(["clone", "--depth", "1", url, dir], VENDOR);
    }
  }
  const stringsFile = path.join(VENDOR, "strings.conf");
  if (!offline) {
    console.log("scarico strings.conf...");
    const res = await fetch(STRINGS_URL);
    if (!res.ok) throw new Error(`strings.conf: HTTP ${res.status}`);
    fs.writeFileSync(stringsFile, await res.text());
  }
}

// ---------------------------------------------------------------- carte

// Ordine di priorità: la prima occorrenza di un id vince.
const CDB_FILES = (dir) => {
  const all = fs.readdirSync(dir).filter((f) => f.endsWith(".cdb"));
  const pick = (re) => all.filter((f) => re.test(f)).sort();
  return [
    "cards.cdb",
    ...pick(/^release-.*\.cdb$/),
    ...pick(/^prerelease-(?!cards-rush).*\.cdb$/),
    "cards-unofficial.cdb",
  ].filter((f) => all.includes(f));
};

function buildCards() {
  const dir = path.join(VENDOR, "BabelCDB");
  const seen = new Map();
  for (const file of CDB_FILES(dir)) {
    const db = new DatabaseSync(path.join(dir, file), { readOnly: true });
    const stmt = db.prepare(
      `SELECT d.id, d.ot, d.alias, d.setcode, d.type, d.atk, d.def, d.level,
              d.race, d.attribute, d.category, t.*
       FROM datas d JOIN texts t ON t.id = d.id`
    );
    // setcode e category possono superare 2^53: li leggiamo come BigInt.
    stmt.setReadBigInts(true);
    const BIG = new Set(["setcode", "race", "category"]);
    let added = 0;
    for (const big of stmt.all()) {
      const r = {};
      for (const [k, v] of Object.entries(big)) {
        r[k] = typeof v === "bigint" && !BIG.has(k) ? Number(v) : v;
      }
      if (seen.has(r.id)) continue;
      const strs = [];
      for (let i = 1; i <= 16; i++) strs.push(r[`str${i}`] ?? "");
      while (strs.length && !strs[strs.length - 1]) strs.pop();
      // setcode: 4 setcode da 16 bit impacchettati in un intero a 64 bit
      const sc = BigInt.asUintN(64, BigInt(r.setcode));
      const setcodes = [];
      for (let i = 0n; i < 4n; i++) {
        const s = Number((sc >> (i * 16n)) & 0xffffn);
        if (s) setcodes.push(s);
      }
      seen.set(r.id, [
        r.id,
        r.ot,
        r.alias,
        setcodes,
        r.type,
        r.atk,
        r.def,
        r.level, // livello | scala sx << 24 | scala dx << 16
        Number(r.race), // la razza sta in 32 bit per tutte le carte attuali
        r.attribute,
        Number(BigInt.asUintN(64, BigInt(r.category)) & 0xffffffffn),
        r.name ?? "",
        r.desc ?? "",
        strs,
        file === "cards-unofficial.cdb" ? 1 : file.startsWith("prerelease") ? 2 : 0,
      ]);
      added++;
    }
    db.close();
    console.log(`  ${file}: ${added} carte`);
  }
  return seen;
}

function writeCards(seen) {
  const cards = [...seen.values()];
  fs.writeFileSync(path.join(OUT, "cards.json"), JSON.stringify(cards));
  console.log(`cards.json: ${cards.length} carte`);
}

// Tutte le carte di YGOPRODeck (API pubblica, con misc_info), scaricate una volta per la popolarità e per le uscite
// TCG. null se l'API non risponde: il build continua senza.
let ygoCache;
async function ygoCards() {
  if (ygoCache !== undefined) return ygoCache;
  try {
    const r = await fetch("https://db.ygoprodeck.com/api/v7/cardinfo.php?misc=yes", { headers: { "user-agent": "Helios data build (github.com/DuPont9029/Helios)" } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    ygoCache = (await r.json()).data ?? null;
    if (!ygoCache?.length) throw new Error("no data");
  } catch (e) {
    console.warn(`  [YGOPRODeck] non disponibile (${e.message})`);
    ygoCache = null;
  }
  return ygoCache;
}

// Uscite TCG che BabelCDB non ha ancora: ProjectIgnis aggiorna ot (e nome e testo, tradotti dall'OCG) anche settimane
// dopo l'uscita in TCG, e intanto la carta appare "solo OCG" (es. W:P Fancy Ball, gli Unchained di MAMS). Se per
// YGOPRODeck è uscita in TCG, la carta diventa TCG+OCG e prende nome e testo ufficiali TCG.
function applyTcgReleases(seen, ygo) {
  if (!ygo) return;
  const today = new Date().toISOString().slice(0, 10);
  const fixed = [];
  for (const c of ygo) {
    const m = c.misc_info?.[0];
    // la data, non i formati: YGOPRODeck mette "TCG" anche per le carte annunciate e non ancora uscite
    const tcg = !!m?.tcg_date && m.tcg_date <= today;
    if (!tcg) continue;
    for (const id of new Set([c.id, ...(c.card_images ?? []).map((i) => i.id)])) {
      const row = seen.get(id);
      // solo le carte ufficiali (source 0/2) segnate solo OCG
      if (!row || row[14] === 1 || (row[1] & 0x3) !== 0x1) continue;
      row[1] |= 0x2;
      if (c.name) row[11] = c.name;
      if (c.desc) row[12] = c.desc.replace(/\r\n/g, "\n");
      fixed.push(c.name);
    }
  }
  console.log(`  uscite TCG non ancora in BabelCDB: ${fixed.length}${fixed.length ? ` (${[...new Set(fixed)].slice(0, 8).join(", ")}${fixed.length > 8 ? "…" : ""})` : ""}`);
}

// ---------------------------------------------------------------- stringhe

function buildStrings() {
  const text = fs.readFileSync(path.join(VENDOR, "strings.conf"), "utf8");
  const out = { system: {}, victory: {}, counter: {}, setname: {} };
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^!(system|victory|counter|setname)\s+(\S+)\s+(.*)$/);
    if (!m) continue;
    const key = m[1] === "system" ? parseInt(m[2], 10) : parseInt(m[2], 16);
    if (Number.isNaN(key)) continue;
    out[m[1]][key] = m[3].trim();
  }
  fs.writeFileSync(path.join(OUT, "strings.json"), JSON.stringify(out));
  console.log(`strings.json: ${Object.keys(out.system).length} stringhe di sistema`);
}

// ---------------------------------------------------------------- banlist

// Banlist di Master Duel: non è tra quelle di EDOPro (LFLists); YGO Omega non pubblica le sue, quindi si prende
// lo stato delle carte da masterduelmeta.com (API pubblica, solo da server: niente CORS per il browser).
// Se il sito non risponde il build continua senza.
const MD_API = "https://www.masterduelmeta.com/api/v1/cards?banStatus[$exists]=true&limit=5000";
async function masterDuelBanlist() {
  try {
    const r = await fetch(MD_API, { headers: { "user-agent": "Helios data build (github.com/DuPont9029/Helios)" } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const LIMIT = { Forbidden: 0, "Limited 1": 1, "Limited 2": 2 };
    const cards = {};
    for (const c of await r.json()) if (c.konamiID && c.banStatus in LIMIT) cards[String(+c.konamiID)] = LIMIT[c.banStatus];
    if (!Object.keys(cards).length) throw new Error("no cards");
    const d = new Date();
    console.log(`  Master Duel: ${Object.keys(cards).length} cards limited`);
    return { name: `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, "0")} Master Duel`, file: "masterduel", whitelist: false, cards };
  } catch (e) {
    console.warn(`  [banlist] Master Duel not available (${e.message}): skipped`);
    return null;
  }
}

// Genesys (TCG e OCG): niente Forbidden & Limited List, ogni carta ha dei punti (quasi tutte 0) e il mazzo non può
// superare un tetto (100, chi organizza può sceglierne un altro); vietati Link e Pendulum. Punti da YGOPRODeck
// (API pubblica); se non risponde il build continua senza.
const GENESYS = [
  { format: "genesys", field: "genesys_points", name: "Genesys", region: "TCG" },
  { format: "genesys ocg", field: "genesys_ocg_points", name: "Genesys OCG", region: "OCG" },
];
async function genesysLists() {
  const out = [];
  for (const g of GENESYS) {
    try {
      const r = await fetch(`https://db.ygoprodeck.com/api/v7/cardinfo.php?format=${encodeURIComponent(g.format)}&misc=yes`, { headers: { "user-agent": "Helios data build (github.com/DuPont9029/Helios)" } });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const points = {};
      for (const c of (await r.json()).data ?? []) {
        const p = c.misc_info?.[0]?.[g.field];
        if (!(p > 0)) continue;
        // Anche gli artwork alternativi (stessa carta, altro codice).
        for (const id of new Set([c.id, ...(c.card_images ?? []).map((i) => i.id)])) points[String(id)] = p;
      }
      if (!Object.keys(points).length) throw new Error("no points");
      console.log(`  ${g.name}: ${Object.keys(points).length} cards with points`);
      out.push({ name: g.name, file: g.format.replace(" ", "-"), whitelist: false, cards: {}, points, cap: 100, region: g.region, noTypes: ["Link", "Pendulum"] });
    } catch (e) {
      console.warn(`  [banlist] ${g.name} not available (${e.message}): skipped`);
    }
  }
  return out;
}

async function buildBanlists() {
  const dir = path.join(VENDOR, "LFLists");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".lflist.conf")).sort();
  const lists = sortBanlists(files.flatMap((file) => parseLflist(fs.readFileSync(path.join(dir, file), "utf8"), file)));
  // Master Duel subito dopo TCG e OCG.
  const md = await masterDuelBanlist();
  if (md) lists.splice(lists.filter((l) => /TCG|OCG/.test(l.file)).length, 0, md);
  // Genesys subito dopo (o dopo TCG e OCG senza Master Duel).
  lists.splice(lists.filter((l) => /TCG|OCG|masterduel/.test(l.file)).length, 0, ...(await genesysLists()));
  fs.writeFileSync(path.join(OUT, "banlists.json"), JSON.stringify(lists));
  console.log(`banlists.json: ${lists.length} banlist`);
}

// ---------------------------------------------------------------- script lua

function buildScripts(cards) {
  const src = path.join(VENDOR, "CardScripts");
  const dst = path.join(OUT, "script");
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  let n = 0;
  const copyLua = (dir) => {
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith(".lua")) continue;
      const to = path.join(dst, f);
      if (fs.existsSync(to)) continue;
      fs.copyFileSync(path.join(dir, f), to);
      n++;
    }
  };
  copyLua(src); // constant.lua, utility.lua, proc_*.lua ...
  for (const sub of ["official", "pre-release", "unofficial"]) copyLua(path.join(src, sub));
  // Carte con effetto rimaste senza script: a volte ProjectIgnis mette lo script attuale in un'altra cartella
  // (es. Red-Eyes Darkness Metal Dragon, 88264978, finito in pre-errata/ a ottobre 2026). Senza script la carta non
  // ha nessun effetto nel duello: si prende quello con lo stesso codice dalle altre cartelle.
  const NORMAL = 0x10;
  const EFFECT = 0x20;
  const rescued = [];
  for (const [code, , alias, , type, , , , , , , name] of cards.values()) {
    if (alias || !type || (type & NORMAL && !(type & EFFECT))) continue;
    const f = `c${code}.lua`;
    if (fs.existsSync(path.join(dst, f))) continue;
    const from = ["pre-errata", "goat"].map((sub) => path.join(src, sub, f)).find((p) => fs.existsSync(p));
    if (!from) continue;
    fs.copyFileSync(from, path.join(dst, f));
    rescued.push(`${name} (${path.basename(path.dirname(from))})`);
    n++;
  }
  console.log(`script: ${n} file lua${rescued.length ? `; presi da altre cartelle: ${rescued.join(", ")}` : ""}`);
}

// ---------------------------------------------------------------- popolarità

// Popolarità delle carte da YGOPRODeck (API pubblica): visualizzazioni totali e dell'ultima settimana della pagina
// della carta e "staple" (carte usate in molti mazzi). Nel client: ordinare la ricerca per popolarità, filtro
// Staples, carte più cercate per prime (src/data/db.js: card.pop). Se l'API non risponde il build continua senza.
// popularity.json: { v, built, cards: { id: [visualizzazioni, della settimana, staple 0/1] } }.
async function buildPopularity(ygo) {
  const file = path.join(OUT, "popularity.json");
  try {
    if (!ygo) throw new Error("no data");
    const cards = {};
    // Numeri arrotondati a 3 cifre significative: l'ordine resta quello e il file pesa meno.
    const round = (n) => (n > 0 ? Number(n.toPrecision(3)) : 0);
    for (const c of ygo) {
      const m = c.misc_info?.[0];
      if (!m) continue;
      const row = [round(m.views ?? 0), round(m.viewsweek ?? 0), m.staple === "Yes" ? 1 : 0];
      if (!row[0] && !row[1] && !row[2]) continue;
      // Anche gli artwork alternativi (stessa carta, altro codice).
      for (const id of new Set([c.id, ...(c.card_images ?? []).map((i) => i.id)])) cards[id] = row;
    }
    if (!Object.keys(cards).length) throw new Error("no data");
    fs.writeFileSync(file, JSON.stringify({ v: 1, built: new Date().toISOString().slice(0, 10), cards }));
    console.log(`popularity.json: ${Object.keys(cards).length} carte`);
  } catch (e) {
    console.warn(`  [popolarità] YGOPRODeck non disponibile (${e.message}): ${fs.existsSync(file) ? "resta il file di prima" : "niente popolarità"}`);
  }
}

// ---------------------------------------------------------------- deck di esempio

// I Base decks del gioco (src/data/default-decks.js): in starter-decks.json per gli script (smoke test, trailer).
async function buildStarters(cards) {
  const { DEFAULT_DECKS } = await import("../src/data/default-decks.js");
  const decks = DEFAULT_DECKS.map((d) => ({ name: d.name, level: "Basic", main: [...d.main], extra: [...d.extra], side: [...d.side] }));
  for (const d of decks) {
    const missing = [...d.main, ...d.extra, ...d.side].filter((c) => !cards.has(c));
    if (missing.length) console.warn(`  [base deck] ${d.name}: carte non trovate ${missing.join(", ")}`);
    console.log(`  ${d.name}: ${d.main.length} main, ${d.extra.length} extra`);
  }
  fs.writeFileSync(path.join(OUT, "starter-decks.json"), JSON.stringify(decks));
}

// ---------------------------------------------------------------- main

await syncRepos();
fs.mkdirSync(OUT, { recursive: true });
const cards = buildCards();
const ygo = offline ? null : await ygoCards();
applyTcgReleases(cards, ygo);
writeCards(cards);
buildStrings();
// Restrizioni delle carte (Deck Restriction Analyzer), lette una volta qui invece che nel browser.
const { buildRestrictions } = await import("./build-restrictions.mjs");
console.log("restrictions.json:", await buildRestrictions());
await buildBanlists();
buildScripts(cards);
// API Lua per l'editor degli script delle carte personalizzate (dagli script appena copiati).
const { buildLuaApi } = await import("./build-lua-api.mjs");
console.log("lua-api.json:", buildLuaApi());
await buildStarters(cards);
if (!offline) await buildPopularity(ygo);

const manifest = { built: new Date().toISOString(), repos: {} };
for (const name of Object.keys(REPOS)) {
  manifest.repos[name] = git(["rev-parse", "HEAD"], path.join(VENDOR, name));
}
// Due peer devono avere gli stessi script per restare sincronizzati.
manifest.version = manifest.repos.CardScripts.slice(0, 10) + "-" + manifest.repos.BabelCDB.slice(0, 10);
fs.writeFileSync(path.join(OUT, "manifest.json"), JSON.stringify(manifest, null, 2));
console.log("manifest:", manifest.version);
