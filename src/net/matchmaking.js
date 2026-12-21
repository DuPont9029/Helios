// Matchmaking con giocatori sconosciuti, senza server: sui relay Nostr (gli stessi di amici e classifica).
//
// - Chi cerca un duello pubblica un annuncio ("seek", NIP-78) firmato con la propria chiave, con le regole
//   scelte e la versione dei dati: si rinnova ogni 15 s e scade da solo (NIP-40), "off" quando si smette (anche
//   chiudendo la scheda).
// - Si incontrano solo annunci con le stesse regole (stessa "coda"). Per non abbinarsi in due contro uno, propone
//   sempre chi ha la chiave pubblica più piccola: offerta → accetto → conferma con il codice di una stanza Nostr.
//   Chi aspetta una risposta rifiuta le altre offerte; chi ha la chiave più grande di tutti aspetta e basta.
// - Offerte, risposte e conferme viaggiano cifrate (gift wrap NIP-59, social.js), il duello poi è P2P come sempre.
import { identity, sha256Hex, canonical } from "./identity.js";
import { onDirect, sendDirect, publishSigned, subscribeRelays, seenOn } from "./social.js";
import { eloRelays } from "./elo.js";

const KIND = 30078;
const TAG = "helios-mm-v1";
const D = "helios-seek";
// Versione della stretta di mano: si abbinano solo client con la stessa (le vecchie non capiscono le ripetizioni).
// Gli annunci senza "p" sono della 1.
export const MM_PROTO = 2;
// Un annuncio non rinnovato (scheda chiusa senza "off") è un fantasma: a chi gli propone il duello non risponde
// nessuno. Rinnovi frequenti e scadenza breve li tolgono presto di mezzo (i client della 1.0.21 rinnovano ogni 30 s).
const REFRESH_S = 15;
const ACTIVE_S = 45; // un annuncio vale se rinnovato da meno di così
// I gift wrap a volte arrivano in ritardo o si perdono: offerta e accetto si ripetono finché non arriva la risposta,
// e una risposta in ritardo vale ancora se nel frattempo non si è preso un altro impegno.
const OFFER_MS = 7000; // chi propone aspetta l'accetto (un client vivo risponde in 1-2 s; poi si prova un altro)
const CONFIRM_MS = 30000; // chi accetta aspetta la conferma (chi propone intanto prepara la stanza)
const RESEND_MS = 2500;
const LATE_MS = 60000; // per quanto si ricordano offerte e accetti scaduti
const COOLDOWN_MS = 45000; // chi non ha risposto non si riprova subito
const SWITCH_MS = 3000; // senza risposta dopo così, se c'è un altro giocatore libero si propone a lui
const HEX64 = /^[0-9a-f]{64}$/;
const ROOM = /^[A-HJ-NP-Z2-9]{8}$/;

const now = () => Math.floor(Date.now() / 1000);
const cleanName = (n) => String(n ?? "").replace(/\s+/g, " ").trim().slice(0, 40) || "Duelist";
const cleanRelays = (l) => (Array.isArray(l) ? l.filter((u) => typeof u === "string" && /^wss:\/\/[^\s]{3,120}$/.test(u)).slice(0, 8) : []);

/** Regole di un annuncio: solo i campi noti, con valori di forma giusta. */
export function cleanRules(r) {
  const str = (v, n = 60) => (typeof v === "string" ? v.slice(0, n) : "");
  const int = (v, lo, hi, d) => (Number.isInteger(v) && v >= lo && v <= hi ? v : d);
  return {
    mode: str(r?.mode, 12),
    banlist: str(r?.banlist, 60),
    timer: str(r?.timer, 20),
    bestOf: int(r?.bestOf, 1, 15, 1),
    lp: int(r?.lp, 1, 999999, 8000),
    hand: int(r?.hand, 0, 20, 5),
    draw: int(r?.draw, 0, 10, 1),
    unofficial: r?.unofficial === true,
    ranked: r?.ranked === true,
    // solo se attivo: le code con le regole di prima restano le stesse
    ...(r?.noLimits === true ? { noLimits: true } : {}),
    ...(Number.isInteger(r?.pointCap) && r.pointCap >= 0 && r.pointCap <= 10000 ? { pointCap: r.pointCap } : {}),
  };
}

