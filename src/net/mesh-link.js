// Duelli via Meshtastic (LoRa), senza internet: il browser parla con la propria radio (Bluetooth o USB) e le due radio
// si scambiano i messaggi del duello sulla mesh. Il duello è in lockstep (duel/session.js), quindi in partita passano
// solo le risposte, poche decine di byte; il messaggio iniziale ("hello", net/match.js) porta anche mazzo, foto del
// profilo e carte personalizzate e su LoRa può metterci molto (si vede l'avanzamento).
//
// Sopra i pacchetti di Meshtastic (al massimo ~230 byte, porta PRIVATE_APP) c'è un piccolo protocollo:
//  - ricerca: chi ospita manda ogni tanto un "beacon" in broadcast con il suo nome; chi entra risponde con "join"
//    diretto a quel nodo e l'host conferma con "accept" (con l'id del collegamento);
//  - dati: i messaggi (JSON compresso, come net/peer.js) diventano un flusso di byte diviso in pezzi numerati, con
//    conferme cumulative end-to-end e reinvio (le conferme di Meshtastic possono arrivare anche da un nodo intermedio).
import { encode, decode } from "./peer.js";

const MAGIC = 0xa7;
const T = { BEACON: 1, JOIN: 2, ACCEPT: 3, BUSY: 4, DATA: 5, ACK: 6, BYE: 7 };
// Intestazione dei dati: magic, tipo, link (2 byte), seq (4), ack (4) = 12 byte; il resto è il pezzo del flusso.
const HEAD = 12;
const CHUNK = 180;
const WINDOW = 4; // pezzi in volo senza conferma
const LOST_AFTER = 15 * 60 * 1000; // nessun progresso per così tanto: collegamento perso
const PROTO = 1;

async function pipeBytes(bytes, stream) {
  const s = new Blob([bytes]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(s).arrayBuffer());
}

const u32 = (dv, o) => dv.getUint32(o, false);

function packet(type, link = 0, seq = 0, ack = 0, body = new Uint8Array(0)) {
  const out = new Uint8Array(HEAD + body.length);
  const dv = new DataView(out.buffer);
  out[0] = MAGIC;
  out[1] = type;
  dv.setUint16(2, link, false);
  dv.setUint32(4, seq >>> 0, false);
  dv.setUint32(8, ack >>> 0, false);
  out.set(body, HEAD);
  return out;
}

function parse(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < HEAD || bytes[0] !== MAGIC) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { type: bytes[1], link: dv.getUint16(2, false), seq: u32(dv, 4), ack: u32(dv, 8), body: bytes.subarray(HEAD) };
}

const jsonBody = (obj) => new TextEncoder().encode(JSON.stringify(obj));
function readJson(body) {
  try {
    return JSON.parse(new TextDecoder().decode(body));
  } catch {
    return null;
  }
}

/** Nome leggibile di un nodo Meshtastic (come nelle app: !aabbccdd). */
export const nodeId = (num) => `!${(num >>> 0).toString(16).padStart(8, "0")}`;

/** true se questo browser può collegarsi a una radio (Bluetooth o USB). */
export const meshSupport = () => ({ bluetooth: !!navigator.bluetooth, serial: !!navigator.serial });

/**
 * Collega la radio. kind: "bluetooth" | "serial". La libreria di Meshtastic si carica solo qui.
 * port / device: porta USB o radio Bluetooth già autorizzate (senza chiedere di nuovo); altrimenti il browser
 * chiede di sceglierla (serve un clic dell'utente).
 * @returns {Promise<Radio>}
 */
export async function connectRadio(kind, { port = null, device: bt = null } = {}) {
  const { MeshDevice, Protobuf, Types } = await import("@meshtastic/core");
  let transport;
  if (kind === "serial") {
    const { TransportWebSerial } = await import("@meshtastic/transport-web-serial");
    transport = port ? await TransportWebSerial.createFromPort(port) : await TransportWebSerial.create();
  } else {
    const { TransportWebBluetooth } = await import("@meshtastic/transport-web-bluetooth");
    transport = bt ? await TransportWebBluetooth.createFromDevice(bt) : await TransportWebBluetooth.create();
  }
  const device = new MeshDevice(transport);
  // La libreria scrive ogni pacchetto nella console: niente log (gli errori arrivano comunque come eccezioni).
  if (device.log?.settings) device.log.settings.minLevel = 7;
  return new Radio(device, Protobuf.Portnums.PortNum.PRIVATE_APP, Types.DeviceStatusEnum);
}

