// Archivio dei dati delle carte (formato in src/data/bundle.js): [uint32 LE lunghezza indice][indice JSON][file], gzip.
// Lo usano Helios in un file (scripts/build-standalone.mjs) e il sito per giocare senza internet (data/offline.pack,
// salvato sul dispositivo da Settings → Offline Duel e letto dal service worker, public/sw.js).
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

export function dataArchive(data, { level = 9 } = {}) {
  const names = ["cards.json", "strings.json", "banlists.json", "starter-decks.json", "manifest.json", "popularity.json", "lua-api.json"]
    .filter((n) => existsSync(join(data, n)))
    .concat(readdirSync(join(data, "script")).filter((n) => n.endsWith(".lua")).sort().map((n) => `script/${n}`));
  const files = {};
  const chunks = [];
  let at = 0;
  for (const name of names) {
    const buf = readFileSync(join(data, name));
    files[name] = [at, buf.length];
    chunks.push(buf);
    at += buf.length;
  }
  const index = Buffer.from(JSON.stringify(files));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(index.length);
  return gzipSync(Buffer.concat([size, index, ...chunks]), { level });
}
