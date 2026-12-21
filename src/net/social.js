// Amici, presenza online e inviti senza server, sui relay Nostr della classifica (elo.js).
//
// - Lista amici: resta nel browser e si sincronizza sui relay in un evento NIP-78 cifrato per sé (NIP-44):
//   chi ha la stessa chiave (seed, nsec) la ritrova su un altro browser, nessun altro sa chi sono i tuoi amici.
// - Messaggi tra giocatori (richieste di amicizia, inviti): "gift wrap" NIP-59, cifrati per il destinatario e
//   firmati da una chiave usa e getta, così sui relay non si vede chi scrive a chi.
// - Presenza: ogni minuto un evento con lo stato ("online", "in duello"), firmato da una chiave di presenza
//   diversa da quella del giocatore e cifrato con essa. La chiave segreta di presenza la ricevono solo gli
//   amici (con l'amicizia): solo loro sanno di chi è e la leggono. Rimuovendo un amico la chiave cambia.
//   In duello la presenza porta anche le chiavi per guardarlo da spettatori (vedi spectate.js).
import { SimplePool } from "nostr-tools/pool";
import { finalizeEvent, getPublicKey, generateSecretKey } from "nostr-tools/pure";
import { wrapEvent, unwrapEvent, createRumor, createSeal } from "nostr-tools/nip59";
import * as nip44 from "nostr-tools/nip44";
import { settings } from "../data/settings.js";
import { identity, canonical, toHex, fromHex } from "./identity.js";
import { eloRelays } from "./elo.js";
import { readRelays, publishTo } from "./relay-read.js";
import { cleanName, cleanSynced, mergeSynced, presenceKeyOf, MAX_REQUESTS } from "./friends-merge.js";

const KEY = "ygoweb.social";
const KIND = 30078; // NIP-78: dati di un'applicazione
const PROFILE_D = "helios-social";
const PRESENCE_D = "helios-presence";
const MSG_TAG = "helios-social-v1";
const HEARTBEAT_MS = 60 * 1000;
const ONLINE_FOR_S = 150; // online se l'ultimo battito è più recente di così
const INVITE_TTL_S = 120;
const MAX_WRAP = 60000; // caratteri di un messaggio cifrato: chi lo riceve scarta quelli più grandi
const HEX64 = /^[0-9a-f]{64}$/;
const ROOM = /^[A-HJ-NP-Z2-9]{8}$/;
const TWO_DAYS = 2 * 24 * 3600;
const INBOX_S = 3 * 24 * 3600; // messaggi riletti dai relay: quanto vale una richiesta di pagamento (net/names.js)

const now = () => Math.floor(Date.now() / 1000);

// ---------------------------------------------------------------- stato nel browser

/**
 * { updated, name, presenceSk, friends: [{ pk, name, status: "friend"|"sent", presence, since }],
 *   requests: [{ pk, name, presence, at }], removed e declined: [{ pk, at }], recent: [{ pk, name, at }], seen: [id] }
 * updated: ora dell'ultima modifica (ms) per la sincronizzazione; recent e seen restano solo qui, come synced (la lista
 * dei relay è stata letta: prima di allora la nostra non si pubblica) e dirty (modifiche non ancora sui relay).
 */
function load() {
  let v = null;
  try {
    v = JSON.parse(localStorage.getItem(KEY) || "null");
  } catch { /* storage non leggibile */ }
  if (!v || v.owner !== identity().pk) v = { owner: identity().pk, updated: 0 };
  Object.assign(v, cleanSynced(v, v.owner));
  v.recent = Array.isArray(v.recent) ? v.recent.filter((f) => HEX64.test(f?.pk ?? "")) : [];
  v.seen = Array.isArray(v.seen) ? v.seen : [];
  v.dirty ??= v.updated > 0;
  v.presenceSk ??= toHex(generateSecretKey());
  return v;
}

let state = load();
function persist() {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch { /* storage pieno */ }
}

const listeners = new Set();
/** Avvisa la UI (lista amici, contatori) che qualcosa è cambiato. */
function notify() {
  for (const fn of listeners) {
    try {
      fn();
    } catch (e) {
      console.error(e);
    }
  }
}
export function onSocialChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Modifica della parte sincronizzata (amici, richieste, chiave di presenza): si salva e si pubblica. */
function touch() {
  state.updated = Date.now();
  state.dirty = true;
  persist();
  scheduleSync();
  notify();
}

// ---------------------------------------------------------------- relay

let pool = null;
const relays = () => eloRelays();
const sk = () => fromHex(identity().sk);