/** Radio collegata: invio e ricezione dei pacchetti di Helios (porta PRIVATE_APP). */
export class Radio extends EventTarget {
  constructor(device, port, Status) {
    super();
    this.device = device;
    this.port = port;
    this.channel = 0;
    this.myNode = 0;
    this.closed = false;
    this.listeners = new Set();
    device.events.onMyNodeInfo.subscribe((info) => (this.myNode = info.myNodeNum >>> 0));
    device.events.onPrivatePacket.subscribe((p) => {
      if ((p.from >>> 0) === this.myNode) return;
      const pk = parse(p.data);
      if (pk) for (const fn of [...this.listeners]) fn(pk, p.from >>> 0, p);
    });
    device.events.onDeviceStatus.subscribe((s) => {
      if (s === Status.DeviceDisconnected && !this.closed) this.close("The radio disconnected");
    });
    // Configurazione: la radio manda le sue impostazioni e l'elenco dei nodi (con una mesh grande anche un minuto).
    // Se tace (es. si è riavviata all'apertura della porta e la richiesta è andata persa) la si richiede.
    const started = Date.now();
    let rx = 0;
    let lastRx = 0;
    device.events.onFromRadio.subscribe(() => {
      rx++;
      lastRx = Date.now();
    });
    this.ready = new Promise((resolve, reject) => {
      const check = setInterval(() => {
        const now = Date.now();
        if (!rx && now - started > 30000) {
          clearInterval(check);
          reject(new Error("The radio does not answer on this port. Check that the serial console is enabled in the radio (Meshtastic app → Settings → Security → Serial console) and that no other app is connected to it (Meshtastic app, web client, serial monitor), then retry."));
        } else if (rx && now - started > 4 * 60000) {
          clearInterval(check);
          reject(new Error(`The radio sent ${rx} messages but did not finish its configuration: restart it and retry.`));
        } else if (now - Math.max(lastRx, started) > 8000) {
          device.configure().catch(() => {});
        }
      }, 8000);
      device.events.onDeviceStatus.subscribe((s) => {
        if (s === Status.DeviceConfigured) {
          clearInterval(check);
          resolve(this);
        }
      });
    });
    device.configure().catch(() => {});
    // USB: senza un battito ogni tanto la radio chiude la seriale dopo 15 minuti.
    device.setHeartbeatInterval?.(60000);
  }

