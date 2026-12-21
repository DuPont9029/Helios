// Collegamento che si riprende: durante una classificata, se il P2P cade (rete persa, cambio di Wi-Fi, cavo staccato) i
// due client si ritrovano da soli sui relay Nostr (nostr-relay-link.js) e il duello continua da dov'era. Chi lo usa vede
// sempre lo stesso collegamento: "message" e "close" come prima, più
//   "down"  collegamento perso, si cerca l'altro;
//   "wait"  ogni secondo mentre si aspetta: detail { left (ms), online };
//   "up"    ritrovato: quello che non era arrivato è stato rimandato.
// "close" arriva solo quando è finita davvero: uscita dichiarata ("rs-bye") o RESUME_MS di attesa (expired = true).
//
// Finché enable() non viene chiamata (duelli non classificati, client di prima) è trasparente. Poi ogni messaggio
// viaggia numerato in { t: "rs", n, a, m } (a = ultimo ricevuto) e si tiene finché l'altro non lo conferma.
export const RESUME_MS = 10 * 60 * 1000; // tempo in tutto per tornare, in un duello
const ACK_EVERY = 20;
const BYE_MS = 400; // dopo "rs-bye": gli ultimi messaggi (es. la firma della sconfitta) possono arrivare subito dopo

export class ResumeLink extends EventTarget {
  constructor() {
    super();
    this.inner = null;
    this.closed = false;
    this.enabled = false;
    this.lost = false; // collegamento caduto, si sta cercando l'altro
    this.expired = false; // chiuso perché l'altro non è tornato
    this.wasOffline = false; // nell'ultima caduta era questo client a essere senza rete
    this.out = 0;
    this.in = 0;
    this.buffer = [];
    this.unacked = 0;
    this.waited = 0;
  }

  get maxMessage() {
    return this.inner?.maxMessage;
  }

  routeInfo() {
    return this.inner?.routeInfo?.() ?? Promise.resolve(null);
  }

  attach(inner) {
    this.inner = inner;
    inner.addEventListener("message", (e) => inner === this.inner && this.receive(e.detail));
    inner.addEventListener("close", (e) => inner === this.inner && this.dropped(e.detail));
    if (inner.closed) this.dropped();
  }

  /**
   * Da adesso il collegamento si riprende. open() → Promise<canale dei relay> (relayChannel, stessa stanza per i due);
   * a ogni duello nuovo il tempo per tornare riparte.
   */
  enable(open, ms = RESUME_MS) {
    this.waited = 0;
    if (this.enabled) return;
    this.enabled = true;
    this.open = open;
    this.ms = ms;
    this.onPageHide = () => !this.lost && this.raw({ t: "rs-bye" });
    globalThis.addEventListener?.("pagehide", this.onPageHide);
  }

  raw(msg) {
    try {
      if (!this.inner?.closed) this.inner?.send(msg);
    } catch (e) {
      console.warn("Link:", e?.message ?? e); // canale che si sta chiudendo: si rimanda dopo
    }
  }

  send(obj) {
    if (this.closed) return;
    if (!this.enabled) return this.inner.send(obj);
    const m = { t: "rs", n: ++this.out, a: this.in, m: obj };
    this.buffer.push(m);
    if (!this.lost) this.raw(m);
  }

  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  acked(a) {
    if (Number.isInteger(a)) this.buffer = this.buffer.filter((x) => x.n > a);
  }

  receive(msg) {
    if (this.closed) return;
    switch (msg?.t) {
      case "rs":
        this.acked(msg.a);
        if (msg.n !== this.in + 1) return; // già ricevuto
        this.in = msg.n;
        if (++this.unacked >= ACK_EVERY) {
          this.unacked = 0;
          this.raw({ t: "rs-ack", a: this.in });
        }
        return this.emit("message", msg.m);
      case "rs-ack":
        return this.acked(msg.a);
      case "rs-sync":
        // L'altro è tornato e dice cosa ha: si rimanda il resto.
        this.acked(msg.a);
        for (const m of this.buffer) this.raw({ ...m, a: this.in });
        return this.found();
      case "rs-bye":
        clearTimeout(this.byeTimer);
        this.byeTimer = setTimeout(() => this.finish("Your opponent left"), BYE_MS);
        return;
      default:
        return this.emit("message", msg);
    }
  }

  dropped(reason) {
    if (this.closed) return;
    if (!this.enabled || this.byeTimer) return this.finish(reason);
    if (!this.lost) {
      this.lost = true;
      this.wasOffline = false;
      this.last = Date.now();
      this.timer = setInterval(() => this.tick(), 1000);
      this.emit("down", reason);
    }
    this.search();
  }

  /** Canale sui relay: resta aperto finché l'altro non arriva. */
  async search() {
    const id = (this.searching = (this.searching ?? 0) + 1);
    this.channel = null;
    try {
      const ch = await this.open();
      if (this.closed || id !== this.searching) return ch.close();
      this.channel = ch;
      ch.request();
      const link = await ch.ready;
      if (this.closed || id !== this.searching) return link.close();
      this.attach(link);
      this.raw({ t: "rs-sync", a: this.in });
    } catch (e) {
      console.warn("Link:", e?.message ?? e);
      setTimeout(() => !this.closed && this.lost && id === this.searching && this.search(), 5000);
    }
  }

  found() {
    if (!this.lost) return;
    this.lost = false;
    clearInterval(this.timer);
    this.emit("up");
  }

  /** Conta solo il tempo in cui questo client è in rete: chi era scollegato non può dire che è sparito l'altro. */
  tick() {
    const now = Date.now();
    const dt = Math.min(5000, now - this.last); // computer in pausa: non conta
    this.last = now;
    const online = globalThis.navigator?.onLine !== false && !!this.channel?.online();
    if (online) this.waited += dt;
    else if (this.channel) this.wasOffline = true;
    if (this.waited >= this.ms) {
      this.expired = true;
      return this.finish("Your opponent did not come back");
    }
    this.emit("wait", { left: this.ms - this.waited, online });
  }

  finish(reason) {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    clearTimeout(this.byeTimer);
    if (this.onPageHide) globalThis.removeEventListener?.("pagehide", this.onPageHide);
    this.channel?.close();
    if (!this.inner?.closed) this.inner?.close();
    this.emit("close", reason);
  }

  close(reason) {
    if (this.closed) return;
    if (this.enabled && !this.lost) this.raw({ t: "rs-bye" });
    this.finish(reason);
  }
}