function publish(ev, extra = []) {
  if (!pool) return Promise.resolve(0);
  const urls = [...new Set([...relays(), ...extra])];
  return Promise.allSettled(pool.publish(urls, ev, { maxWait: 6000 })).then((r) => r.filter((x) => x.status === "fulfilled").length);
}

// ---------------------------------------------------------------- profilo sincronizzato

const selfKey = () => nip44.v2.utils.getConversationKey(sk(), identity().pk);
/** Quello che si confronta tra i browser (il nome e l'ora non contano). */
const shared = (v) => ({ presenceSk: v.presenceSk, presenceSkAt: v.presenceSkAt, friends: v.friends, requests: v.requests, removed: v.removed, declined: v.declined });
const same = (a, b) => canonical(shared(a)) === canonical(shared(b));

let profileTimer = 0;
let lastSync = 0;
function scheduleSync(ms = 1500) {
  clearTimeout(profileTimer);
  profileTimer = setTimeout(() => {
    profileTimer = 0;
    syncProfile().catch((e) => console.warn("Friends sync:", e));
  }, ms);
}

let syncing = Promise.resolve();
/**
 * Allinea la lista amici con quella dei relay: si legge, si uniscono (net/friends-merge.js) e si pubblica solo sui relay
 * letti fino in fondo che ne hanno una diversa. Su un browser nuovo un messaggio può arrivare prima della lista vera:
 * finché non si sa se ce n'è una non si pubblica niente, e si riprova.
 */
export function syncProfile() {
  syncing = syncing.catch(() => {}).then(syncOnce);
  return syncing;
}
async function syncOnce() {
  if (!pool) return;
  const { pk, made } = identity();
  const using = pool;
  lastSync = Date.now();
  const { byRelay, events, all } = await readRelays(using, relays(), { kinds: [KIND], authors: [pk], "#d": [PROFILE_D] }, { ms: 6000 });
  if (pool !== using || identity().pk !== pk) return;
  const open = (ev) => {
    if (ev.pubkey !== pk || ev.content.length > 200000) return null;
    try {
      const p = JSON.parse(nip44.v2.decrypt(ev.content, selfKey()));
      return p?.v === 1 && Number.isFinite(p.updated) ? { ...cleanSynced(p, pk), name: p.name } : null;
    } catch {
      return null; // non è nostro o è rovinato
    }
  };
  const docs = events.map(open).filter(Boolean);
  // Niente trovato: è un profilo senza lista solo se hanno risposto tutti (o quasi, se la chiave è nata in questo browser).
  if (!docs.length && !state.synced && !all && !(made && byRelay.size > relays().length / 2)) return;
  const first = !state.synced;
  const before = cleanSynced(state, pk);
  const best = docs.reduce((a, b) => (!a || b.updated > a.updated ? b : a), null);
  const merged = mergeSynced(before, docs, !first);
  if (best && best.updated > state.updated && typeof best.name === "string" && best.name.trim()) settings.name = cleanName(best.name).slice(0, 24);
  const changed = !same(before, merged);
  if (changed) Object.assign(state, merged);
  state.synced = true;
  state.presenceSk ??= toHex(generateSecretKey());
  if (best && same(best, state)) state.updated = best.updated;
  else if (best || state.updated) state.updated = Math.max(Date.now(), (best?.updated ?? 0) + 1);
  persist();
  if (changed) {
    subscribePresence();
    notify();
    if (before.presenceSk !== state.presenceSk) {
      // La chiave di presenza è quella dei relay: gli amici aggiunti qui prima di leggerla hanno ricevuto l'altra.
      for (const f of state.friends) if (f.status === "friend" && !best?.friends.some((x) => x.pk === f.pk)) sendTo(f.pk, { t: "presence-key", presence: state.presenceSk });
      heartbeat();
    }
    // Richieste di chi era già amico, arrivate prima della lista: gli serve di nuovo la nostra chiave.
    for (const r of before.requests) {
      const f = friend(r.pk);
      if (f?.status !== "friend" || before.friends.some((x) => x.pk === r.pk && x.status === "friend")) continue;
      setPresence(f, r.presence, r.at);
      sendToNow(r.pk, { t: "friend-accept", presence: state.presenceSk });
    }
  }
  // messaggi arrivati prima della lista (es. richieste di pagamento di amici) rimessi da parte da unsee(): si rileggono
  if (first || changed) openInbox();
  if (!state.updated) return; // profilo nuovo, niente da salvare
  // Pubblicazione, solo dove si è letto (gli altri relay possono avere una lista che non si è vista).
  const version = state.updated;
  const content = JSON.stringify({ v: 1, updated: version, name: settings.name, ...shared(state) });
  const done = await Promise.all([...byRelay].map(([url, evs]) => {
    if (evs.some((ev) => { const d = open(ev); return d && same(d, state); })) return true;
    const created = Math.max(now(), ...evs.map((ev) => ev.created_at + 1));
    return publishTo(using, url, finalizeEvent({ kind: KIND, created_at: created, tags: [["d", PROFILE_D]], content: nip44.v2.encrypt(content, selfKey()) }, sk()));
  }));
  if (pool !== using || identity().pk !== pk) return;
  if (done.some(Boolean) && state.updated === version) state.dirty = false;
  persist();
}

