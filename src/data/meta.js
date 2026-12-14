// Meta della settimana per Card Tools: quello del build (data/meta.json, scaricato dalle GitHub Action con
// scripts/build-meta.mjs) oppure quello riscaricato dal browser con "Reload the meta" attraverso il proxy CORS delle
// impostazioni (yugiohmeta.com non manda l'header CORS). Si usa il più recente dei due.
import { db } from "./db.js";
import { settings } from "./settings.js";
import { fetchMeta, nameResolver } from "./meta-fetch.js";

const KEY = "ygoweb.meta";

function local() {
  try {
    return JSON.parse(localStorage.getItem(KEY) || "null");
  } catch {
    return null;
  }
}

/** Meta di un formato ("TCG"/"OCG"): { built, decks: [...], source } o null. */
export function currentMeta(format = settings.metaFormat || "TCG") {
  const a = db.meta?.[format] ?? null;
  const b = local()?.[format] ?? null;
  if (!a || !b) return a ?? b;
  return new Date(b.built) > new Date(a.built) ? b : a;
}

/** Indirizzo del proxy per un URL: {url} = URL codificato; senza {url} si aggiunge in fondo. */
export function proxied(url, template = settings.corsProxy) {
  const t = String(template ?? "").trim();
  if (!t) return null;
  return t.includes("{url}") ? t.replaceAll("{url}", encodeURIComponent(url)) : t + encodeURIComponent(url);
}

/**
 * Riscarica il meta da yugiohmeta.com attraverso il proxy CORS (una richiesta alla volta: i proxy gratuiti hanno un
 * limite al minuto) e lo salva in locale. Errore leggibile se il proxy manca o rifiuta.
 */
export async function reloadMeta(format = settings.metaFormat || "TCG", onProgress = () => {}) {
  if (!proxied("x")) throw new Error("Set a CORS proxy in Settings → Card Tools first.");
  const key = String(settings.corsProxyKey ?? "").trim();
  const fetchJson = async (url) => {
    const r = await fetch(proxied(url), { headers: key ? { "X-API-Key": key } : {} });
    if (r.status === 401 || r.status === 403) throw new Error(`The CORS proxy refused the request (HTTP ${r.status}): check the proxy key in Settings → Card Tools.`);
    if (r.status === 429) throw new Error("The CORS proxy limit was reached (HTTP 429): try again in a minute.");
    if (!r.ok) throw new Error(`CORS proxy: HTTP ${r.status}`);
    const text = await r.text();
    try {
      return JSON.parse(text);
    } catch {
      throw new Error("The CORS proxy did not return the yugiohmeta data (not JSON).");
    }
  };
  const meta = await fetchMeta({ fetchJson, codeOf: nameResolver(db.list), ocg: format === "OCG", onProgress });
  if (!meta.decks.length) throw new Error("yugiohmeta returned no decks.");
  const all = local() ?? {};
  all[format] = meta;
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    /* storage pieno: il meta vale solo per questa sessione */
  }
  return meta;
}
