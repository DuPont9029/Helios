// Profilo pubblico del giocatore (la sua "scheda"): un evento NIP-78 (kind 30078) sostituibile, firmato con la chiave
// del giocatore e NON cifrato, sui relay della classifica. Chiunque conosca la chiave pubblica (amici, avversari,
// classifica) lo legge: nome, immagine, una frase, i mazzi giocati online e, solo se il giocatore lo sceglie, gli
// indirizzi ETH e XMR per ricevere crypto. Non è il profilo Nostr (kind 0): chi usa la stessa chiave altrove non se lo
// vede sovrascrivere.
import { SimplePool } from "nostr-tools/pool";
import { finalizeEvent, verifyEvent } from "nostr-tools/pure";
import { settings } from "../data/settings.js";
import { identity, fromHex, sha256Hex, canonical } from "./identity.js";
import { eloRelays } from "./elo.js";
import { sharedPool } from "./social.js";
import { namesActive } from "./names.js";
import { readRelays, publishTo } from "./relay-read.js";

const KIND = 30078;
const D = "helios-public-profile";
const TAG = "helios-profile-v1";
// Codice breve della scheda (link https://…/#p/<codice>): i primi 10 caratteri della chiave, anche come tag
// dell'evento ("helios-p-<codice>"), così i relay la trovano senza la chiave intera.
const CODE_TAG = "helios-p-";
export const profileCode = (pk) => String(pk).slice(0, 10);
const PLAYED = "ygoweb.playedDecks"; // mazzi giocati online: [{ key, name, main, extra, side, cover, games, at }]
const PUBLISHED = "ygoweb.publicProfileHash"; // impronta dell'ultima scheda pubblicata dalle versioni prima di BASE
const BASE = "ygoweb.publicProfileBase"; // { pk, updated, p }: l'ultima scheda pubblicata o presa dai relay da questo browser
export const MAX_AVATAR = 60000; // caratteri del data URL (l'evento resta sotto i 64 KB dei relay)
export const MAX_DECKS = 3; // mazzi sulla scheda (e sulla card NFT, contracts/HeliosNames.sol)
const HEX64 = /^[0-9a-f]{64}$/;
const AVATAR_RE = /^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/]+=*$/;
const XMR_RE = /^[48][1-9A-HJ-NP-Za-km-z]{94}$/;

const DEFAULT_COLOR = "#38c6ff";
const DEFAULT_PATTERN = "rays";

let ownPool = null;
const pool = () => sharedPool() ?? (ownPool ??= new SimplePool({ enablePing: true, enableReconnect: true }));
const now = () => Math.floor(Date.now() / 1000);

const codes = (v, max) => (Array.isArray(v) ? v.filter((c) => Number.isInteger(c) && c > 0 && c < 2 ** 31).slice(0, max) : []);
const str = (v, n) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, n) : "");