// ---------------------------------------------------------------- messaggi tra giocatori (NIP-59)

/** Manda un messaggio cifrato a un giocatore; restituisce quanti relay l'hanno accettato. */
function sendTo(pk, msg, extra) {
  return deliver(() => wrapEvent({ kind: KIND, created_at: now(), tags: [["t", MSG_TAG]], content: JSON.stringify({ ...msg, name: cleanName(settings.name) }) }, sk(), pk), extra);
}

/** Pubblica il messaggio che fa wrap(); 0 se non si può (chiave non valida, o più grande di quello che si accetta). */
function deliver(wrap, extra) {
  if (!pool) return Promise.resolve(0);
  try {
    const ev = wrap();
    if (ev.content.length > MAX_WRAP) throw new Error("the message is too big");
    return publish(ev, extra);
  } catch (e) {
    console.warn("Message not sent:", e.message);
    return Promise.resolve(0);
  }
}

/**
 * Come sendTo, ma il gift wrap ha l'ora vera invece di una a caso negli ultimi due giorni: l'inbox legge gli ultimi
 * due giorni, così un amico offline trova il messaggio per tutto quel tempo (mazzi condivisi, richieste di amicizia e di
 * pagamento).
 */
const sendToNow = (pk, msg) => deliver(() => wrapNow(pk, msg));
/** true se il messaggio sta nella misura che chi lo riceve accetta. */
export function messageFits(pk, msg) {
  try {
    return wrapNow(pk, msg).content.length <= MAX_WRAP;
  } catch {
    return false; // oltre il massimo di NIP-44
  }
}
function wrapNow(pk, msg) {
  const rumor = createRumor({ kind: KIND, created_at: now(), tags: [["t", MSG_TAG]], content: JSON.stringify({ ...msg, name: cleanName(settings.name) }) }, sk());
  const seal = createSeal(rumor, sk(), pk);
  const wk = generateSecretKey();
  return finalizeEvent({ kind: 1059, created_at: now(), tags: [["p", pk]], content: nip44.v2.encrypt(JSON.stringify(seal), nip44.v2.utils.getConversationKey(wk, pk)) }, wk);
}

const friend = (pk) => state.friends.find((f) => f.pk === pk);
const isFriend = (pk) => friend(pk)?.status === "friend";

/** Chiave di presenza di un amico: vale l'ultima mandata (i relay rimandano anche i messaggi vecchi). */
function setPresence(f, presence, at) {
  if (!presence || (f.presenceAt ?? 0) > at) return;
  f.presence = presence;
  f.presenceAt = at;
}

/** Richieste di pagamento arrivate prima che ui/username.js fosse pronto (vedi receive, "name-pay"). */
const pendingNames = [];
/** Messaggio da rileggere più avanti (es. dal mittente non ancora tra gli amici scaricati). */
function unsee(id) {
  const i = state.seen.indexOf(id);
  if (i >= 0) state.seen.splice(i, 1);
  persist();
}

/** Messaggi già letti (id dei gift wrap): i relay li rimandano a ogni connessione. */
function seen(id) {
  if (state.seen.includes(id)) return true;
  state.seen.push(id);
  if (state.seen.length > 1000) state.seen.splice(0, state.seen.length - 1000);
  persist();
  return false;
}

const handlers = { invite: new Set(), reply: new Set(), cancel: new Set(), request: new Set(), direct: new Set(), watch: new Set(), names: new Set(), deck: new Set() };
/** Mazzi condivisi arrivati prima che la UI si registrasse (onDeckShare). */
const pendingDecks = [];
/** Inviti ricevuti da un amico: fn({ id, from, name, room, rules, expires }). */
export const onInvite = (fn) => (handlers.invite.add(fn), () => handlers.invite.delete(fn));
/** Risposte ai nostri inviti: fn({ id, from, accept, reason }). */
export const onInviteReply = (fn) => (handlers.reply.add(fn), () => handlers.reply.delete(fn));
/** Inviti ritirati da chi li aveva mandati: fn({ id, from }). */
export const onInviteCancel = (fn) => (handlers.cancel.add(fn), () => handlers.cancel.delete(fn));
/** Richiesta di amicizia nuova: fn({ pk, name }). */
export const onFriendRequest = (fn) => (handlers.request.add(fn), () => handlers.request.delete(fn));
const emit = (set, v) => set.forEach((fn) => fn(v));

