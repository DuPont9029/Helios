// Test delle novità di versione e dell'aggiornamento del file singolo: npm run test:release (pochi secondi).
// Un server locale fa la parte del gateway: server rimasti indietro, file a metà, risposte strane.
import assert from "node:assert/strict";
import http from "node:http";
import { readFileSync } from "node:fs";
import { cleanVersion, compareVersions, notesBetween, parseChangelog, parseReleases, DOWNLOAD_MARK } from "../src/data/release-notes.js";
import { downloadUpdate, findUpdate, publishedVersion, updateMode, versionInHead } from "../src/data/app-update.js";

let n = 0;
const test = async (name, fn) => {
  try {
    await fn();
    n++;
  } catch (e) {
    console.error(`FALLITO: ${name}`);
    throw e;
  }
};

await test("versioni", () => {
  assert.equal(cleanVersion("v1.0.86-beta"), "1.0.86");
  assert.equal(cleanVersion("1.0.86"), "1.0.86");
  for (const bad of ["", null, undefined, "1.0", "1.0.8.6", "abc", "x1.0.86", {}]) assert.equal(cleanVersion(bad), null);
  assert.ok(compareVersions("1.0.100", "1.0.99") > 0);
  assert.ok(compareVersions("1.1.0", "1.0.99") > 0);
  assert.ok(compareVersions("1.0.9", "1.0.10") < 0);
  assert.ok(compareVersions("2.0.0", "1.99.99") > 0);
  assert.equal(compareVersions("v1.0.86-beta", "1.0.86"), 0);
});

await test("changelog", () => {
  const m = parseChangelog("# T\nintro\n\n## 1.0.88\n\n## v1.0.87-beta\r\n### New\r\n- a\n## Not a version\ntext\n\n## 1.0.86\n- b\n");
  assert.deepEqual([...m.keys()], ["1.0.87", "1.0.86"]);
  assert.equal(m.get("1.0.87"), "### New\n- a\n## Not a version\ntext");
  assert.equal(parseChangelog("").size, 0);
  assert.equal(parseChangelog(undefined).size, 0);
});