/** Profilo pulito (anche quello che arriva dai relay, scritto da chiunque). */
export function cleanProfile(v) {
  if (!v || typeof v !== "object") return null;
  // per ricevere crypto solo Monero (le schede vecchie con l'indirizzo ETH lo perdono qui)
  const wallets = {};
  if (XMR_RE.test(v.wallets?.xmr ?? "")) wallets.xmr = v.wallets.xmr;
  const pattern = ["rays", "grid", "waves", "hex", "stars", "plain"].includes(v.theme?.pattern) ? v.theme.pattern : "rays";
  const theme = /^#[0-9a-f]{6}$/i.test(v.theme?.color ?? "") ? { color: v.theme.color.toLowerCase(), pattern } : { color: "", pattern };
  return {
    name: str(v.name, 24) || "Duelist",
    // username on-chain dichiarato da chi firma il profilo (net/names.js lo confronta con il registro)
    username: /^[A-Za-z0-9_]{3,20}$/.test(v.username ?? "") ? v.username : "",
    wallet: /^0x[0-9a-fA-F]{40}$/.test(v.wallet ?? "") ? v.wallet : "",
    avatar: typeof v.avatar === "string" && v.avatar.length <= MAX_AVATAR && AVATAR_RE.test(v.avatar) ? v.avatar : "",
    bio: str(v.bio, 160),
    wallets,
    theme,
    decks: (Array.isArray(v.decks) ? v.decks : []).slice(0, MAX_DECKS).map((d) => ({
      name: str(d?.name, 40) || "Deck",
      main: codes(d?.main, 60), extra: codes(d?.extra, 15), side: codes(d?.side, 15),
      cover: Number.isInteger(d?.cover) ? d.cover : null,
      games: Number.isInteger(d?.games) && d.games >= 0 ? Math.min(d.games, 1e6) : 0,
      at: Number.isFinite(d?.at) ? d.at : 0,
    })).filter((d) => d.main.length || d.extra.length),
    // per gli altri browser dello stesso profilo: mazzi nascosti, e mazzi scelti o giocati di recente (null = non si sa,
    // scheda di una versione prima)
    hideDecks: v.hideDecks === true,
    autoDecks: typeof v.autoDecks === "boolean" ? v.autoDecks : null,
    updated: Number.isFinite(v.updated) ? v.updated : 0,
  };
}

// ---------------------------------------------------------------- mazzi giocati