function receive(wrap) {
  if (wrap.content.length > MAX_WRAP || seen(wrap.id)) return;
  let rumor;
  try {
    rumor = unwrapEvent(wrap, sk());
  } catch {
    return; // non per noi o rovinato
  }
  if (rumor.kind !== KIND || !rumor.tags?.some((t) => t[0] === "t" && t[1] === MSG_TAG) || !HEX64.test(rumor.pubkey) || rumor.pubkey === identity().pk) return;
  let m;
  try {
    m = JSON.parse(rumor.content);
  } catch {
    return;
  }
  if (!m || typeof m !== "object") return;
  const from = rumor.pubkey;
  const at = Number(rumor.created_at) || 0;
  const name = cleanName(m.name);
  const presence = presenceKeyOf(m.presence);
  const f = friend(from);
  // Lista amici non ancora letta dai relay (browser nuovo): può essere un amico, si rilegge dopo averla letta.
  if (!f && !state.synced && ["friend-accept", "friend-remove", "presence-key"].includes(m.t)) return unsee(wrap.id);
  switch (m.t) {
    case "friend-request": {
      // Richiesta vecchia, l'amicizia è stata rifatta dopo. Se la nostra aspetta ancora vale lo stesso (ci si è aggiunti
      // a vicenda senza saperlo), a meno che dopo la sua richiesta l'amicizia sia stata tolta.
      if (f && f.since > at * 1000 && (f.status !== "sent" || goneAt("removed", from) >= at * 1000)) return;
      if (f?.status === "sent") {
        // Ci eravamo già aggiunti a vicenda: siamo amici. Glielo si conferma: la nostra richiesta può non essergli arrivata.
        Object.assign(f, { status: "friend", name });
        setPresence(f, presence, at);
        touch();
        subscribePresence();
        sendToNow(from, { t: "friend-accept", presence: state.presenceSk });
      } else if (f) {
        // Già amici (l'altro ha cambiato browser o ci ha riaggiunto): gli serve di nuovo la nostra chiave.
        f.name = name;
        setPresence(f, presence, at);
        touch();
        subscribePresence();
        if (at > now() - 600) sendToNow(from, { t: "friend-accept", presence: state.presenceSk });
      } else {
        if (goneAt("declined", from) >= at * 1000) return; // già rifiutata (magari in un altro browser)
        const old = state.requests.find((r) => r.pk === from);
        if (old) Object.assign(old, { name, presence, at });
        else {
          if (state.requests.length >= MAX_REQUESTS) return;
          state.requests.push({ pk: from, name, presence, at });
          emit(handlers.request, { pk: from, name });
        }
        touch();
      }
      return;
    }
    case "friend-accept":
      if (!f) return; // non l'avevamo chiesto
      Object.assign(f, { status: "friend", name });
      setPresence(f, presence, at);
      touch();
      subscribePresence();
      return;
    case "friend-remove":
      if (f && f.since < at * 1000) {
        state.friends = state.friends.filter((x) => x.pk !== from);
        gone("removed", from, at * 1000);
        rotatePresence();
      }
      state.requests = state.requests.filter((r) => r.pk !== from);
      gone("declined", from, at * 1000);
      touch();
      return;
    case "presence-key":
      if (f?.status === "friend" && presence) {
        setPresence(f, presence, at);
        touch();
        subscribePresence();
      }
      return;
    case "invite": {
      const expires = Math.min(Number(m.expires) || 0, at + INVITE_TTL_S);
      if (!isFriend(from) || expires < now() || typeof m.id !== "string" || m.id.length > 40 || !ROOM.test(m.room ?? "")) return;
      friend(from).name = name;
      emit(handlers.invite, { id: m.id, from, name, room: m.room, rules: cleanRules(m.rules), expires });
      return;
    }
    case "invite-reply":
      if (isFriend(from) && typeof m.id === "string") emit(handlers.reply, { id: m.id, from, accept: m.accept === true, reason: String(m.reason ?? "").slice(0, 80) });
      return;
    case "invite-cancel":
      if (isFriend(from) && typeof m.id === "string") emit(handlers.cancel, { id: m.id, from });
      return;
    // Spettatori (spectate.js, duel/coaching.js): un amico guarda il nostro duello, smette o segnala un errore.
    case "watch-hello":
    case "watch-bye":
    case "watch-note":
      if (isFriend(from) && typeof m.id === "string" && m.id.length <= 40) emit(handlers.watch, { ...m, from, name, at });
      return;
    case "name-pay":
    case "name-paid":
      // un amico chiede di pagargli username o card on-chain (net/names.js), o dice di averlo fatto: solo amici e messaggi
      // recenti (le autorizzazioni firmate scadono comunque)
      if (at <= now() - INBOX_S) return;
      // Amici non ancora scaricati dal profilo (browser nuovo): il messaggio si rilegge alla prossima connessione.
      if (!isFriend(from)) return unsee(wrap.id);
      // Il gestore (ui/username.js) si registra solo dopo il controllo dello username su Ethereum, qualche secondo
      // dopo l'avvio: i messaggi arrivati prima si tengono da parte invece di perderli (seen() non li rimanda).
      if (handlers.names.size) emit(handlers.names, { ...m, from, name, at });
      else pendingNames.push({ ...m, from, name, at });
      return;
    case "deck-share": {
      // mazzo mandato da un amico (ui/deck-share.js): se eravamo offline arriva alla riconnessione
      if (at <= now() - TWO_DAYS - 600) return;
      if (!isFriend(from)) return unsee(wrap.id); // amici non ancora scaricati: si rilegge alla prossima connessione
      const deck = cleanDeck(m.deck);
      if (!deck) return;
      const msg = { from, name, at, deck };
      if (handlers.deck.size) emit(handlers.deck, msg);
      else pendingDecks.push(msg);
      return;
    }
    default:
      // Matchmaking con sconosciuti (matchmaking.js): solo messaggi recenti, il resto lo controlla lui.
      // Anche gli inviti degli arbitri dei tornei a premi (prize/arbiters.js, "arb-").
      if (typeof m.t === "string" && (m.t.startsWith("mm-") || m.t.startsWith("arb-")) && at > now() - 120) emit(handlers.direct, { ...m, from, name, at, relay: seenOn(wrap.id)[0] ?? null });
  }
}