await test("la versione di package.json ha le sue novità", () => {
  const v = JSON.parse(readFileSync(new URL("../package.json", import.meta.url))).version;
  assert.ok(parseChangelog(readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8")).get(v));
});

await test("release di GitHub", () => {
  const url = "https://github.com/x/y/releases/download/v1.0.87-beta/Helios.html";
  const r = parseReleases([
    { tag_name: "v1.0.85-beta", body: "generic" },
    { tag_name: "v1.0.87-beta", body: `- new\r\n\r\n${DOWNLOAD_MARK}\nhow to`, assets: [{ name: "Helios.html", state: "uploaded", browser_download_url: url }] },
    { tag_name: "v1.0.86-beta", body: "<!-- nota -->- written by hand", assets: [{ name: "Helios.html", browser_download_url: "javascript:alert(1)" }] },
    { tag_name: "v1.0.88-beta", body: null, assets: null },
    { tag_name: "v1.0.99-beta", body: "x", draft: true },
    { tag_name: "nightly", body: "x" }, null,
  ]);
  assert.deepEqual(r.map((x) => [x.version, x.notes, x.download]), [["1.0.88", "", null], ["1.0.87", "- new", url], ["1.0.86", "- written by hand", null], ["1.0.85", "", null]]);
  for (const bad of [null, {}, { message: "API rate limit exceeded" }, "x"]) assert.deepEqual(parseReleases(bad), []);
});

await test("quali novità", () => {
  const gh = [{ version: "1.0.89", notes: "89" }, { version: "1.0.88", notes: "88 gh" }, { version: "1.0.87", notes: "" }];
  const own = new Map([["1.0.88", "88"], ["1.0.87", "87"], ["1.0.86", "86"]]);
  const v = (...a) => notesBetween(...a).map((x) => x.notes).join();
  assert.equal(v("1.0.86", "1.0.88", gh, own), "88 gh,87"); // versioni saltate; GitHub vince solo se ha un testo
  assert.equal(v(null, "1.0.88", gh, own), "88 gh");
  assert.equal(v("1.0.87", "1.0.88", [], own), "88");
  assert.equal(v("1.0.88", "1.0.88", gh, own), "");
  assert.equal(v("1.0.85", "1.0.88", [], new Map()), "");
});

await test("dove gira", () => {
  const m = (u) => updateMode(new URL(u));
  assert.equal(m("https://helios_dupont9029.ar.io/"), "web");
  assert.equal(m("https://ygo.example/helios/Helios.html"), "web");
  assert.equal(m("file:///Users/x/Helios-v1.0.86-beta.html"), "file");
  assert.equal(m("https://arweave.net/OGfjAP6VKhH232yQoIQ4OyHCCD3AsfxLqySMgzVfZRg"), "file");
  assert.equal(m("https://abc.arweave.net/OGfjAP6VKhH232yQoIQ4OyHCCD3AsfxLqySMgzVfZRg/"), "file");
});

const page = (v, size = 300000) => `<!doctype html>\n<html><head><meta charset="utf-8" />\n${v ? `<meta name="helios-version" content="${v}" />` : ""}</head><body>${"é".repeat(size)}</body>\n</html>\n`;
assert.equal(versionInHead(page("1.0.87")), "1.0.87");

let answer; // (req, res, numero della richiesta)
let asked = 0;
const srv = http.createServer((q, r) => answer(q, r, ++asked));
await new Promise((k) => srv.listen(0, "127.0.0.1", k));
const url = `http://127.0.0.1:${srv.address().port}/`;
const send = (r, html, { range = null, status = 200, headers = {} } = {}) => {
  const b = Buffer.from(html);
  const m = range?.match(/bytes=0-(\d+)/);
  const out = m ? b.subarray(0, +m[1] + 1) : b;
  r.writeHead(m ? 206 : status, { "content-type": "text/html", "content-length": out.length, ...headers });
  r.end(out);
};
const serve = (fn) => { asked = 0; answer = fn; };
const seq = (...v) => (q, r, i) => send(r, page(v[Math.min(i, v.length) - 1]), { range: q.headers.range });
const fast = { pause: 5, stall: 400 };

await test("versione pubblicata", async () => {
  serve(seq("1.0.87"));
  assert.equal(await publishedVersion(url), "1.0.87");
  serve((q, r) => send(r, page("1.0.87", 5e6))); // il server ignora Range
  assert.equal(await publishedVersion(url), "1.0.87");
  serve(seq(null));
  assert.equal(await publishedVersion(url), null);
  serve((q, r) => { r.writeHead(200); r.end(); });
  assert.equal(await publishedVersion(url), null);
  serve((q, r) => send(r, "x", { status: 503 }));
  await assert.rejects(publishedVersion(url));
  serve(() => {});
  await assert.rejects(publishedVersion(url, { ms: 100 }), /not answering/);
});

await test("cerca un aggiornamento", async () => {
  const f = () => findUpdate(url, "1.0.86", { pause: 5 });
  serve(seq("1.0.86")); assert.equal(await f(), null);
  serve(seq("1.0.81")); assert.equal(await f(), null); // mai indietro
  serve(seq(null)); assert.equal(await f(), null);
  serve(seq("1.0.81", "1.0.87")); assert.equal(await f(), "1.0.87"); // il primo server è rimasto indietro
  serve((q, r, i) => (i === 1 ? q.socket.destroy() : send(r, page("1.0.87")))); assert.equal(await f(), "1.0.87");
  serve((q) => q.socket.destroy()); await assert.rejects(f());
});

await test("scarica", async () => {
  const d = async (o = {}) => (await downloadUpdate(url, "1.0.86", { ...fast, ...o })).version;
  const steps = [];
  serve(seq("1.0.87")); assert.equal(await d({ onProgress: (p) => steps.push(p) }), "1.0.87");
  assert.equal(steps.at(-1), 1);
  assert.ok(steps.every((p) => p >= 0 && p <= 1));
  serve(seq("1.0.81", "1.0.86", null, "1.0.88")); assert.equal(await d(), "1.0.88"); assert.equal(asked, 4);
  serve(seq("1.0.81")); await assert.rejects(d(), /old version/); assert.equal(asked, 5); // si ferma
  // connessione caduta a metà, poi bene
  serve((q, r, i) => { if (i > 1) return send(r, page("1.0.87")); r.writeHead(200, { "content-length": 9e5 }); r.write(page("1.0.87").slice(0, 5000)); setTimeout(() => r.destroy(), 20); });
  assert.equal(await d(), "1.0.87");
  // file tagliato ma dichiarato intero: non si accetta
  serve((q, r) => send(r, page("1.0.87").slice(0, -20))); await assert.rejects(d({ tries: 2 }), /not complete/);
  // il server smette di mandare dati
  serve((q, r) => { r.writeHead(200); r.write(page("1.0.87").slice(0, 5000)); }); await assert.rejects(d({ tries: 1, stall: 100 }), /stopped/);
  // la versione cade a cavallo di due pezzi, e l'ultimo pezzo è di un byte
  serve((q, r) => { const b = Buffer.from(page("1.0.87")); r.writeHead(200, { "content-length": b.length }); const at = b.indexOf("helios-ver") + 5; r.write(b.subarray(0, at)); setTimeout(() => { r.write(b.subarray(at, -1)); setTimeout(() => r.end(b.subarray(-1)), 20); }, 20); });
  assert.equal(await d({ tries: 1 }), "1.0.87");
  serve((q, r) => send(r, "<html>login</html>")); await assert.rejects(d({ tries: 2 })); // pagina di un hotel, errore del gateway
});

await test("scadenza della copia", async () => {
  const left = async (headers) => { serve((q, r) => send(r, page("1.0.87"), { headers })); return ((await downloadUpdate(url, "1.0.86", fast)).freshUntil - performance.now()) / 1000; };
  const near = (a, b) => assert.ok(Math.abs(a - b) < 2, `${a} ~ ${b}`);
  near(await left({ "cache-control": "public, max-age=60" }), 60);
  near(await left({ "cache-control": "public, max-age=60", age: "50" }), 10);
  near(await left({ "cache-control": "public, max-age=60", age: "500" }), 0);
  near(await left({ "cache-control": "no-store" }), 0);
  near(await left({}), 0);
});

srv.closeAllConnections();
srv.close();
console.log(`${n} gruppi di test passati`);
