// Testo della release di GitHub: le novità della versione (CHANGELOG.md) e, sotto, le istruzioni per il download.
// Uso: node scripts/release-notes.mjs v1.0.86-beta > notes.md (errore se manca la sezione o la versione non torna)
import { readFileSync } from "node:fs";
import { DOWNLOAD_MARK, cleanVersion, parseChangelog } from "../src/data/release-notes.js";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const version = cleanVersion(process.argv[2]);
const pkg = JSON.parse(read("package.json")).version;
if (!version || version !== pkg) throw new Error(`Tag ${process.argv[2]} does not match package.json (${pkg})`);
const notes = parseChangelog(read("CHANGELOG.md")).get(version);
if (!notes) throw new Error(`CHANGELOG.md has no section for ${version}`);

console.log(`${notes}

${DOWNLOAD_MARK}

---

**Helios.html**: the whole client in a single file (app, EDOPro engine, cards and scripts). Download it, open it in a recent browser (tested in Chrome) and play; send it to a friend to duel online (Nostr rooms, peer-to-peer).
Internet is still used for online duels, card images and fonts; Vs CPU, Test Duel and the Trainer work offline. Both players need a Helios.html from the same release.`);