/** Richieste degli amici di pagare il loro username o la loro card (net/names.js): fn({ t, from, name, ... }). */
export function onNameMessage(fn) {
  handlers.names.add(fn);
  for (const m of pendingNames.splice(0)) fn(m);
  return () => handlers.names.delete(fn);
}

/** Mazzo condiviso: { name, main, extra, side } con codici numerici, o null se non valido. */
function cleanDeck(d) {
  const part = (a, max) => (Array.isArray(a) && a.length <= max && a.every((c) => Number.isInteger(c) && c > 0 && c < 2 ** 32) ? a : null);
  const main = part(d?.main, 200), extra = part(d?.extra ?? [], 100), side = part(d?.side ?? [], 100);
  if (!main || !extra || !side || !(main.length + extra.length + side.length)) return null;
  return { name: String(d.name ?? "").replace(/\s+/g, " ").trim().slice(0, 60) || "Shared Deck", main, extra, side };
}

/** Mazzi condivisi dagli amici: fn({ from, name, at, deck: { name, main, extra, side } }). */
export function onDeckShare(fn) {
  handlers.deck.add(fn);
  for (const m of pendingDecks.splice(0)) fn(m);
  return () => handlers.deck.delete(fn);
}
/** Manda un mazzo a un amico; restituisce quanti relay l'hanno accettato. */
export const sendDeck = (pk, deck) => sendToNow(pk, { t: "deck-share", deck: { name: deck.name, main: deck.main, extra: deck.extra, side: deck.side ?? [] } });

/** Messaggi degli amici che guardano i nostri duelli: fn({ t: "watch-hello"|"watch-bye"|"watch-note", id, from, name, ... }). */
export const onWatchMessage = (fn) => (handlers.watch.add(fn), () => handlers.watch.delete(fn));
/** Messaggio a un amico che stiamo guardando (solo amici). */
export const sendWatch = (pk, msg) => (isFriend(pk) ? sendTo(pk, msg) : Promise.resolve(0));
/** Evento già firmato (es. dalla chiave usa e getta di un duello trasmesso agli spettatori). */
export const publishEvent = (ev) => publish(ev);

