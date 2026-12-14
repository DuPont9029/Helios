// Meta della settimana da yugiohmeta.com (API pubblica non documentata, la stessa delle sue pagine):
//  - /api/v1/deck-types/rankings: gli archetipi a podio nell'ultimo mese, con quanti mazzi (quota del meta);
//  - /api/v1/top-decks?deckType=<id>: le decklist a podio di un archetipo (Main/Extra/Side per nome di carta).
// Per ogni archetipo tra i primi si prende la decklist recente con il piazzamento migliore.
// Codice puro: lo usano lo script del build (scripts/build-meta.mjs, Node, senza CORS) e il client (src/data/meta.js,
// attraverso un proxy CORS). fetchJson(url) → JSON; codeOf(nome) → codice della carta o null.

export const META_API = "https://www.yugiohmeta.com/api/v1";
export const META_DECKS = 20;

/**
 * @returns {Promise<{ v, built, source, format, range, totalDecks, decks: [{ name, share, count, main, extra, side,
 *   event, date, placement, url }], missing: string[] }>}
 */
export async function fetchMeta({ fetchJson, codeOf, ocg = false, top = META_DECKS, onProgress = () => {} }) {
  const range = "Last 1 month";
  const q = (params) => new URLSearchParams(params).toString();
  const [rank] = await fetchJson(`${META_API}/deck-types/rankings?${q({ range, ocg: String(ocg), t3Only: "false", limit: "1" })}`);
  if (!rank?.deckTypes?.length) throw new Error("yugiohmeta: empty tier list");
  const total = rank.totalDecks || rank.deckTypes.reduce((a, b) => a + (b.decksCount ?? 0), 0);
  const types = rank.deckTypes.slice().sort((a, b) => b.decksCount - a.decksCount).slice(0, top);
  const missing = new Set();
  const decks = [];
  for (const [i, t] of types.entries()) {
    onProgress(`${i + 1}/${types.length} ${t.deckType.name}`);
    const list = await fetchJson(`${META_API}/top-decks?${q({ ocg: String(ocg), deckType: t.deckType._id, limit: "12", "sort[created]": "-1" })}`);
    const ok = (list ?? []).filter((d) => !d.illegal && !d.incomplete && d.main?.length);
    // La più recente tra quelle con il piazzamento migliore (le decklist arrivano dalla più recente).
    const best = ok.reduce((a, d) => (!a || (d.tournamentPlacement ?? 999) < (a.tournamentPlacement ?? 999) ? d : a), null);
    if (!best) continue;
    const lost = new Set();
    const part = (rows) => (rows ?? []).flatMap((r) => {
      const code = codeOf(r.card?.name);
      if (!code) {
        if (r.card?.name) {
          missing.add(r.card.name);
          lost.add(r.card.name);
        }
        return [];
      }
      return Array(Math.max(0, r.amount ?? 1)).fill(code);
    });
    decks.push({
      name: t.deckType.name,
      share: total ? t.decksCount / total : 0,
      count: t.decksCount,
      main: part(best.main),
      extra: part(best.extra),
      side: part(best.side),
      event: best.event?.name ?? "",
      date: (best.event?.date ?? best.created ?? "").slice(0, 10),
      placement: best.tournamentPlacement ?? null,
      url: best.url ? `https://www.yugiohmeta.com/top-decks${best.url}` : "",
      // carte della decklist che il database di Helios non ha ancora (uscite da poco): il mazzo è incompleto
      missing: [...lost],
    });
  }
  return {
    v: 1,
    built: new Date().toISOString(),
    source: "yugiohmeta.com",
    format: ocg ? "OCG" : "TCG",
    range,
    totalDecks: total,
    decks,
    missing: [...missing],
  };
}

/** Nome di carta → codice: nomi esatti, poi senza maiuscole e con apostrofi/virgolette normalizzati. */
export function nameResolver(cards) {
  const norm = (s) => String(s ?? "").toLowerCase().replace(/[’‘`]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();
  const exact = new Map();
  const loose = new Map();
  for (const c of cards) {
    // Il codice base (non gli artwork alternativi) e le carte ufficiali prima delle altre.
    if (c.alias && Math.abs(c.alias - c.code) < 20) continue;
    if (!exact.has(c.name) || (c.source === 0 && exact.get(c.name).source !== 0)) exact.set(c.name, c);
    if (!loose.has(norm(c.name))) loose.set(norm(c.name), c);
  }
  return (name) => (exact.get(name) ?? loose.get(norm(name)))?.code ?? null;
}
