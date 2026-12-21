// Registro locale delle modifiche a mazzi, combo e spreadsheet, per il backup sul profilo Nostr
// (net/profile-sync.js). Ogni elemento ha una chiave "tipo:id" (deck, combo, sheet) e l'ora dell'ultima modifica
// fatta in questo browser; le cancellazioni restano come "lapidi" così non ricompaiono dagli altri browser.
//
// I salvataggi passano da mergeForSave: le pagine tengono in memoria la loro copia dell'elenco, e il backup può
// ripristinare elementi mentre sono aperte. Per non perderli, chi salva non cancella mai per omissione (si cancella
// solo con forgetItems) e parte dall'elenco salvato adesso cambiando solo i suoi elementi: quello che arriva qui diverso
// dal salvato è voluto, anche se è uguale a com'era prima di un ripristino.

const TIMES = "ygoweb.syncTimes"; // { "tipo:id": ms }
const DELETED = "ygoweb.syncDeleted"; // { "tipo:id": { at, sent } }

const read = (k) => {
  try {
    const v = JSON.parse(localStorage.getItem(k) || "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
};
const write = (k, v) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* storage non disponibile */
  }
};

export const syncTimes = () => read(TIMES);
export const syncDeleted = () => read(DELETED);
export const setSyncTimes = (v) => write(TIMES, v);
export const setSyncDeleted = (v) => write(DELETED, v);

const changed = (detail) => window.dispatchEvent(new CustomEvent("helios-store-change", { detail }));

/** Salvataggio non riuscito (spazio del browser pieno o bloccato): main.js lo dice al giocatore. */
export function storeFailed(what, error) {
  console.warn(`failed to save ${what}`, error);
  window.dispatchEvent(new CustomEvent("helios-store-error", { detail: { message: `The ${what} could not be saved: the browser storage is full or blocked. Free some space (e.g. delete old replays) and save again.` } }));
}

// Archivi modificati in un'altra scheda del browser: le pagine aperte li rileggono come dopo un ripristino dal profilo.
const SHARED_KEYS = new Set(["ygoweb.decks", "ygoweb.combos"]);
globalThis.window?.addEventListener?.("storage", (e) => {
  if (SHARED_KEYS.has(e.key)) window.dispatchEvent(new CustomEvent("helios-store-synced", { detail: { otherTab: true, key: e.key } }));
});

const contents = (item) => JSON.stringify(item);
/** Come sono gli elementi appena letti: { id: contenuto }, da passare a rebaseItems. */
export const snapshotItems = (list) => new Map((list ?? []).filter((x) => x?.id).map((x) => [x.id, contents(x)]));

/**
 * Riporta l'elenco tenuto in memoria da una pagina (list, modificato sul posto) a quello salvato adesso (stored), che
 * un'altra scheda può aver cambiato dopo la lettura (base, vedi snapshotItems): gli elementi non toccati qui prendono
 * la versione salvata o spariscono se sono stati cancellati (forgetItems: se mancano e basta restano, es. archivio
 * illeggibile), quelli modificati qui restano, quelli nuovi si aggiungono.
 * Gli oggetti restano gli stessi (le pagine li tengono aperti). Restituisce la nuova base.
 */
export function rebaseItems(type, list, base, stored) {
  const dead = syncDeleted();
  const saved = new Map((stored ?? []).filter((x) => x?.id).map((x) => [x.id, x]));
  const have = new Set(list.map((x) => x?.id));
  for (let i = list.length - 1; i >= 0; i--) {
    const item = list[i];
    if (!item?.id || !base.has(item.id) || contents(item) !== base.get(item.id)) continue;
    const now = saved.get(item.id);
    if (!now) {
      if (dead[`${type}:${item.id}`]) list.splice(i, 1);
    } else if (contents(now) !== base.get(item.id)) {
      for (const k of Object.keys(item)) delete item[k];
      Object.assign(item, structuredClone(now));
    }
  }
  for (const [id, item] of saved) if (!have.has(id) && !dead[`${type}:${id}`]) list.push(structuredClone(item));
  return snapshotItems(stored);
}

/**
 * L'elenco da salvare per il tipo indicato: quello nuovo, più gli elementi già salvati che mancano (non cancellati
 * esplicitamente). write(elenco) lo scrive (se non riesce lancia un errore e non si registra niente); poi si segna
 * l'ora degli elementi nuovi o modificati e si avvisa il backup.
 */
export function mergeForSave(type, prev, next, write) {
  const times = syncTimes();
  const dead = syncDeleted();
  const before = new Map((prev ?? []).filter((x) => x?.id).map((x) => [x.id, x]));
  const out = [];
  const ids = new Set();
  const touched = [];
  for (const item of next) {
    if (!item?.id) {
      out.push(item);
      continue;
    }
    const key = `${type}:${item.id}`;
    ids.add(item.id);
    const json = JSON.stringify(item);
    const old = before.get(item.id);
    out.push(item);
    if (!old || JSON.stringify(old) !== json) {
      times[key] = Date.now();
      delete dead[key];
      touched.push(item.id);
    }
  }
  for (const [id, old] of before) if (!ids.has(id) && !dead[`${type}:${id}`]) out.push(old);
  write?.(out);
  if (touched.length) {
    setSyncTimes(times);
    setSyncDeleted(dead);
    for (const id of touched) changed({ type, id });
  }
  return out;
}

/**
 * Impostazioni salvate con il profilo (aspetto: sleeve, gemme Pendulum, Moai). Ognuna è un elemento "setting:nome";
 * tornare a null equivale a cancellarla.
 */
// xmrBirthdays: { indirizzo Monero: blocco da cui cercare i fondi } (ui/wallets.js), uguale su tutti i browser
export const SYNCED_SETTINGS = ["sleeve", "pendulumIcon", "moai", "xmrBirthdays"];

/** Da settings.js quando cambia un'impostazione sincronizzata. */
export function settingChanged(key, before, after) {
  if (JSON.stringify(before ?? null) === JSON.stringify(after ?? null)) return;
  if (after == null) return forgetItems("setting", [key]);
  const times = syncTimes();
  const dead = syncDeleted();
  times[`setting:${key}`] = Date.now();
  delete dead[`setting:${key}`];
  setSyncTimes(times);
  setSyncDeleted(dead);
  changed({ type: "setting", id: key });
}

/** Cancellazione esplicita: da fare prima di salvare l'elenco senza quegli elementi. */
export function forgetItems(type, ids) {
  const times = syncTimes();
  const dead = syncDeleted();
  const at = Date.now();
  for (const id of ids) {
    const key = `${type}:${id}`;
    delete times[key];
    dead[key] = { at, sent: false };
  }
  setSyncTimes(times);
  setSyncDeleted(dead);
  for (const id of ids) changed({ type, id, deleted: true });
}