/** Messaggi "mm-*" da qualunque giocatore (matchmaking): fn({ t, from, name, at, ... }). */
export const onDirect = (fn) => (handlers.direct.add(fn), () => handlers.direct.delete(fn));
/** Messaggio cifrato a un giocatore qualunque (matchmaking). */
/** extra: altri relay su cui pubblicarlo (es. quelli da cui arriva l'annuncio dell'altro, se usa relay diversi). */
export const sendDirect = (pk, msg, extra) => sendTo(pk, msg, extra);
/** Messaggio che deve arrivare anche a chi è offline da giorni (richieste di pagamento, ui/username.js). */
export const sendLasting = (pk, msg) => sendToNow(pk, msg);
/** Evento firmato con la chiave del giocatore, pubblicato sui relay. */
export const publishSigned = (tmpl) => publish(finalizeEvent(tmpl, sk()));
/** Relay da cui è arrivato un evento (per la schermata del matchmaking). */
export const seenOn = (id) => [...(pool?.seenOn.get(id) ?? [])].map((r) => r.url);
/** Relay in uso con il loro stato: [{ url, connected }]. */
export function relayStatus() {
  const st = pool?.listConnectionStatus() ?? new Map();
  const norm = (u) => u.replace(/\/+$/, "");
  return relays().map((url) => ({ url, connected: [...st].some(([u, ok]) => ok && norm(u) === norm(url)) }));
}
/** Connessioni ai relay di amici e matchmaking (null se non avviate): le riusa il ripiego dei duelli sui relay. */
export const sharedPool = () => pool;
/** Iscrizione ai relay (null se non collegati): restituisce { close() }. */
export const subscribeRelays = (filter, onevent) => (pool ? pool.subscribeMany(relays(), filter, { onevent }) : null);

/** Riassunto delle regole di un invito (solo da mostrare: quelle vere arrivano con il duello). */
function cleanRules(r) {
  const s = (v) => (typeof v === "string" ? v.slice(0, 60) : "");
  return { banlist: s(r?.banlist), timer: s(r?.timer), mode: s(r?.mode), bestOf: [1, 3, 5].includes(r?.bestOf) ? r.bestOf : 1, ranked: r?.ranked === true };
}

// ---------------------------------------------------------------- amici

/** La chiave pubblica è un punto della curva (se no non le si può scrivere). */
function usableKey(pk) {
  try {
    return !!nip44.v2.utils.getConversationKey(sk(), pk);
  } catch {
    return false;
  }
}

/** Chi si è tolto (removed) o rifiutato (declined), con l'ora: gli altri browser del profilo non lo rimettono. */
const goneAt = (list, pk) => state[list].find((x) => x.pk === pk)?.at ?? 0;
function gone(list, pk, at = Date.now()) {
  state[list] = [{ pk, at: Math.max(at, goneAt(list, pk)) }, ...state[list].filter((x) => x.pk !== pk)];
}

/** Aggiunge un amico (chiave pubblica esadecimale): gli arriva la richiesta, è amico quando accetta. */
export async function addFriend(pk, name = "") {
  if (!HEX64.test(pk) || !usableKey(pk)) throw new Error("Not a valid player key");
  if (pk === identity().pk) throw new Error("That is your own friend code");
  const req = state.requests.find((r) => r.pk === pk);
  if (req) return acceptRequest(pk);
  if (friend(pk)) throw new Error("Already in your friends list");
  state.friends.push({ pk, name: cleanName(name || state.recent.find((r) => r.pk === pk)?.name), status: "sent", presence: null, since: Date.now() });
  touch();
  const n = await sendToNow(pk, { t: "friend-request", presence: state.presenceSk });
  if (!n) throw new Error("The Nostr relays did not answer: the request will not arrive. Try again later.");
}

export async function acceptRequest(pk) {
  const r = state.requests.find((x) => x.pk === pk);
  if (!r) return;
  state.requests = state.requests.filter((x) => x.pk !== pk);
  state.friends = state.friends.filter((x) => x.pk !== pk);
  state.friends.push({ pk, name: r.name, status: "friend", presence: r.presence, presenceAt: r.at, since: Date.now() });
  touch();
  subscribePresence();
  await sendToNow(pk, { t: "friend-accept", presence: state.presenceSk });
}

export function declineRequest(pk) {
  gone("declined", pk);
  state.requests = state.requests.filter((x) => x.pk !== pk);
  touch();
}

/** Toglie un amico: gli si dice e la chiave di presenza cambia (non vede più quando sei online). */
export async function removeFriend(pk) {
  if (!friend(pk)) return;
  state.friends = state.friends.filter((x) => x.pk !== pk);
  gone("removed", pk);
  sendTo(pk, { t: "friend-remove" });
  rotatePresence();
  touch();
}