  /** Ascolta i pacchetti di Helios: fn(packet, fromNode). Restituisce la funzione per smettere. */
  listen(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Manda un pacchetto (dest = numero del nodo o "broadcast"). Non aspetta la conferma della mesh. */
  send(bytes, dest) {
    if (this.closed) return;
    this.device.sendPacket(bytes, this.port, dest, this.channel, dest !== "broadcast", false).catch(() => {});
  }

  close(reason) {
    if (this.closed) return;
    this.closed = true;
    this.listeners.clear();
    this.device.disconnect().catch(() => {});
    this.dispatchEvent(new CustomEvent("close", { detail: reason }));
  }
}

/**
 * Host: manda il beacon finché qualcuno non entra. info: { name, data, tag } (nome, versione dei dati e cosa offre:
 * es. { c: codice della stanza } o { q: coda del matchmaking }).
 * @returns {{ ready: Promise<MeshLink>, cancel(): void }}
 */
export function hostTable(radio, info, { every = 30000 } = {}) {
  const room = crypto.getRandomValues(new Uint16Array(1))[0] || 1;
  let link = null;
  let timer = 0;
  let off = () => {};
  const beacon = () => radio.send(packet(T.BEACON, room, 0, 0, jsonBody({ p: PROTO, n: String(info.name).slice(0, 24), d: info.data, ...(info.tag ? { t: info.tag } : {}) })), "broadcast");
  const ready = new Promise((resolve) => {
    off = radio.listen((pk, from) => {
      if (pk.type !== T.JOIN || pk.link !== room) return;
      // "join" ripetuto (l'"accept" si è perso): si conferma di nuovo allo stesso nodo.
      if (link) {
        if (link.peer === from) radio.send(packet(T.ACCEPT, room, 0, 0, jsonBody({ p: PROTO })), from);
        else radio.send(packet(T.BUSY, room), from);
        return;
      }
      const req = readJson(pk.body);
      if (req?.p !== PROTO) return radio.send(packet(T.BUSY, room, 0, 0, jsonBody({ why: "version" })), from);
      clearInterval(timer);
      radio.send(packet(T.ACCEPT, room, 0, 0, jsonBody({ p: PROTO })), from);
      link = new MeshLink(radio, from, room);
      resolve(link);
    });
  });
  beacon();
  timer = setInterval(beacon, every);
  return {
    room,
    ready,
    cancel() {
      clearInterval(timer);
      if (!link) off();
    },
  };
}

/**
 * Ospite: ascolta i beacon. onTables(list) a ogni novità; list = [{ node, id, name, data, tag, room, seen }].
 * @returns {{ join(table): Promise<MeshLink>, stop(): void }}
 */
export function findTables(radio, onTables) {
  const tables = new Map();
  const draw = () => onTables([...tables.values()].sort((a, b) => b.seen - a.seen));
  const off = radio.listen((pk, from) => {
    if (pk.type !== T.BEACON) return;
    const b = readJson(pk.body);
    if (!b) return;
    tables.set(from, { node: from, id: nodeId(from), name: String(b.n ?? "Duelist").slice(0, 24), data: String(b.d ?? "?"), proto: b.p, tag: b.t && typeof b.t === "object" ? b.t : null, room: pk.link, seen: Date.now() });
    draw();
  });
  // i tavoli non più sentiti da 3 minuti spariscono
  const prune = setInterval(() => {
    let changed = false;
    for (const [k, t] of tables) if (Date.now() - t.seen > 180000) changed = tables.delete(k);
    if (changed) draw();
  }, 15000);
  let joining = null;
  return {
    join(table) {
      joining?.cancel();
      let timer = 0;
      let stopJoin = () => {};
      const p = new Promise((resolve, reject) => {
        const started = Date.now();
        const ask = () => {
          if (Date.now() - started > 3 * 60 * 1000) {
            stopJoin();
            reject(new Error(`${table.name} did not answer: you may be out of range, try again.`));
            return;
          }
          radio.send(packet(T.JOIN, table.room, 0, 0, jsonBody({ p: PROTO })), table.node);
        };
        const offJoin = radio.listen((pk, from) => {
          if (from !== table.node || pk.link !== table.room) return;
          if (pk.type === T.ACCEPT) {
            stopJoin();
            resolve(new MeshLink(radio, from, table.room));
          } else if (pk.type === T.BUSY) {
            stopJoin();
            reject(new Error(readJson(pk.body)?.why === "version" ? `${table.name} uses another version of Helios.` : `${table.name} is already playing with someone else.`));
          }
        });
        stopJoin = () => {
          clearInterval(timer);
          offJoin();
        };
        ask();
        timer = setInterval(ask, 15000);
      });
      joining = { cancel: () => stopJoin() };
      return p;
    },
    stop() {
      joining?.cancel();
      clearInterval(prune);
      off();
    },
  };
}

/**
 * Collegamento con l'altro giocatore sulla mesh, con la stessa interfaccia di PeerLink (net/peer.js): send(obj),
 * eventi "message", "close" e "progress" ({ sent, total, received, receiving }), close(), routeInfo().
 */
export class MeshLink extends EventTarget {
  constructor(radio, peer, linkId) {
    super();
    this.radio = radio;
    this.peer = peer;
    this.linkId = linkId;
    this.closed = false;
    // Timeout dei messaggi attesi (net/match.js LinkMux.next) moltiplicati: su LoRa il "hello" può metterci ore.
    this.slow = 300;
    // in uscita
    this.outBuf = new Uint8Array(0); // byte non ancora divisi in pezzi
    this.pending = []; // [{ seq, bytes }] inviati e non confermati
    this.nextSeq = 1;
    this.acked = 0; // ultimo seq confermato dall'altro
    this.sentAt = 0;
    this.rto = 8000;
    this.lastProgress = Date.now();
    this.encodeChain = Promise.resolve();
    // in entrata
    this.received = 0; // ultimo seq consecutivo ricevuto
    this.early = new Map(); // seq -> pezzo arrivato fuori ordine
    this.inBuf = new Uint8Array(0);
    this.decodeChain = Promise.resolve();
    this.ackTimer = 0;
    this.stats = { queuedBytes: 0, inBytes: 0, inTotal: 0 };
    this.off = radio.listen((pk, from) => from === peer && pk.link === linkId && this.onPacket(pk));
    this.onRadioClose = (e) => this.close(e.detail || "The radio disconnected");
    radio.addEventListener("close", this.onRadioClose);
    this.tick = setInterval(() => this.retransmit(), 1000);
  }

  /** Come PeerLink.send: l'oggetto viene compresso e messo in coda (l'ordine resta quello delle chiamate). */
  send(obj) {
    if (this.closed) return;
    this.encodeChain = this.encodeChain.then(async () => {
      const raw = await pipeBytes(new TextEncoder().encode(encode(obj)), new CompressionStream("deflate-raw"));
      const framed = new Uint8Array(4 + raw.length);
      new DataView(framed.buffer).setUint32(0, raw.length, false);
      framed.set(raw, 4);
      this.outBuf = concat(this.outBuf, framed);
      this.stats.queuedBytes += framed.length;
      this.pump();
    }).catch((e) => console.warn("Mesh send:", e));
  }

  pump() {
    while (!this.closed && this.pending.length < WINDOW && this.outBuf.length) {
      const bytes = this.outBuf.subarray(0, CHUNK);
      this.outBuf = this.outBuf.slice(bytes.length);
      const item = { seq: this.nextSeq++, bytes };
      this.pending.push(item);
      this.transmit(item);
    }
    this.progress();
  }

