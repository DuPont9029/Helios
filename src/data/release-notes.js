// Note di versione: si leggono dalle release di GitHub e, se GitHub non risponde o la release non c'è ancora, da
// CHANGELOG.md incorporato nel build. Lo stesso CHANGELOG.md diventa il testo della release
// (scripts/release-notes.mjs, usato da .github/workflows/standalone.yml). Senza import: lo usa anche Node.

export const RELEASES_API = "https://api.github.com/repos/DuPont9029/Helios/releases?per_page=30";
/** Nel testo della release divide le novità (sopra) dalle istruzioni per il download (sotto). */
export const DOWNLOAD_MARK = "<!-- download -->";
/** Prima versione con le novità nella release: quelle prima hanno tutte lo stesso testo generico. */
export const FIRST_NOTES = "1.0.86";

/** "v1.0.86-beta" → "1.0.86"; null se non è una versione. */
export const cleanVersion = (v) => String(v ?? "").trim().match(/^v?(\d+\.\d+\.\d+)(?![\d.])/)?.[1] ?? null;

/** < 0 se a è più vecchia di b, 0 se sono uguali, > 0 se è più nuova. */
export function compareVersions(a, b) {
  const [x, y] = [a, b].map((v) => (cleanVersion(v) ?? "0.0.0").split(".").map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

/** CHANGELOG.md → Map versione → testo ("## 1.0.86" apre la sezione di una versione). */
export function parseChangelog(text) {
  const out = new Map();
  let lines = null;
  for (const line of String(text ?? "").replace(/\r\n?/g, "\n").split("\n")) {
    const v = /^## /.test(line) ? cleanVersion(line.slice(3)) : null;
    if (v) out.set(v, (lines = []));
    else lines?.push(line);
  }
  return new Map([...out].map(([v, l]) => [v, l.join("\n").trim()]).filter(([, t]) => t));
}

/** Release di GitHub → [{ version, notes, download }], dalla più nuova. download = indirizzo di Helios.html, se c'è. */
export function parseReleases(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((r) => r && !r.draft && cleanVersion(r.tag_name))
    .map((r) => {
      const version = cleanVersion(r.tag_name);
      const text = compareVersions(version, FIRST_NOTES) < 0 ? "" : String(r.body ?? "").split(DOWNLOAD_MARK)[0];
      const file = Array.isArray(r.assets) ? r.assets.find((a) => a?.name === "Helios.html" && a.state !== "starter") : null;
      const url = String(file?.browser_download_url ?? "");
      return { version, notes: text.replace(/<!--[\s\S]*?-->/g, "").trim(), download: /^https:\/\/github\.com\//.test(url) ? url : null };
    })
    .sort((a, b) => compareVersions(b.version, a.version));
}

export async function fetchReleases({ ms = 6000 } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    const res = await fetch(RELEASES_API, { headers: { Accept: "application/vnd.github+json" }, signal: ctl.signal });
    if (!res.ok) throw new Error(`GitHub: HTTP ${res.status}`);
    return parseReleases(await res.json());
  } finally {
    clearTimeout(timer);
  }
}

/** Le novità dopo la versione `from` (null = solo quelle di `to`) fino a `to`: [{ version, notes }], dalla più nuova. */
export function notesBetween(from, to, releases, bundled) {
  const all = new Map(bundled);
  for (const r of releases) if (r.notes) all.set(r.version, r.notes);
  return [...all]
    .map(([version, notes]) => ({ version, notes }))
    .filter(({ version: v }) => compareVersions(v, to) <= 0 && (from ? compareVersions(v, from) > 0 : compareVersions(v, to) === 0))
    .sort((a, b) => compareVersions(b.version, a.version));
}