/** Chiave di presenza nuova, mandata agli amici rimasti. */
function rotatePresence() {
  state.presenceSk = toHex(generateSecretKey());
  state.presenceSkAt = Date.now();
  persist();
  for (const f of state.friends) if (f.status === "friend") sendTo(f.pk, { t: "presence-key", presence: state.presenceSk });
  heartbeat();
}

export function renameFriend(pk, name) {
  const f = friend(pk);
  if (!f) return;
  f.name = cleanName(name);
  touch();
}

/** Avversari recenti (dal duello online): si possono aggiungere agli amici. */
export function rememberOpponent(pk, name) {
  if (!HEX64.test(pk ?? "") || pk === identity().pk) return;
  state.recent = [{ pk, name: cleanName(name), at: Date.now() }, ...state.recent.filter((r) => r.pk !== pk)].slice(0, 10);
  persist();
  notify();
}

// ---------------------------------------------------------------- presenza

/** Stato degli amici: pk → { status, at, name } dall'ultimo battito ricevuto. */
const live = new Map();
let presenceSub = null;
let heartbeatTimer = 0;
let statusOf = () => "online";
let watchOf = () => null;

const presencePk = (skHex) => getPublicKey(fromHex(skHex));
const presenceKey = (skHex) => nip44.v2.utils.getConversationKey(fromHex(skHex), presencePk(skHex));

async function heartbeat(status = statusOf()) {
  clearTimeout(heartbeatTimer);
  if (!pool) return;
  heartbeatTimer = setTimeout(() => heartbeat(), HEARTBEAT_MS);
  // Invisibile: si manda un solo "offline", poi niente.
  if (settings.showOnline === false) {
    if (state.lastStatus === "offline") return;
    status = "offline";
  }
  state.lastStatus = status;
  const p = state.presenceSk;
  // In duello: chiavi per guardarlo (solo gli amici leggono la presenza).
  const watch = status === "duel" ? watchOf() : null;
  const content = nip44.v2.encrypt(JSON.stringify({ status, name: cleanName(settings.name), at: now(), ...(watch ? { watch } : {}) }), presenceKey(p));
  const ev = finalizeEvent({ kind: KIND, created_at: now(), tags: [["d", PRESENCE_D], ["expiration", String(now() + 3 * 3600)]], content }, fromHex(p));
  await publish(ev);
}

function subscribePresence() {
  presenceSub?.close();
  presenceSub = null;
  if (!pool) return;
  // Chiave di presenza → amico.
  const byKey = new Map();
  for (const f of state.friends) {
    if (f.status !== "friend" || !f.presence) continue;
    try {
      byKey.set(presencePk(f.presence), f);
    } catch {
      f.presence = null; // chiave fuori dalla curva: di questo amico non si vede la presenza, il resto funziona
    }
  }
  if (!byKey.size) return;
  presenceSub = pool.subscribeMany(relays(), { kinds: [KIND], authors: [...byKey.keys()], "#d": [PRESENCE_D] }, {
    onevent(ev) {
      const f = byKey.get(ev.pubkey);
      if (!f || ev.content.length > 4000) return;
      try {
        const p = JSON.parse(nip44.v2.decrypt(ev.content, presenceKey(f.presence)));
        const at = Math.min(Number(p.at) || 0, ev.created_at, now() + 60);
        if ((live.get(f.pk)?.at ?? 0) > at) return;
        const status = ["online", "duel", "offline"].includes(p.status) ? p.status : "online";
        live.set(f.pk, { status, at, watch: status === "duel" ? cleanWatch(p.watch) : null });
        if (p.name && cleanName(p.name) !== f.name) {
          f.name = cleanName(p.name);
          persist();
        }
        notify();
      } catch { /* non decifrabile */ }
    },
  });
}

/** Chiavi di un duello da guardare (spectate.js): { id, pk, key } o null. */
function cleanWatch(w) {
  return w && /^[0-9a-f]{16}$/.test(w.id ?? "") && HEX64.test(w.pk ?? "") && HEX64.test(w.key ?? "") ? { id: w.id, pk: w.pk, key: w.key } : null;
}

/**
 * Stato di un amico: "online", "duel", "offline" (con lastSeen in secondi) o "pending" (richiesta mandata).
 * In duello, watch = chiavi per guardarlo (null se non si può: spettatori non ammessi o client vecchio).
 */
export function presenceOf(f) {
  if (f.status !== "friend") return { status: "pending" };
  const p = live.get(f.pk);
  if (!p) return { status: "offline", lastSeen: null };
  if (p.status === "offline" || now() - p.at > ONLINE_FOR_S) return { status: "offline", lastSeen: p.at };
  return { status: p.status, watch: p.watch ?? null };
}