/** Identificativo della coda: stesse regole e stessi dati = stessa coda. */
export const queueOf = (rules, data) => sha256Hex(canonical({ rules: cleanRules(rules), data: String(data) })).then((h) => h.slice(0, 32));

/**
 * Tutti gli annunci attivi sui relay (per la lista "chi sta cercando"), aggiornati dal vivo.
 * onChange(list): list = [{ pk, name, rules, data, queue, at }]. Restituisce stop().
 */
export function watchSeeks(onChange) {
  const seeks = new Map();
  // Data dell'ultimo annuncio di ognuno, anche "off": i relay mandano gli eventi in ordine sparso, e un "searching"
  // vecchio arrivato dopo l'"off" (da un altro relay) farebbe tornare in coda chi ha già smesso di cercare.
  const latest = new Map();
  const emit = () => {
    const t = now();
    for (const [pk, s] of seeks) {
      if (t - s.at > ACTIVE_S) seeks.delete(pk);
      else s.relays = seenOn(s.id); // lo stesso annuncio arriva via via anche dagli altri relay
    }
    onChange([...seeks.values()]);
  };
  const sub = subscribeRelays({ kinds: [KIND], "#t": [TAG], since: now() - ACTIVE_S }, async (ev) => {
    if (!HEX64.test(ev.pubkey) || ev.content.length > 4000 || ev.created_at > now() + 60) return;
    let c;
    try {
      c = JSON.parse(ev.content);
    } catch {
      return;
    }
    if ((latest.get(ev.pubkey) ?? 0) >= ev.created_at) return;
    latest.set(ev.pubkey, ev.created_at);
    const old = seeks.get(ev.pubkey);
    if (c?.status !== "searching") {
      if (old) seeks.delete(ev.pubkey), emit();
      return;
    }
    const rules = cleanRules(c.rules);
    const data = String(c.data ?? "").slice(0, 40);
    seeks.set(ev.pubkey, { pk: ev.pubkey, name: cleanName(c.name), rules, data, queue: await queueOf(rules, data), at: ev.created_at, id: ev.id, relays: seenOn(ev.id), inbox: cleanRelays(c.inbox), proto: Number.isInteger(c.p) ? c.p : 1 });
    emit();
  });
  const timer = setInterval(emit, 10000);
  return () => {
    clearInterval(timer);
    sub?.close();
  };
}

/**
 * Cerca un avversario con queste regole. Callbacks:
 *  - onStatus(text)
 *  - createRoom(): Promise<code> — chi propone crea la stanza Nostr quando l'altro accetta;
 *  - onMatch({ room, host, opponent: { pk, name } }) — host: true per chi ha creato la stanza (il guest ci entra).
 *  - onEvent(e) — per la schermata del matchmaking: { t: "seek" } (annuncio pubblicato), { t: "others", list },
 *    { t: "send", type, to } e { t: "recv", type, from, relay } (messaggi della stretta di mano), { t: "back" }.
 * Restituisce { stop() }.
 */