const readPlayed = () => {
  try {
    const v = JSON.parse(localStorage.getItem(PLAYED) || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

/** Un mazzo usato in una partita online: va nella scheda (i più giocati di recente). */
export async function recordPlayedDeck(deck) {
  if (!deck?.main?.length) return;
  const key = await sha256Hex(canonical({ main: [...deck.main].sort(), extra: [...(deck.extra ?? [])].sort() }));
  const list = readPlayed();
  const old = list.find((d) => d.key === key);
  const entry = { key, name: str(deck.name, 40) || "Deck", main: [...deck.main], extra: [...(deck.extra ?? [])], side: [...(deck.side ?? [])], cover: deck.cover ?? null, games: (old?.games ?? 0) + 1, at: Date.now() };
  const next = [entry, ...list.filter((d) => d.key !== key)].slice(0, 20);
  try {
    localStorage.setItem(PLAYED, JSON.stringify(next));
  } catch {
    /* storage pieno */
  }
  schedulePublish();
}

/** I mazzi giocati online, dal più recente. */
export function playedDecks() {
  return readPlayed().sort((a, b) => b.at - a.at).slice(0, 20);
}

/**
 * I mazzi della scheda (e della card NFT): quelli scelti dal giocatore (settings.cardDecks), altrimenti i 3 giocati
 * online più di recente.
 */
export function cardDecks() {
  const chosen = Array.isArray(settings.cardDecks) ? settings.cardDecks.filter((d) => d?.main?.length) : [];
  if (chosen.length) {
    // le partite giocate con lo stesso mazzo restano contate
    const played = readPlayed();
    return chosen.slice(0, MAX_DECKS).map((d) => ({ ...d, games: played.find((p) => p.name === d.name && p.main.length === d.main.length)?.games ?? 0 }));
  }
  return playedDecks().slice(0, MAX_DECKS);
}

export function forgetPlayedDecks() {
  try {
    localStorage.removeItem(PLAYED);
  } catch {
    /* niente */
  }
  schedulePublish();
}

// ---------------------------------------------------------------- pubblicazione

/** Il proprio profilo come lo vedono gli altri. */
export async function myProfile() {
  const p = { name: settings.name, username: settings.username || "", wallet: settings.usernameWallet || "", avatar: settings.avatar || "", bio: settings.bio || "", wallets: {}, theme: { color: settings.cardColor || DEFAULT_COLOR, pattern: settings.cardPattern || DEFAULT_PATTERN }, decks: [], updated: Date.now() };
  p.hideDecks = settings.profileShowDecks === false;
  p.autoDecks = !(Array.isArray(settings.cardDecks) && settings.cardDecks.some((d) => d?.main?.length));
  if (!p.hideDecks) p.decks = cardDecks();
  if (settings.profileShowWallets) {
    const { seed, pk } = identity();
    if (seed) {
      const { bip39Seed, moneroWallet } = await import("./wallets.js");
      p.wallets = { xmr: moneroWallet(bip39Seed(seed)).address };
    } else p.wallets = readBase(pk)?.p.wallets ?? {}; // senza parole l'indirizzo non si ricava: resta quello pubblicato
  }
  return cleanProfile(p);
}

let timer = 0;
/** Ripubblica il profilo fra poco (le modifiche ravvicinate vanno in un evento solo). */
export function schedulePublish(ms = 1500) {
  clearTimeout(timer);
  timer = setTimeout(() => {
    timer = 0;
    publishProfile().catch(() => {});
  }, ms);
}

/**
 * Pubblica la scheda se è cambiata. Prima si legge quella sui relay: se un altro browser l'ha cambiata dopo di questo si
 * tengono le sue modifiche e, sopra, quelle fatte qui (mai i valori vecchi di questo browser). Restituisce i relay che
 * l'hanno presa, -1 se era già uguale, 0 se non si è potuto (si riprova da soli).
 */
export function publishProfile() {
  job = job.catch(() => {}).then(syncCard);
  return job;
}
let job = Promise.resolve();

// ---------------------------------------------------------------- lettura

const cache = new Map(); // pk → { at, profile }
const pending = new Map();
const TTL = 5 * 60 * 1000;

/** Profilo pubblico di un giocatore (null se non ne ha uno). */
export function fetchProfile(pk, { fresh = false } = {}) {
  if (!HEX64.test(pk ?? "")) return Promise.resolve(null);
  const c = cache.get(pk);
  if (!fresh && c && Date.now() - c.at < TTL) return Promise.resolve(c.profile);
  if (pending.has(pk)) return pending.get(pk);
  const job = (async () => {
    const evs = await pool().querySync(eloRelays(), { kinds: [KIND], authors: [pk], "#d": [D] }, { maxWait: 5000 }).catch(() => []);
    let best = null;
    for (const ev of evs) if (ev.pubkey === pk && verifyEvent(ev) && (!best || ev.created_at > best.created_at)) best = ev;
    let profile = null;
    try {
      profile = best ? cleanProfile(JSON.parse(best.content)) : null;
    } catch {
      profile = null;
    }
    cache.set(pk, { at: Date.now(), profile });
    return profile;
  })().finally(() => pending.delete(pk));
  pending.set(pk, job);
  return job;
}

/** Giocatore dal codice breve del link: { pk, profile } o null (se più giocatori hanno lo stesso codice, il più recente). */
export async function findProfileByCode(code) {
  if (!/^[0-9a-f]{10}$/.test(code)) return null;
  const evs = await pool().querySync(eloRelays(), { kinds: [KIND], "#t": [CODE_TAG + code], "#d": [D] }, { maxWait: 6000 }).catch(() => []);
  let best = null;
  for (const ev of evs) if (ev.pubkey.startsWith(code) && verifyEvent(ev) && (!best || ev.created_at > best.created_at)) best = ev;
  if (!best) return null;
  let profile = null;
  try {
    profile = cleanProfile(JSON.parse(best.content));
  } catch {
    profile = null;
  }
  cache.set(best.pubkey, { at: Date.now(), profile });
  return { pk: best.pubkey, profile };
}

/** Profili di più giocatori insieme (una richiesta sola ai relay), per gli elenchi: pk → profilo. */
export async function fetchProfiles(pks) {
  const want = [...new Set(pks.filter((pk) => HEX64.test(pk ?? "")))].filter((pk) => { const c = cache.get(pk); return !c || Date.now() - c.at >= TTL; });
  if (want.length) {
    const evs = await pool().querySync(eloRelays(), { kinds: [KIND], authors: want, "#d": [D] }, { maxWait: 5000 }).catch(() => []);
    const best = new Map();
    for (const ev of evs) if (want.includes(ev.pubkey) && verifyEvent(ev) && (!best.has(ev.pubkey) || ev.created_at > best.get(ev.pubkey).created_at)) best.set(ev.pubkey, ev);
    for (const pk of want) {
      let profile = null;
      try {
        profile = best.has(pk) ? cleanProfile(JSON.parse(best.get(pk).content)) : null;
      } catch {
        profile = null;
      }
      cache.set(pk, { at: Date.now(), profile });
    }
  }
  return new Map(pks.map((pk) => [pk, cache.get(pk)?.profile ?? null]));
}

/** Profilo già scaricato (senza rete), per disegnare subito gli elenchi. */
export const cachedProfile = (pk) => cache.get(pk)?.profile ?? null;

// ---------------------------------------------------------------- la propria scheda, tra più browser

const plainDecks = (p) => p.decks.map(({ name, main, extra, side, cover }) => ({ name, main, extra, side, cover }));
const sameContent = (a, b) => {
  const pick = (p) => p && { name: p.name, username: p.username, wallet: p.wallet, avatar: p.avatar, bio: p.bio, wallets: p.wallets, theme: p.theme, decks: p.decks.map(({ at, ...d }) => d), hideDecks: p.hideDecks, autoDecks: p.autoDecks };
  return canonical(pick(a)) === canonical(pick(b));
};

/** Ultima scheda di questo profilo pubblicata o presa da questo browser: dice che cosa è stato cambiato qui dopo. */
function readBase(pk) {
  try {
    const v = JSON.parse(localStorage.getItem(BASE) || "null");
    const p = v?.pk === pk ? cleanProfile(v.p) : null;
    return p ? { updated: Number(v.updated) || 0, p } : null;
  } catch {
    return null;
  }
}
function writeBase(pk, updated, p) {
  try {
    localStorage.setItem(BASE, JSON.stringify({ pk, updated, p }));
  } catch {
    /* storage pieno: la prossima volta vale quella dei relay */
  }
}

// La scheda com'era aprendo Helios: senza BASE (versione appena aggiornata, browser nuovo) le modifiche si contano da qui.
let atStart = myProfile().catch(() => null);

/** Senza BASE: { updated: 0, p, clean }. clean: è proprio quella che questo browser aveva pubblicato l'ultima volta. */
async function firstBase(pk) {
  const p = (await atStart) ?? (await myProfile());
  const { updated, hideDecks, autoDecks, ...content } = p;
  let clean = false;
  try {
    clean = localStorage.getItem(PUBLISHED) === (await sha256Hex(canonical({ ...content, pk, tags: 2 })));
  } catch {
    /* non si sa */
  }
  return { updated: 0, p, clean };
}

// Le parti della scheda che si scelgono: come si confrontano, quando sono vuote e come si prendono dai relay.
const PARTS = {
  // senza username il nome provvisorio non è una scelta
  name: { of: (p) => (p.username ? [p.username, p.wallet] : namesActive() ? "" : p.name), empty: (p) => !p.username, take: (p) => { settings.username = p.username; settings.usernameWallet = p.wallet; if (p.username || !namesActive()) settings.name = p.name; } },
  avatar: { of: (p) => p.avatar, empty: (p) => !p.avatar, take: (p) => { settings.avatar = p.avatar; } },
  bio: { of: (p) => p.bio, empty: (p) => !p.bio, take: (p) => { settings.bio = p.bio; } },
  theme: { of: (p) => [p.theme.color || DEFAULT_COLOR, p.theme.pattern], empty: () => false, take: (p) => { settings.cardColor = p.theme.color || DEFAULT_COLOR; settings.cardPattern = p.theme.pattern; } },
  wallets: { of: (p) => p.wallets, empty: () => false, take: (p) => { settings.profileShowWallets = !!p.wallets.xmr; } },
  // i mazzi giocati cambiano da soli: contano come scelta solo quelli scelti, o nasconderli
  decks: { of: (p) => (p.hideDecks ? "hidden" : p.autoDecks ? "auto" : plainDecks(p)), empty: (p) => !p.decks.length && !p.hideDecks, take: takeDecks },
};

function takeDecks(p, keys) {
  // scheda di una versione prima senza mazzi: nascosti (se questo browser ne mostrerebbe)
  const hidden = p.hideDecks || (p.autoDecks === null && !p.decks.length && cardDecks().length > 0);
  settings.profileShowDecks = !hidden;
  if (!p.decks.length) {
    if (p.autoDecks) settings.cardDecks = [];
    return;
  }
  // versione prima: giocati di recente se hanno tutti delle partite e ore diverse, se no scelti dal giocatore
  const auto = p.autoDecks ?? (p.decks.length > 1 && p.decks.every((d) => d.games > 0) && new Set(p.decks.map((d) => d.at)).size === p.decks.length);
  settings.cardDecks = auto ? [] : p.decks.map(({ games, ...d }) => d);
  const played = new Map(readPlayed().map((d) => [d.key, d]));
  p.decks.forEach((d, i) => {
    if (!d.games && !auto) return;
    const old = played.get(keys[i]);
    played.set(keys[i], old && old.at >= d.at ? { ...old, games: Math.max(old.games, d.games) } : { ...d, key: keys[i], games: Math.max(old?.games ?? 0, d.games) });
  });
  try {
    localStorage.setItem(PLAYED, JSON.stringify([...played.values()].sort((a, b) => b.at - a.at).slice(0, 20)));
  } catch {
    /* storage pieno */
  }
}
const deckKey = (d) => sha256Hex(canonical({ main: [...d.main].sort(), extra: [...(d.extra ?? [])].sort() }));

/** Prende dalla scheda dei relay, più recente di base, tutto quello che non è stato cambiato qui dopo base. */
async function takeRemote(remote, base) {
  const { pk } = identity();
  const keys = await Promise.all(remote.decks.map(deckKey));
  const mine = await myProfile();
  if (identity().pk !== pk) return;
  let name = false;
  for (const [k, part] of Object.entries(PARTS)) {
    const [here, there, was] = [mine, remote, base.p].map((p) => canonical(part.of(p)));
    if (here === there) continue;
    // username non più valido qui (l'ha tolto il controllo sul registro), ma cambiato altrove
    const renamed = k === "name" && part.empty(mine) && !part.empty(remote) && there !== was;
    if (here !== was && !renamed) continue;
    // non si sa se questo browser fosse allineato: una parte vuota (scheda svuotata da un vecchio errore) non toglie niente
    if (!base.updated && !base.clean && part.empty(remote) && !part.empty(mine)) continue;
    part.take(remote, keys);
    if (k === "name") name = true;
  }
  // lo username preso deve essere davvero di questa chiave
  if (name && settings.username) await import("./names.js").then((n) => n.checkMyUsername()).catch(() => {});
  window.dispatchEvent(new CustomEvent("helios-account"));
}

async function syncCard() {
  const { pk, sk, made } = identity();
  const urls = eloRelays();
  const { byRelay, events, all } = await readRelays(pool(), urls, { kinds: [KIND], authors: [pk], "#d": [D] }, { ms: 5000 });
  if (identity().pk !== pk) return 0;
  const newest = (evs) => evs.filter((ev) => ev.pubkey === pk && verifyEvent(ev)).reduce((a, b) => (!a || b.created_at > a.created_at ? b : a), null);
  const open = (ev) => {
    try {
      return ev ? cleanProfile(JSON.parse(ev.content)) : null;
    } catch {
      return null;
    }
  };
  const last = newest(events);
  const remote = open(last);
  let base = readBase(pk);
  // Nessuna scheda trovata e questo browser non ne ha mai pubblicata una: se non hanno risposto tutti può essercene una
  // vera (una scheda vuota la coprirebbe). Si riprova.
  if (!byRelay.size || (!last && !base && !all && !(made && byRelay.size > urls.length / 2))) {
    if (!timer) schedulePublish(60000);
    return 0;
  }
  base ??= await firstBase(pk);
  if (remote && remote.updated > base.updated) {
    await takeRemote(remote, base);
    if (identity().pk !== pk) return 0;
    writeBase(pk, remote.updated, remote);
  }
  const p = await myProfile();
  if (identity().pk !== pk) return 0;
  cache.set(pk, { at: Date.now(), profile: p });
  // solo sui relay letti, e solo dove non è già così
  const missing = [...byRelay].filter(([, evs]) => { const there = open(newest(evs)); return !there || !sameContent(there, p); }).map(([url]) => url);
  if (!missing.length) return -1;
  p.updated = remote && sameContent(remote, p) ? remote.updated : Math.max(Date.now(), (remote?.updated ?? 0) + 1);
  const created = Math.max(now(), (last?.created_at ?? 0) + 1);
  const ev = finalizeEvent({ kind: KIND, created_at: created, tags: [["d", D], ["t", TAG], ["t", CODE_TAG + profileCode(pk)]], content: JSON.stringify({ v: 1, ...p }) }, fromHex(sk));
  const n = (await Promise.all(missing.map((url) => publishTo(pool(), url, ev)))).filter(Boolean).length;
  if (n && identity().pk === pk) writeBase(pk, p.updated, p);
  return n;
}

/**
 * All'avvio: la scheda di questo browser e quella sui relay si allineano. Un browser nuovo prende tutto da quella
 * pubblicata, uno rimasto indietro prende le modifiche fatte altrove; si ripubblica solo se qui c'è qualcosa di nuovo o
 * se a un relay manca.
 */
export const syncOwnProfile = () => publishProfile();

// ---------------------------------------------------------------- cambio di account

// Le parole (o la chiave) sono l'account: scheda, username, mazzi della scheda sono suoi, non del browser. Entrando
// con un altro account quelli del profilo di prima si tolgono e arrivano quelli pubblicati dall'account (amici, mazzi,
// card personalizzate e impostazioni sincronizzate arrivano da social.js, profile-sync.js e custom-cards-sync.js).
const accountDefaults = () => ({
  avatar: "", bio: "", cardDecks: [], cardColor: DEFAULT_COLOR, cardPattern: DEFAULT_PATTERN, profileShowDecks: true, profileShowWallets: false,
  username: "", usernameWallet: "", usernameNumber: 0, usernameAsked: null,
});

let account = identity().pk;
async function switchAccount() {
  const me = identity().pk;
  if (me === account) return void (await syncOwnProfile()); // stesso account importato di nuovo: i suoi dati restano
  account = me;
  clearTimeout(timer); // niente pubblicazioni dei dati di prima con la chiave nuova
  timer = 0;
  for (const [k, v] of Object.entries(accountDefaults())) settings[k] = v;
  try {
    for (const k of [PLAYED, PUBLISHED, BASE]) localStorage.removeItem(k);
  } catch {
    /* niente */
  }
  atStart = myProfile().catch(() => null);
  // username: quello registrato sul wallet dell'account (il suo wallet ETH o quello del browser collegato)
  try {
    await (await import("./names.js")).checkMyUsername();
  } catch {
    /* rete: si riprova al prossimo avvio */
  }
  if (identity().pk !== me) return; // un altro cambio nel frattempo
  // immagine, frase, colori e mazzi dalla scheda pubblicata; se i relay non rispondono non si pubblica niente
  await syncOwnProfile().catch(() => {});
  if (identity().pk === me) window.dispatchEvent(new CustomEvent("helios-account"));
}

window.addEventListener("helios-identity", () => switchAccount().catch(() => {}));
