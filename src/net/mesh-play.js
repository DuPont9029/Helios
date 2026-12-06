// Duelli online senza internet (Settings → Offline Duel): quando il dispositivo non è in rete, la schermata dei duelli
// online usa la radio Meshtastic al posto dei relay e del server. Stesse funzioni, stesso aspetto:
//  - stanza con codice: chi la crea annuncia il codice sulla mesh, chi lo scrive cerca quell'annuncio ed entra;
//  - matchmaking: chi cerca annuncia la coda (le regole) e ascolta gli altri; fra due nella stessa coda entra
//    quello con il numero di nodo più alto nel tavolo dell'altro.
// La radio si collega una volta (USB o Bluetooth) e resta collegata; quelle già autorizzate si ricollegano da sole.
import { connectRadio, hostTable, findTables, nodeId, meshSupport } from "./mesh-link.js";
import { settings } from "../data/settings.js";
import { signalingAvailable } from "./signaling.js";
import { relayStatus } from "./social.js";
import { eloRelays } from "./elo.js";

// ---------------------------------------------------------------- rete

let online = navigator.onLine;
let lastCheck = 0;
const netListeners = new Set();
const setOnline = (v) => {
  if (v === online) return;
  online = v;
  for (const fn of [...netListeners]) fn(v);
};

/** Un relay Nostr (gli stessi che Helios usa già) risponde via HTTPS? La risposta non serve: basta che arrivi. */
async function relayReachable(timeoutMs) {
  const urls = eloRelays().slice(0, 3).map((u) => u.replace(/^ws/, "http"));
  if (!urls.length) return false;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    await Promise.any(urls.map((u) => fetch(u, { mode: "no-cors", cache: "no-store", signal: ctrl.signal })));
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(t);
  }
}

/**
 * Il dispositivo è davvero in internet? navigator.onLine dice solo se c'è una rete (l'hotspot di un telefono senza dati
 * conta come rete): si guarda anche se i relay Nostr sono collegati o raggiungibili, o se il server risponde.
 */
export async function checkOnline() {
  if (!navigator.onLine) {
    setOnline(false);
    return false;
  }
  if (relayStatus().some((r) => r.connected)) {
    setOnline(true);
    return true;
  }
  const [a, b] = await Promise.all([relayReachable(4000), signalingAvailable(4000)]);
  lastCheck = Date.now();
  setOnline(a || b);
  return a || b;
}
export const isOnline = () => online;

/** fn(online) quando la rete cambia; restituisce la funzione per smettere. Mentre qualcuno ascolta, si ricontrolla. */
export function onNetChange(fn) {
  netListeners.add(fn);
  const recheck = () => checkOnline().catch(() => {});
  addEventListener("online", recheck);
  addEventListener("offline", recheck);
  const timer = setInterval(() => Date.now() - lastCheck > 15000 && recheck(), 20000);
  return () => {
    netListeners.delete(fn);
    removeEventListener("online", recheck);
    removeEventListener("offline", recheck);
    clearInterval(timer);
  };
}

// ---------------------------------------------------------------- radio

let radio = null;
let connecting = null;
const radioListeners = new Set();
const radioChanged = () => {
  for (const fn of [...radioListeners]) fn(radio);
};

export const meshAvailable = () => {
  const s = meshSupport();
  return s.serial || s.bluetooth;
};
export const currentRadio = () => (radio && !radio.closed ? radio : null);
export const radioLabel = (r = currentRadio()) => (r ? `radio ${nodeId(r.myNode)}` : "");

/** fn(radio | null) quando la radio si collega o si scollega. */
export function onRadioChange(fn) {
  radioListeners.add(fn);
  return () => radioListeners.delete(fn);
}

const preferredKind = () => {
  const s = meshSupport();
  if (settings.meshKind === "bluetooth" && s.bluetooth) return "bluetooth";
  if (settings.meshKind === "serial" && s.serial) return "serial";
  return s.serial ? "serial" : "bluetooth";
};

/** Porta USB o radio Bluetooth già autorizzate in questo browser (si ricollegano senza chiedere). */
async function knownDevice(kind) {
  try {
    if (kind === "serial") return { port: (await navigator.serial.getPorts())[0] ?? null };
    return { device: (await navigator.bluetooth.getDevices?.())?.[0] ?? null };
  } catch {
    return {};
  }
}

/**
 * La radio pronta. ask = true: se non ce n'è una già autorizzata il browser chiede di sceglierla (va chiamata subito
 * dopo un clic). kind: "serial" | "bluetooth" (di base quello scelto in Settings). onStatus(testo) mentre si collega.
 */
