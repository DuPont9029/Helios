// Lettura dai relay sapendo chi ha risposto davvero. pool.querySync di nostr-tools restituisce un elenco vuoto sia
// quando non c'è niente sia quando i relay non rispondono, e una pagina sola anche se il relay ne ha altre: chi poi
// pubblica rischia di coprire dati più recenti che non ha visto. Qui si legge un relay alla volta: chi scrive pubblica
// solo su quelli letti per intero (gli altri tengono quello che hanno, si allineano alla volta dopo).
const MAX_PAGES = 200;
const PAGE = 5000; // chiesti per pagina: ogni relay ha il suo massimo (di solito 500), non si sa prima

/**
 * Tutte le pagine di un relay, dalla più recente: page(until) → eventi, o null se non risponde. onEvents(eventi) a ogni pagina. true se si è arrivati in fondo.
 */
export async function readPages(page, onEvents, { maxPages = MAX_PAGES } = {}) {
  const seen = new Set();
  let until;
  let biggest = 0;
  let gap = false;
  for (let n = 0; n < maxPages; n++) {
    const events = await page(until);
    if (!events) return false;
    if (!events.length) return !gap;
    onEvents(events);
    let fresh = 0;
    let oldest = Infinity;
    for (const ev of events) {
      if (!seen.has(ev.id)) fresh++;
      seen.add(ev.id);
      if (Number.isFinite(ev.created_at)) oldest = Math.min(oldest, ev.created_at);
    }
    // date che mancano, o un relay che non tiene conto di "until": non si arriverebbe mai in fondo
    if (!Number.isFinite(oldest) || (until !== undefined && events.every((ev) => ev.created_at > until))) return false;
    // La pagina dopo riparte dallo stesso secondo (può averne altri); se non porta niente di nuovo si va oltre.
    if (fresh) until = oldest;
    else if (events.length < biggest) return !gap;
    else {
      if (events.length >= 100) gap = true; // un secondo solo riempie la pagina: può averne altri che non si vedono
      until = oldest - 1;
    }
    biggest = Math.max(biggest, events.length);
  }
  return false;
}

/** Una richiesta a un relay del pool: gli eventi (firme già verificate), o null se non risponde fino in fondo. */
function ask(relay, filter, ms) {
  return new Promise((resolve) => {
    const events = [];
    let sub = null;
    let over = false;
    const done = (v) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      resolve(v);
      sub?.close();
    };
    const timer = setTimeout(() => done(null), ms);
    try {
      sub = relay.subscribe([filter], {
        onevent: (ev) => events.push(ev),
        oninvalidevent: () => {},
        oneose: () => done(events),
        onclose: () => done(null),
        eoseTimeout: ms + 5000, // il "fine" finto di nostr-tools non deve arrivare prima del nostro timeout
      });
      if (over) sub.close();
    } catch {
      done(null);
    }
  });
}

/**
 * Legge `filter` da ogni relay. paged: tutte le pagine (elenchi lunghi). Restituisce { byRelay: Map url → eventi (solo i
 * relay letti fino in fondo), events (tutti quelli arrivati, senza doppioni), all: hanno risposto tutti }.
 */
export async function readRelays(pool, urls, filter, { ms = 7000, paged = false } = {}) {
  const list = [...new Set(urls)];
  const byRelay = new Map();
  const events = new Map();
  await Promise.all(list.map(async (url) => {
    const got = new Map();
    const keep = (evs) => { for (const ev of evs) { got.set(ev.id, ev); events.set(ev.id, ev); } };
    try {
      const relay = await pool.ensureRelay(url, { connectionTimeout: Math.min(ms, 6000) });
      const page = (until) => ask(relay, { ...filter, ...(paged ? { limit: PAGE } : {}), ...(until === undefined ? {} : { until }) }, ms);
      let ok;
      if (paged) ok = await readPages(page, keep);
      else {
        const evs = await page();
        if (evs) keep(evs);
        ok = !!evs;
      }
      if (ok) byRelay.set(url, [...got.values()]);
    } catch {
      /* relay irraggiungibile: non è tra quelli letti */
    }
  }));
  return { byRelay, events: [...events.values()], all: byRelay.size === list.length };
}

/** Pubblica un evento su un relay solo: true se l'ha accettato. */
export async function publishTo(pool, url, ev) {
  const [r] = await Promise.allSettled(pool.publish([url], ev, { maxWait: 6000 }));
  return r.status === "fulfilled";
}
