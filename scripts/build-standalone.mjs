// Helios in un solo file HTML: app, motore (worker e WASM) e dati (carte, stringhe, banlist, script Lua)
// in standalone/Helios.html, da aprire con doppio clic o da mandare a un amico. I duelli online passano
// dai relay Nostr (Trystero); servono internet solo per quelli e per le immagini delle carte.
// Uso: npm run data (se public/data manca), poi npm run standalone.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { dataArchive } from "./data-archive.mjs";

const root = new URL("..", import.meta.url).pathname;
const out = join(root, "dist-standalone");
const data = join(root, "public/data");
if (!existsSync(join(data, "cards.json"))) throw new Error("public/data is missing: run npm run data first");

rmSync(out, { recursive: true, force: true });
execFileSync("npx", ["vite", "build", "--mode", "standalone"], { cwd: root, stdio: "inherit" });

// Archivio dei dati (formato in src/data/bundle.js), in base64 dentro la pagina.
const archive = dataArchive(data).toString("base64");

// Il CSS e il JS del build dentro la pagina; via i riferimenti ai file della PWA (manifest, icone).
let html = readFileSync(join(out, "index.html"), "utf8");
let scriptHash = "";
const asset = (p) => readFileSync(join(out, p.replace(/^\.\//, "")), "utf8");
html = html
  .replace(/\s*<link rel="(manifest|apple-touch-icon)"[^>]*>/g, "")
  .replace(/<link rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g, (_, p) => `<style>${asset(p)}</style>`)
  .replace(/<script type="module"[^>]*src="([^"]+)"[^>]*><\/script>/g, (_, p) => "")
  .replace("</body>", () => {
    const js = readdirSync(join(out, "assets")).find((n) => n.startsWith("index-") && n.endsWith(".js"));
    // Il JS va dopo i dati (la pagina li legge all'avvio); "</script" nel codice spezzerebbe il tag.
    const code = asset(`assets/${js}`).replace(/<\/(script)/gi, "<\\/$1");
    scriptHash = createHash("sha256").update(code).digest("base64");
    return `<script id="helios-data" type="application/octet-stream">${archive}</script>\n<script type="module">${code}</script>\n</body>`;
  });

// CSP del file singolo: solo lo script incorporato (per impronta), il worker del motore da blob, il WASM;
// dati, immagini, relay Nostr, TURN e GitHub (banlist) come nel sito.
const CSP = [
  "default-src 'none'",
  `script-src 'sha256-${scriptHash}' 'wasm-unsafe-eval'`,
  "worker-src blob: data:",
  "connect-src https: wss: data: blob:",
  "img-src https: data: blob:",
  "media-src blob:",
  "style-src 'unsafe-inline' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");
html = html.replace(/<meta charset="utf-8" \/>/i, (m) => `${m}\n<meta http-equiv="Content-Security-Policy" content="${CSP}" />`);

mkdirSync(join(root, "standalone"), { recursive: true });
writeFileSync(join(root, "standalone/Helios.html"), html);
rmSync(out, { recursive: true, force: true });
console.log(`standalone/Helios.html: ${(html.length / 1048576).toFixed(1)} MB (${readdirSync(join(data, "script")).length} card scripts)`);