export async function findMatch({ rules, data, name, onStatus = () => {}, createRoom, onMatch, onEvent = () => {} }) {
  const me = identity().pk;
  rules = cleanRules(rules);
  const queue = await queueOf(rules, data);
  let state = "searching"; // searching | proposing | accepted | matched | stopped
  let pending = null; // proposing: { id, pk, timer } — accepted: { id, pk, timer }
  const cooldown = new Map(); // pk → fino a quando non riprovarlo
  let others = [];

  const seekEvent = (status) => publishSigned({
    kind: KIND,
    created_at: now(),
    tags: [["d", D], ["t", TAG], ["q", queue], ["expiration", String(now() + ACTIVE_S + 30)]],
    content: JSON.stringify({ v: 1, p: MM_PROTO, status, name: cleanName(name), rules, data, inbox: eloRelays() }),
  });
  const announce = () => {
    if (!(state === "searching" || state === "proposing" || state === "accepted")) return null;
    onEvent({ t: "seek" });
    return seekEvent("searching");
  };
  // Anche sui relay dove l'altro legge i messaggi, se sono diversi dai nostri.
  const send = (pk, msg) => {
    onEvent({ t: "send", type: msg.t, to: pk });
    return sendDirect(pk, msg, others.find((s) => s.pk === pk)?.inbox);
  };
  const offered = new Map(); // id → { pk, name, at }: offerte fatte da noi
  const accepted = new Map(); // id → { pk, name, at }: offerte accettate da noi
  const forget = () => {
    const t = Date.now() - LATE_MS;
    for (const m of [offered, accepted]) for (const [id, x] of m) if (x.at < t) m.delete(id);
  };
  // Ripete l'ultimo messaggio finché si aspetta la risposta.
  const resender = setInterval(() => {
    if (state === "proposing" && pending) {
      if (maybeSwitch()) return;
      send(pending.pk, { t: "mm-offer", id: pending.id, queue });
    } else if (state === "accepted" && pending) send(pending.pk, { t: "mm-accept", id: pending.id });
  }, RESEND_MS);
  const refresh = setInterval(announce, REFRESH_S * 1000);
  announce();
  // Scheda chiusa mentre si cerca: l'annuncio si ritira subito (altrimenti resta un fantasma fino alla scadenza).
  const onPageHide = () => {
    if (state === "searching" || state === "proposing" || state === "accepted") seekEvent("off");
  };
  addEventListener("pagehide", onPageHide);

  const stopWatch = watchSeeks((list) => {
    const same = list.filter((s) => s.pk !== me && s.queue === queue);
    others = same.filter((s) => s.proto === MM_PROTO);
    onEvent({ t: "others", list: others });
    // Stesse regole ma un'altra versione di Helios: non si possono abbinare, si dice chi deve aggiornare.
    const older = same.filter((s) => s.proto < MM_PROTO).map((s) => s.name);
    const newer = same.some((s) => s.proto > MM_PROTO);
    if (state === "searching") {
      onStatus(newer && !others.length
        ? "Someone is searching with a newer version of Helios: reload the page to update and play with them."
        : older.length && !others.length
          ? `${older.join(", ")} ${older.length === 1 ? "is" : "are"} searching with an older version of Helios: ask them to reload the page to update.`
          : others.length ? `Searching… ${others.length} other player${others.length === 1 ? "" : "s"} with these rules` : "Searching for an opponent with these rules…");
    }
    if (!maybeSwitch()) tryPropose();
  });

  const back = (why) => {
    if (state === "matched" || state === "stopped") return;
    clearTimeout(pending?.timer);
    pending = null;
    state = "searching";
    forget();
    onEvent({ t: "back" });
    onStatus(why ?? "Searching for an opponent with these rules…");
    setTimeout(tryPropose, 500 + Math.random() * 1500);
  };

  // A chi si può proporre: chi ha la chiave più grande, non in pausa dopo un silenzio. Prima chi ha rinnovato
  // l'annuncio più di recente: è quasi certamente ancora lì, mentre una scheda chiusa lascia l'annuncio fino alla
  // scadenza senza più rinnovarlo.
  const candidates = (except = null) => {
    const t = Date.now();
    return others.filter((s) => s.pk > me && s.pk !== except && (cooldown.get(s.pk) ?? 0) < t).sort((a, b) => b.at - a.at);
  };

  /**
   * Si sta aspettando chi non risponde (un fantasma, o un client bloccato) mentre un altro giocatore libero cerca:
   * dopo SWITCH_MS si ritira l'offerta e si propone all'altro. Un accetto in ritardo del primo riceve un rifiuto.
   */
  function maybeSwitch() {
    if (state !== "proposing" || !pending || Date.now() - pending.at < SWITCH_MS) return false;
    if (!candidates(pending.pk).length) return false;
    send(pending.pk, { t: "mm-decline", id: pending.id });
    cooldown.set(pending.pk, Date.now() + COOLDOWN_MS);
    clearTimeout(pending.timer);
    pending = null;
    state = "searching";
    tryPropose();
    return true;
  }

  function tryPropose() {
    if (state !== "searching") return;
    const target = candidates()[0];
    if (!target) return;
    const id = crypto.getRandomValues(new Uint32Array(2)).join("-");
    state = "proposing";
    pending = { id, pk: target.pk, name: target.name, at: Date.now(), timer: setTimeout(() => { cooldown.set(target.pk, Date.now() + COOLDOWN_MS); back(); }, OFFER_MS) };
    offered.set(id, { pk: target.pk, name: target.name, at: Date.now() });
    onStatus(`Opponent found: ${target.name}. Waiting for their client…`);
    send(target.pk, { t: "mm-offer", id, queue });
  }

  const finish = (m) => {
    state = "matched";
    clearTimeout(pending?.timer);
    pending = null;
    cleanup();
    seekEvent("off");
    onMatch(m);
  };

  const offDirect = onDirect(async (m) => {
    if (state === "matched" || state === "stopped" || !HEX64.test(m.from) || typeof m.id !== "string" || m.id.length > 40) return;
    const seek = others.find((s) => s.pk === m.from);
    onEvent({ t: "recv", type: m.t, from: m.from, relay: m.relay });
    switch (m.t) {
      case "mm-offer": {
        // La stessa offerta ripetuta: l'accetto si ripete già da solo.
        if (state === "accepted" && pending?.id === m.id && pending.pk === m.from) return;
        // Offerta da chi ha la chiave più piccola, nella stessa coda e con un annuncio attivo. Se intanto si sta
        // proponendo a un altro (che magari non risponde più), vince l'offerta: si ritira la proposta.
        if (m.queue !== queue || !seek || !(m.from < me) || !(state === "searching" || state === "proposing")) return void send(m.from, { t: "mm-decline", id: m.id });
        if (state === "proposing") {
          send(pending.pk, { t: "mm-decline", id: pending.id });
          clearTimeout(pending.timer);
        }
        state = "accepted";
        accepted.set(m.id, { pk: m.from, name: seek.name, at: Date.now() });
        pending = { id: m.id, pk: m.from, name: seek.name, timer: setTimeout(() => back(`${seek.name}'s client did not answer: searching again…`), CONFIRM_MS) };
        onStatus(`Opponent found: ${seek.name}. Waiting for the Room…`);
        send(m.from, { t: "mm-accept", id: m.id });
        return;
      }
      case "mm-accept": {
        const mine = offered.get(m.id);
        if (!mine || mine.pk !== m.from) return;
        // Accetto in ritardo: vale se si sta ancora cercando, altrimenti si annulla.
        const late = !(state === "proposing" && pending?.id === m.id);
        if (late && state !== "searching") return void send(m.from, { t: "mm-decline", id: m.id });
        offered.delete(m.id);
        clearTimeout(pending?.timer);
        const opp = { pk: m.from, name: mine.name };
        state = "matched";
        let room;
        try {
          room = await createRoom();
        } catch (e) {
          send(m.from, { t: "mm-decline", id: m.id });
          state = "searching";
          back(`Could not create the Room: ${e.message}`);
          return;
        }
        // La conferma parte più volte: dopo finish() non si ascoltano più le ripetizioni dell'accetto.
        const confirm = () => send(m.from, { t: "mm-confirm", id: m.id, room });
        confirm();
        setTimeout(confirm, 2000);
        setTimeout(confirm, 6000);
        finish({ room, host: true, opponent: opp });
        return;
      }
      case "mm-decline":
        // Rifiuto dell'offerta, o chi aveva proposto ha smesso di cercare.
        if ((state === "proposing" || state === "accepted") && pending?.id === m.id && pending.pk === m.from) {
          cooldown.set(m.from, Date.now() + COOLDOWN_MS / 3);
          back();
        }
        return;
      case "mm-confirm": {
        const ok = accepted.get(m.id);
        if (!ok || ok.pk !== m.from || !ROOM.test(m.room ?? "")) return;
        // Conferma in ritardo: chi l'ha mandata ci aspetta già nella stanza, quindi si va anche se intanto si stava
        // proponendo a un altro (che riceve un rifiuto).
        if (state === "proposing" && pending) send(pending.pk, { t: "mm-decline", id: pending.id });
        else if (state !== "accepted" && state !== "searching") return;
        finish({ room: m.room, host: false, opponent: { pk: m.from, name: ok.name } });
      }
    }
  });

  function cleanup() {
    removeEventListener("pagehide", onPageHide);
    clearInterval(refresh);
    clearInterval(resender);
    stopWatch();
    offDirect();
  }

  return {
    stop() {
      if (state === "matched" || state === "stopped") return;
      if ((state === "proposing" || state === "accepted") && pending) send(pending.pk, { t: "mm-decline", id: pending.id });
      clearTimeout(pending?.timer);
      state = "stopped";
      cleanup();
      seekEvent("off");
    },
  };
}