export async function getRadio({ ask = false, kind = preferredKind(), onStatus = () => {} } = {}) {
  if (currentRadio()) return radio;
  if (connecting) return connecting;
  connecting = (async () => {
    const known = await knownDevice(kind);
    if (!known.port && !known.device && !ask) throw new Error("No Meshtastic radio connected");
    onStatus(known.port || known.device ? "Connecting to your Meshtastic radio…" : kind === "serial" ? "Choose your Meshtastic radio's USB port…" : "Choose your Meshtastic radio in the Bluetooth list…");
    const r = await connectRadio(kind, known);
    try {
      onStatus("Radio connected: reading its configuration…");
      await r.ready;
    } catch (e) {
      r.close();
      throw e;
    }
    r.channel = settings.meshChannel | 0;
    settings.meshKind = kind;
    r.addEventListener("close", () => {
      if (radio === r) radio = null;
      radioChanged();
    });
    radio = r;
    radioChanged();
    return r;
  })();
  try {
    return await connecting;
  } catch (e) {
    if (e?.name === "NotFoundError") throw new Error("No radio chosen.");
    throw e;
  } finally {
    connecting = null;
  }
}

export function disconnectRadio() {
  radio?.close("Disconnected");
  radio = null;
  radioChanged();
}

/** Canale dei duelli (Settings): vale subito anche per la radio collegata. */
export function setMeshChannel(ch) {
  settings.meshChannel = ch | 0;
  if (radio) radio.channel = ch | 0;
}

// ---------------------------------------------------------------- stanze e matchmaking

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const newCode = () => [...crypto.getRandomValues(new Uint8Array(6))].map((b) => ALPHABET[b % ALPHABET.length]).join("");

/**
 * Stanza sulla mesh, con la stessa forma di connectViaServer (net/signaling.js): room = null la crea (il codice arriva
 * in .room), altrimenti cerca la stanza con quel codice ed entra. info: { name, data }.
 * @returns {{ room: Promise<string>, ready: Promise<{ link, host: boolean }>, cancel(): void }}
 */
export function meshRoom(r, { room = null, name, data, onStatus = () => {} }) {
  if (!room) {
    const code = newCode();
    const table = hostTable(r, { name, data, tag: { c: code } });
    onStatus(`Room ${code} announced by your ${radioLabel(r)}: waiting for your opponent (the announcement is repeated every 30 seconds).`);
    return { room: Promise.resolve(code), ready: table.ready.then((link) => ({ link, host: true })), cancel: () => table.cancel() };
  }
  const code = room.toUpperCase();
  let finder = null;
  let done = false;
  const ready = new Promise((resolve, reject) => {
    let trying = false;
    onStatus(`Looking for Room ${code} on the mesh with your ${radioLabel(r)} (up to 30 seconds)…`);
    finder = findTables(r, async (tables) => {
      const t = tables.find((x) => x.tag?.c === code);
      if (!t || trying || done) return;
      trying = true;
      onStatus(`Room ${code} found (${t.name}, ${t.id}): joining…`);
      try {
        const link = await finder.join(t);
        done = true;
        finder.stop();
        resolve({ link, host: false });
      } catch (e) {
        done = true;
        finder.stop();
        reject(e);
      }
    });
  });
  return {
    room: Promise.resolve(code),
    ready,
    cancel() {
      done = true;
      finder?.stop();
    },
  };
}

/**
 * Matchmaking sulla mesh: si annuncia la coda (queue: impronta delle regole e dei dati) e si ascoltano gli altri.
 * onMatch({ link, host, opponent: { name, id } }). onStatus(testo).
 * @returns {{ stop(): void }}
 */
export function meshFindMatch(r, { queue, name, data, onMatch, onStatus = () => {} }) {
  let stopped = false;
  let table = null;
  let joining = false;
  const seen = new Map(); // nodo -> nome (per dire con chi si gioca quando entra lui nel nostro tavolo)
  const open = () => {
    table = hostTable(r, { name, data, tag: { q: queue } });
    const t = table;
    t.ready.then((link) => {
      if (stopped || table !== t) return link.close();
      stop();
      const opp = seen.get(link.peer);
      onMatch({ link, host: true, opponent: { name: opp ?? "Duelist", id: nodeId(link.peer) } });
    });
  };
  const finder = findTables(r, async (tables) => {
    for (const t of tables) seen.set(t.node, t.name);
    if (stopped || joining) return;
    // stessa coda e stessi dati; entra chi ha il nodo più alto (l'altro aspetta nel suo tavolo)
    const other = tables.find((t) => t.tag?.q === queue && t.data === data && t.node < r.myNode && Date.now() - t.seen < 90000);
    if (!other) return;
    joining = true;
    table?.cancel();
    table = null;
    onStatus(`Found ${other.name} (${other.id}) on the mesh: connecting…`);
    try {
      const link = await finder.join(other);
      if (stopped) return link.close();
      stop();
      onMatch({ link, host: false, opponent: { name: other.name, id: other.id } });
    } catch (e) {
      if (stopped) return;
      joining = false;
      onStatus(`${e.message} Still searching…`);
      open();
    }
  });
  const stop = () => {
    stopped = true;
    table?.cancel();
    finder.stop();
  };
  open();
  onStatus(`Searching on the mesh with your ${radioLabel(r)}: players with the same rules nearby are matched automatically.`);
  return { stop };
}
