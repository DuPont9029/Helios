// Meta della settimana (tier list e decklist a podio) da yugiohmeta.com in public/data/meta.json, per gli strumenti
// di Card Tools (Super Polymerization, Which Hand Trap). Da Node l'API risponde senza bisogno di un proxy CORS.
// Lo eseguono le GitHub Action (pages.yml ogni giorno, standalone.yml a ogni rilascio) dopo "npm run data".
// Uso: npm run meta   (se yugiohmeta non risponde resta il file di prima)
import fs from "node:fs";
import path from "node:path";
import { parseCard } from "../src/core/carddata.js";
import { fetchMeta, nameResolver } from "../src/data/meta-fetch.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const OUT = path.join(ROOT, "public", "data");
const cardsFile = path.join(OUT, "cards.json");
if (!fs.existsSync(cardsFile)) throw new Error("public/data/cards.json is missing: run npm run data first");

const cards = JSON.parse(fs.readFileSync(cardsFile, "utf8")).map(parseCard);
const codeOf = nameResolver(cards);
const fetchJson = async (url) => {
  const r = await fetch(url, { headers: { "user-agent": "Helios data build (github.com/DuPont9029/Helios)" }, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`);
  return r.json();
};

const file = path.join(OUT, "meta.json");
try {
  const out = {};
  for (const ocg of [false, true]) {
    const meta = await fetchMeta({ fetchJson, codeOf, ocg, onProgress: (s) => console.log(`  [meta ${ocg ? "OCG" : "TCG"}] ${s}`) });
    if (!meta.decks.length) throw new Error("no decks");
    if (meta.missing.length) console.warn(`  [meta ${meta.format}] carte non trovate: ${meta.missing.join(", ")}`);
    out[meta.format] = meta;
  }
  fs.writeFileSync(file, JSON.stringify({ v: 1, built: new Date().toISOString(), ...out }));
  console.log(`meta.json: TCG ${out.TCG.decks.length} mazzi, OCG ${out.OCG.decks.length} mazzi`);
} catch (e) {
  console.warn(`  [meta] yugiohmeta non disponibile (${e.message}): ${fs.existsSync(file) ? "resta il file di prima" : "niente meta"}`);
}