  transmit(item) {
    clearTimeout(this.ackTimer); // la conferma viaggia con i dati
    this.ackTimer = 0;
    this.sentAt = Date.now();
    this.radio.send(packet(T.DATA, this.linkId, item.seq, this.received, item.bytes), this.peer);
  }

  retransmit() {
    if (this.closed) return;
    if (this.pending.length && Date.now() - this.sentAt > this.rto) {
      // nessuna conferma in tempo: si rimandano i pezzi non confermati, con attese sempre più lunghe
      this.rto = Math.min(this.rto * 1.6, 60000);
      for (const item of this.pending) this.transmit(item);
    }
    if (Date.now() - this.lastProgress > LOST_AFTER && (this.pending.length || this.outBuf.length)) {
      this.close("No answer from the other radio for 15 minutes");
    }
  }

  onPacket(pk) {
    if (pk.type === T.BYE) return this.close("Your opponent left");
    if (pk.type !== T.DATA && pk.type !== T.ACK) return;
    // conferma cumulativa
    if (pk.ack > this.acked) {
      this.acked = pk.ack;
      const before = this.pending.length;
      this.pending = this.pending.filter((x) => x.seq > pk.ack);
      if (this.pending.length < before) {
        this.lastProgress = Date.now();
        this.rto = 8000;
        if (this.pending.length) this.sentAt = Date.now();
        this.pump();
      }
    }
    if (pk.type !== T.DATA) return;
    this.lastProgress = Date.now();
    if (pk.seq === this.received + 1) {
      this.accept(pk.body);
      this.received = pk.seq;
      // pezzi arrivati prima, ora in ordine
      while (this.early.has(this.received + 1)) {
        this.accept(this.early.get(this.received + 1));
        this.early.delete(++this.received);
      }
    } else if (pk.seq > this.received + 1 && this.early.size < 64) {
      this.early.set(pk.seq, pk.body.slice());
    }
    // conferma (anche dei doppioni: la nostra precedente si è persa), dopo un attimo per unirla ai dati in uscita
    if (!this.ackTimer) {
      this.ackTimer = setTimeout(() => {
        this.ackTimer = 0;
        if (!this.closed) this.radio.send(packet(T.ACK, this.linkId, 0, this.received), this.peer);
      }, 600);
    }
  }

  accept(bytes) {
    this.inBuf = concat(this.inBuf, bytes);
    this.stats.inBytes += bytes.length;
    while (this.inBuf.length >= 4) {
      const len = new DataView(this.inBuf.buffer, this.inBuf.byteOffset).getUint32(0, false);
      if (len > 8 * 1024 * 1024) return this.close("Invalid data from the other radio");
      this.stats.inTotal = len + 4;
      if (this.inBuf.length < 4 + len) break;
      const raw = this.inBuf.slice(4, 4 + len);
      this.inBuf = this.inBuf.slice(4 + len);
      this.stats.inBytes = this.inBuf.length;
      this.stats.inTotal = 0;
      this.decodeChain = this.decodeChain.then(async () => {
        const text = new TextDecoder().decode(await pipeBytes(raw, new DecompressionStream("deflate-raw")));
        let msg;
        try {
          msg = decode(text);
        } catch {
          return;
        }
        if (!this.closed) this.dispatchEvent(new CustomEvent("message", { detail: msg }));
      }).catch((e) => console.warn("Mesh receive:", e));
    }
    this.progress();
  }

  progress() {
    const unsent = this.outBuf.length + this.pending.reduce((n, x) => n + x.bytes.length, 0);
    this.dispatchEvent(new CustomEvent("progress", { detail: {
      sending: unsent, sendTotal: this.stats.queuedBytes,
      receiving: this.stats.inTotal ? this.stats.inBytes : 0, receiveTotal: this.stats.inTotal,
    } }));
    if (!unsent) this.stats.queuedBytes = 0;
  }

  /** Per la schermata di collegamento (come PeerLink.routeInfo). */
  async routeInfo() {
    return { local: "mesh", remote: "mesh", protocol: "lora", rtt: null };
  }

  close(reason) {
    if (this.closed) return;
    // l'altro lo sa subito (se il pacchetto arriva); altrimenti se ne accorge dopo 15 minuti
    if (!reason) this.radio.send(packet(T.BYE, this.linkId), this.peer);
    this.closed = true;
    clearInterval(this.tick);
    clearTimeout(this.ackTimer);
    this.off();
    this.radio.removeEventListener("close", this.onRadioClose);
    this.dispatchEvent(new CustomEvent("close", { detail: reason }));
  }
}

function concat(a, b) {
  if (!a.length) return b.slice();
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}
