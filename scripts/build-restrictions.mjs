// Restrizioni di tutte le carte ufficiali, lette una volta dal testo (src/data/card-text.js `restrictions`) e salvate
// in public/data/restrictions.json: il Deck Restriction Analyzer le usa senza rileggere il testo. Le carte
// personalizzate e un file fatto con un'altra versione del parser si rileggono nel browser.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA = path.join(root, "public/data");
const mod = (p) => import(pathToFileURL(path.join(root, p)).href);

export async function buildRestrictions() {
  const { parseCard } = await mod("src/core/carddata.js");
  const { buildIndex, restrictions, RESTRICTIONS_VERSION } = await mod("src/data/card-text.js");
  const { TYPE } = await mod("src/core/constants.js");
  const list = JSON.parse(fs.readFileSync(path.join(DATA, "cards.json"), "utf8")).map(parseCard);
  const strings = JSON.parse(fs.readFileSync(path.join(DATA, "strings.json"), "utf8"));
  const idx = buildIndex(list, strings.setname);
  const cards = {};
  for (const c of list) {
    if (c.source !== 0 || c.alias || c.type & TYPE.TOKEN) continue;
    const r = restrictions(c, idx);
    if (r.length) cards[c.code] = r;
  }
  fs.writeFileSync(path.join(DATA, "restrictions.json"), JSON.stringify({ version: RESTRICTIONS_VERSION, cards }));
  return Object.keys(cards).length;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) console.log("restrictions.json:", await buildRestrictions(), "cards");