// ---------------------------------------------------------------- inviti

/** Invita un amico nella stanza Nostr `room`; restituisce l'id dell'invito. */
export async function sendInvite(pk, room, rules) {
  if (!isFriend(pk)) throw new Error("You can only invite your friends");
  const id = toHex(crypto.getRandomValues(new Uint8Array(8)));
  const n = await sendTo(pk, { t: "invite", id, room, rules, expires: now() + INVITE_TTL_S });
  if (!n) throw new Error("The Nostr relays did not answer: the invite was not sent");
  return id;
}
export const replyInvite = (inv, accept, reason = "") => sendTo(inv.from, { t: "invite-reply", id: inv.id, accept, reason });
export const cancelInvite = (pk, id) => sendTo(pk, { t: "invite-cancel", id });
export const INVITE_SECONDS = INVITE_TTL_S;

// ---------------------------------------------------------------- avvio

let inbox = null;
let tick = 0;
let inboxGuard = 0;

/**
 * Messaggi in arrivo (gift wrap per la nostra chiave). Quando un relay si riconnette nostr-tools riprende le
 * iscrizioni chiedendo solo gli eventi più nuovi dell'ultimo ricevuto (since = lastEmitted + 1), ma i gift wrap
 * hanno di proposito una data casuale fino a 2 giorni prima (NIP-59): dopo una riconnessione il relay scartava quasi
 * tutti i messaggi nuovi (offerte del matchmaking, inviti, richieste di amicizia). Per questa iscrizione l'ultimo
 * evento ricevuto non si ricorda, così riparte sempre da 3 giorni prima; i doppioni li toglie seen().
 */
function guardInbox() {
  for (const relay of pool?.relays?.values() ?? []) {
    for (const sub of relay.openSubs?.values() ?? []) {
      if (sub.heliosInbox || !sub.filters?.some((f) => f.kinds?.includes(1059))) continue;
      sub.heliosInbox = true;
      Object.defineProperty(sub, "lastEmitted", { get: () => undefined, set: () => {}, configurable: true });
    }
  }
}
function openInbox() {
  const old = inbox;
  inbox = pool.subscribeMany(relays(), { kinds: [1059], "#p": [identity().pk], since: now() - INBOX_S - 600 }, { onevent: receive });
  old?.close();
  guardInbox();
}

/** Lista per la UI. */
export const socialState = () => ({ friends: state.friends, requests: state.requests, recent: state.recent.filter((r) => !friend(r.pk)) });
export const onlineCount = () => state.friends.filter((f) => ["online", "duel"].includes(presenceOf(f).status)).length;

/**
 * Collega amici e presenza ai relay (all'avvio e a ogni cambio di identità).
 * status(): "online" o "duel", letto a ogni battito; watch(): chiavi del duello da guardare o null.
 */
export function startSocial({ status, watch } = {}) {
  if (status) statusOf = status;
  if (watch) watchOf = watch;
  stopSocial();
  pendingNames.length = 0;
  pendingDecks.length = 0;
  state = load();
  persist();
  pool = new SimplePool({ enablePing: true, enableReconnect: true });
  pool.trackRelays = true; // da quale relay arriva un evento (seenOn)
  openInbox();
  // Le iscrizioni ai relay nascono quando ognuno si collega: si proteggono appena ci sono.
  inboxGuard = setInterval(guardInbox, 1000);
  subscribePresence();
  heartbeat();
  scheduleSync(0);
  // Gli amici diventano "offline" da soli quando i battiti smettono di arrivare.
  tick = setInterval(() => {
    notify();
    // modifiche non ancora sui relay, o lista mai letta: si riprova
    if ((state.dirty || !state.synced) && !profileTimer && Date.now() - lastSync > 60000) scheduleSync(0);
  }, 30000);
}

export function stopSocial() {
  clearTimeout(heartbeatTimer);
  clearTimeout(profileTimer);
  profileTimer = 0;
  clearInterval(tick);
  clearInterval(inboxGuard);
  inbox?.close();
  presenceSub?.close();
  inbox = presenceSub = null;
  live.clear();
  if (pool) {
    const p = pool;
    pool = null;
    try {
      p.destroy?.();
    } catch { /* già chiuso */ }
  }
}

/** Cambio di stato (inizio/fine duello): il battito parte subito. */
export const statusChanged = () => heartbeat();

/** Chiusura della pagina: "offline" subito, senza aspettare i battiti. */
export function goingOffline() {
  if (pool && settings.showOnline !== false) heartbeat("offline");
}

window.addEventListener("helios-identity", () => {
  if (pool) startSocial();
});
