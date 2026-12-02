import { defineConfig, loadEnv } from "vite";
import { existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { createHash } from "node:crypto";
import { dataArchive } from "./scripts/data-archive.mjs";

// Content Security Policy del sito (solo nel build: in sviluppo Vite usa script inline e websocket propri).
// Script solo dal sito (più la compilazione del WASM del motore); niente plugin, base o form esterni.
// Immagini, relay Nostr, TURN e GitHub (banlist) sono esterni: si permettono https:/wss: per connessioni e immagini.
// Il file singolo ha la sua (con l'impronta dello script incorporato): vedi scripts/build-standalone.mjs.
export const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "connect-src 'self' https: wss: data: blob:",
  "img-src 'self' https: data: blob:",
  "media-src 'self' blob:",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

const cspPlugin = {
  name: "helios-csp",
  apply: "build",
  transformIndexHtml: (html, ctx) =>
    ctx.server ? html : html.replace(/<meta charset="utf-8" \/>/, (m) => `${m}\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`),
};

// Per giocare senza internet (Settings → Offline Duel): l'elenco dei file dell'app da salvare sul dispositivo
// (offline-files.json) e i dati delle carte in un archivio solo (data/offline.pack), letti dal service worker (public/sw.js).
const offlinePlugin = {
  name: "helios-offline",
  apply: "build",
  closeBundle() {
    const dist = join(process.cwd(), "dist");
    const data = join(process.cwd(), "public/data");
    const files = [];
    const walk = (dir) => {
      for (const n of readdirSync(dir)) {
        const p = join(dir, n);
        const rel = relative(dist, p).split("\\").join("/");
        if (rel === "data" || rel === "sw.js" || rel === "offline-files.json") continue;
        statSync(p).isDirectory() ? walk(p) : files.push(rel);
      }
    };
    walk(dist);
    files.sort();
    const hash = createHash("sha256").update(files.join("\n"));
    if (existsSync(join(data, "cards.json")) && existsSync(join(data, "script"))) {
      const pack = dataArchive(data, { level: 6 });
      writeFileSync(join(dist, "data/offline.pack"), pack);
      hash.update(pack);
    }
    writeFileSync(join(dist, "offline-files.json"), JSON.stringify({ version: hash.digest("hex").slice(0, 16), files }));
  },
};

// @meshtastic/core (net/mesh-link.js) è compilato con il logger per Node (tslog): importa os, path e util e legge
// process.version all'avvio. Nel browser bastano dei sostituti (il logger scrive solo gli errori).
const meshtasticShim = {
  name: "helios-meshtastic-shim",
  enforce: "pre",
  transform(code, id) {
    if (!/@meshtastic[\\/]core[\\/]dist[\\/]mod\.js$/.test(id)) return null;
    return code
      .replace('import { hostname } from "os";', "const hostname = undefined;")
      .replace('import { normalize } from "path";', "const normalize = (p) => p;")
      .replace('import { formatWithOptions, types } from "util";', 'const types = undefined; const formatWithOptions = (_, ...a) => a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ");')
      .replaceAll("process.cwd()", '""')
      .replace("runtimeVersion: process?.version", 'runtimeVersion: typeof process !== "undefined" ? process.version : undefined');
  },
};

export default defineConfig(({ mode }) => {
  // npm run standalone: tutto in un solo bundle (worker e import dinamici compresi), poi
  // scripts/build-standalone.mjs lo incolla in un unico HTML insieme ai dati.
  const standalone = mode === "standalone";
  const single = { output: { inlineDynamicImports: true } };
  // Stessa configurazione pubblica del sito (TURN e segnalazione di .env.production), non .env.standalone.
  if (standalone) Object.assign(process.env, { ...loadEnv("production", process.cwd(), "VITE_"), ...process.env });
  return {
    // Percorsi relativi: il build funziona anche in una sottocartella (es. GitHub Pages).
    base: "./",
    // Il file singolo mette la sua CSP (con l'impronta dello script incorporato).
    plugins: standalone ? [meshtasticShim] : [meshtasticShim, cspPlugin, offlinePlugin],
    // in sviluppo il pacchetto non va pre-compilato da esbuild, altrimenti il sostituto qui sopra non si applica
    optimizeDeps: { exclude: ["@meshtastic/core"] },
    publicDir: standalone ? false : "public",
    // Da file:// Chrome non avvia i worker "module" creati da un blob: nel file singolo il worker è classico (iife).
    worker: standalone ? { format: "iife", rollupOptions: single } : { format: "es" },
    build: {
      target: "es2022",
      chunkSizeWarningLimit: standalone ? 100000 : 2000,
      ...(standalone && { outDir: "dist-standalone", rollupOptions: single, assetsInlineLimit: 1e9, cssCodeSplit: false, modulePreload: false }),
    },
    server: {
      port: 5173,
      // In sviluppo il server di segnalazione (npm run signal) gira sulla 8787.
      proxy: {
        "/ws": { target: "ws://localhost:8787", ws: true },
        "/api": { target: "http://localhost:8787" },
      },
    },
  };
});
