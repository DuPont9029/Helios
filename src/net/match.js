// Accordo iniziale tra i due peer prima del duello:
//  - scambio di nomi, versione dei dati e mazzi;
//  - seed condiviso con commit-reveal (nessuno dei due può sceglierlo da solo);
//  - lancio della moneta e scelta di chi inizia.
import { MAX_AVATAR } from "./public-profile.js";
import { db } from "../data/db.js";
import { banlistByName, validateDeck } from "../deck/deck.js";
import { validSleeve } from "../data/sleeve.js";
import { validPendulumIcons } from "../data/pendulum.js";
import { validMoai } from "../data/moai.js";
import { validRarities } from "../data/challenges.js";
import { validMessage, cleanOptions, BAD_RESPONSE, MAX_SIZE } from "./guard.js";
import { encode } from "./peer.js";
import { useRemoteBanlist } from "../data/custom-banlists.js";
import { customCardsForSending, useRemoteCards, restoreOwnCards } from "../data/custom-cards.js";
import { identity } from "./identity.js";
import { RankedGame } from "./elo.js";
import { ResumeLink } from "./resume-link.js";

// Messaggi tenuti da parte al massimo (per tipo, e della partita successiva): un avversario che ne manda
// a raffica non riempie la memoria.
const MAX_QUEUED = 500;

// 2: mazzi mescolati dal client con il seed comune + sleeve nel messaggio "hello".
// 3: ogni messaggio porta l'id della partita ("g") per la rivincita sullo stesso collegamento.
// 4: nella rivincita inizia chi ha perso, senza lancio della moneta.
// 5: partite al meglio di N (opzione bestOf dell'host).
// Versioni diverse produrrebbero ordini diversi del mazzo: il controllo le rifiuta.
export const PROTOCOL = 5;

/**
 * Smista i messaggi del DataChannel per tipo, tenendo in coda quelli non ancora attesi.
 * Ogni messaggio inviato porta l'id della partita corrente (g): con la rivincita il collegamento resta lo
 * stesso, quindi i messaggi rimasti della partita precedente vanno scartati e quelli della successiva
 * (l'avversario può arrivarci prima di noi) vanno tenuti da parte finché non ci arriviamo anche noi.
 */
export class LinkMux {
  constructor(link) {
    this.link = new ResumeLink(); // si riprende da solo nelle classificate (vedi negotiate)
    this.game = 0;
    this.handlers = new Map();
    this.queue = new Map();
    this.waiters = new Map();
    this.future = [];
    this.rankedGames = []; // partite classificate di questo collegamento (addRanked)
    this.strayResults = [];
    this.link.addEventListener("message", (e) => this.dispatch(e.detail));
    this.link.attach(link);
  }

  get closed() {
    return this.link.closed;
  }

  dispatch(msg) {
    // Messaggi dell'avversario: solo quelli con la forma prevista (vedi guard.js).
    if (!validMessage(msg)) {
      // Una mossa scartata non arriverà più: il duello lo deve sapere, altrimenti la aspetterebbe per sempre.
      if ((msg?.t !== "resp" && msg?.t !== BAD_RESPONSE) || !Number.isInteger(msg.g)) return;
      msg = { t: BAD_RESPONSE, g: msg.g };
    }
    if (msg.t === "rank-result") return this.rankResult(msg);
    const g = msg.g ?? this.game;
    if (g < this.game) return; // residuo di una partita già chiusa
    if (g > this.game) {
      if (g === this.game + 1 && this.future.length < MAX_QUEUED) this.future.push(msg);
      return;
    }
    const t = msg?.t;
    const w = this.waiters.get(t)?.shift();
    if (w) return w(msg);
    const h = this.handlers.get(t);
    if (h) return h(msg);
    if (!this.queue.has(t)) this.queue.set(t, []);
    if (this.queue.get(t).length < MAX_QUEUED) this.queue.get(t).push(msg);
  }

  /**
   * Firma del risultato di una classificata: va alla partita di cui è l'hash, non a quella in corso. In una serie il
   * duello successivo comincia subito, spesso prima che le due firme siano arrivate.
   */
  rankResult(msg) {
    const game = this.rankedGames.find((x) => x.owns(msg.hash));
    if (game) game.receiveResult(msg);
    else if (this.strayResults.length < 20) this.strayResults.push(msg);
  }

  /** Classificata iniziata (le due firme dello start ci sono): da qui riceve le sue firme, anche quelle già arrivate. */
  addRanked(game) {
    this.rankedGames = [...this.rankedGames.slice(-9), game];
    for (const m of this.strayResults.splice(0)) if (game.owns(m.hash)) game.receiveResult(m);
  }

  /** Passa alla partita successiva: svuota code e gestori di quella vecchia, consegna i messaggi già arrivati della nuova. */
  newGame() {
    this.game++;
    this.handlers.clear();
    this.queue.clear();
    // Le attese pendenti (next) della partita vecchia non riceveranno più nulla: restano a scadere sul timeout.
    this.waiters.clear();
    const early = this.future.splice(0);
    for (const m of early) this.dispatch(m);
  }

  on(t, fn) {
    this.handlers.set(t, fn);
    for (const m of this.queue.get(t)?.splice(0) ?? []) fn(m);
  }

  next(t, timeoutMs = 120000) {
    const q = this.queue.get(t);
    if (q?.length) return Promise.resolve(q.shift());
    // Collegamento già chiuso (es. mentre si faceva il side deck): non arriverà più niente.
    if (this.link.closed) return Promise.reject(new Error("Your opponent left"));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for "${t}"`)), timeoutMs);
      const onClose = (e) => {
        clearTimeout(timer);
        reject(new Error(e.detail || "Connection closed"));
      };
      this.link.addEventListener("close", onClose, { once: true });
      if (!this.waiters.has(t)) this.waiters.set(t, []);
      this.waiters.get(t).push((m) => {
        clearTimeout(timer);
        this.link.removeEventListener("close", onClose);
        resolve(m);
      });
    });
  }

  /** g: la partita del messaggio, se non è quella in corso (firme di una classificata appena finita). */
  send(msg, g = this.game) {
    this.link.send({ ...msg, g });
  }

  /** Collegamento caduto, in attesa e ripreso (resume-link.js): fn("down" | "wait" | "up", dettagli). */
  onLink(fn) {
    const types = ["down", "wait", "up"].map((t) => [t, (e) => fn(t, e.detail)]);
    for (const [t, l] of types) this.link.addEventListener(t, l);
    return () => types.forEach(([t, l]) => this.link.removeEventListener(t, l));
  }

  /** Restituisce la funzione per smettere di ascoltare. */
  onClose(fn) {
    const l = (e) => fn(e.detail);
    this.link.addEventListener("close", l);
    return () => this.link.removeEventListener("close", l);
  }

  close() {
    this.link.close();
  }
}

/** Mazzo di un torneo Limited (la provenienza dal pool la controlla ognuno sul suo): solo le misure. */
function limitedErrors(deck) {
  const ok = (v) => Array.isArray(v) && v.length <= 400 && v.every((c) => Number.isInteger(c) && c > 0);
  if (!deck || !ok(deck.main) || !ok(deck.extra)) return ["Invalid Deck"];
  return [deck.main.length < 30 ? `Main Deck: ${deck.main.length} cards, at least 30` : null, deck.extra.length > 15 ? `Extra Deck: ${deck.extra.length} cards, at most 15` : null].filter(Boolean);
}

async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return new Uint8Array(buf);
}

const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");

function randomHex(n = 32) {
  return hex(crypto.getRandomValues(new Uint8Array(n)));
}

function seedFrom(bytes) {
  const view = new DataView(bytes.buffer);
  const seed = [0, 8, 16, 24].map((o) => view.getBigUint64(o, true));
  if (seed.every((s) => s === 0n)) seed[0] = 1n;
  return seed.map(String);
}

/**
 * @param mux      LinkMux già connesso
 * @param opts     { host, name, deck, sleeve, pendulum, options: {mode, flags, lp, hand, draw, banlist} (solo host), chooseFirst() -> Promise<bool>,
 *                   helloTimeout (ms di attesa del "hello" dell'avversario, es. mentre fa il side deck),
 *                   iFirst (rivincita: true/false = chi ha perso inizia, già noto a entrambi; null = lancio della moneta) }
 * @returns { duel, me, names, options }
 */
/**
 * Carte personalizzate del mazzo da mandare nel "hello" (anche quelle del Side Deck: possono entrare tra un duello e
 * l'altro), con l'artwork ridotto quanto basta per stare in un messaggio.
 */
async function myCustomCards(deck, budget) {
  const list = await customCardsForSending([...(deck.main ?? []), ...(deck.extra ?? []), ...(deck.side ?? [])], Math.min(250_000, budget));
  return list.length ? list : undefined;
}

/** Un messaggio sta nel collegamento? Conta il limite di chi lo riceve (caratteri) e quello del DataChannel (byte). */
function fits(mux, msg) {
  const text = encode(msg);
  return text.length <= MAX_SIZE - 1024 && new TextEncoder().encode(text).length <= (mux.link.maxMessage ?? Infinity) - 1024;
}

/**
 * Fa stare il "hello" in un messaggio. Prima si riducono gli artwork delle carte personalizzate (fino a toglierli),
 * poi si tolgono le parti solo estetiche. Mazzo, regole, banlist e script non si toccano: se non bastano, un errore.
 */
export async function fitHello(mux, msg, deck) {
  const limit = Math.min(MAX_SIZE, mux.link.maxMessage ?? Infinity) - 2048;
  msg.custom = await myCustomCards(deck, Math.max(0, limit - new TextEncoder().encode(encode(msg)).length));
  if (fits(mux, msg)) return msg;
  for (const drop of [
    () => (msg.avatar = null),
    () => msg.moai && (msg.moai = { ...msg.moai, drawing: "" }),
    () => (msg.pendulum = null),
    () => (msg.sleeve = null),
    () => (msg.rarity = null),
  ]) {
    drop();
    if (fits(mux, msg)) {
      console.warn("Some cosmetics were not sent to the opponent: the initial data was too large");
      return msg;
    }
  }
  throw new Error("Your custom cards and custom banlist are too large to send to your opponent: use fewer custom cards or shorter scripts");
}

/** Foto del profilo dalla rete: solo un data URL d'immagine piccolo (come le schede, net/public-profile.js). */
function validAvatar(v) {
  return typeof v === "string" && v.length <= MAX_AVATAR && /^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(v) ? v : null;
}

export async function negotiate(mux, opts) {
  const myRand = randomHex();
  const helloMsg = {
    t: "hello",
    v: PROTOCOL,
    name: opts.name,
    data: db.manifest?.version ?? "?",
    deck: { main: opts.deck.main, extra: opts.deck.extra },
    commit: hex(await sha256(myRand)),
    sleeve: opts.sleeve ?? null,
    // Gemme delle zone Pendulum (campo facoltativo: i client che non lo conoscono lo ignorano).
    pendulum: opts.pendulum ?? null,
    // Aspetto del Moai (campo facoltativo, come le gemme).
    moai: opts.moai ?? null,
    // Rarità sbloccate con le sfide (campo facoltativo): { codice: rarità }, l'avversario le vede sulle mie carte.
    // Solo Main ed Extra Deck: il Side non si rivela.
    rarity: validRarities(opts.rarity, { main: opts.deck.main, extra: opts.deck.extra }),
    // Foto del profilo (campo facoltativo): l'avversario la vede accanto al nome anche senza la scheda sui relay.
    avatar: validAvatar(opts.avatar),
    options: opts.host ? opts.options : undefined,
    // Partite classificate (ELO): identità del giocatore e se vuole che il duello conti.
    pk: identity().pk,
    ranked: !!opts.ranked,
    // Questo client conferma le rese ("surrender-ok", vedi DuelSession.surrender); i client di prima non lo mandano.
    ack: true,
    // Questo client sa riprendere il collegamento caduto in una classificata (resume-link.js).
    resume: true,
    // Campi in più di chi chiama (es. la decklist registrata in un torneo TCG/OCG).
    ...(opts.extraHello ?? {}),
  };
  // Carte personalizzate del mio mazzo (dati, script e artwork piccolo): l'avversario le vede e le gioca uguali.
  // Prima tornano le mie versioni: una partita o un replay di prima possono averne lasciata un'altra.
  await restoreOwnCards();
  await fitHello(mux, helloMsg, opts.deck);
  const myCustom = helloMsg.custom;
  mux.send(helloMsg);
  const hello = await mux.next("hello", opts.helloTimeout);
  if (hello.v !== PROTOCOL) throw new Error("Protocol version mismatch: both players must update the client");
  // Ospite: le regole dell'host si controllano (valori ammessi, flag del motore della modalità indicata).
  const options = opts.host ? opts.options : cleanOptions(hello.options);
  // Carte personalizzate dell'avversario: prima del controllo del suo mazzo (e del motore, che le riceve all'avvio).
  if (hello.custom?.length) await useRemoteCards(hello.custom, myCustom ?? []);
  // Banlist personalizzata dell'host: l'ospite la usa per questa partita (controlli dei mazzi, side deck).
  if (!opts.host && options.customBanlist) useRemoteBanlist(options.customBanlist);

  const sameData = hello.data === (db.manifest?.version ?? "?");
  const banlist = options.banlist ? banlistByName(options.banlist) : null;
  // Limited: le regole del mazzo sono quelle del draft (Main almeno 30, Extra al massimo 15, copie come draftate).
  const theirErrors = options.limited
    ? limitedErrors(hello.deck)
    : validateDeck(hello.deck ? { ...hello.deck, side: [] } : { main: [], extra: [], side: [] }, banlist, { allowUnofficial: options.allowUnofficial, pointCap: options.pointCap, noLimits: options.noLimits });
  if (theirErrors.length) {
    mux.send({ t: "reject", reason: `Invalid Deck for banlist "${options.banlist || "none"}":\n${theirErrors.slice(0, 6).join("\n")}` });
    throw new Error(`Your opponent's Deck is invalid:\n${theirErrors.slice(0, 6).join("\n")}`);
  }
  // Controlli in più di chi chiama (torneo TCG/OCG: mazzo uguale a quello registrato, regole del torneo).
  const extraErrors = opts.checkHello ? await opts.checkHello(hello, options) : [];
  if (extraErrors.length) {
    mux.send({ t: "reject", reason: extraErrors.slice(0, 6).join("\n") });
    throw new Error(extraErrors.slice(0, 6).join("\n"));
  }
  mux.send({ t: "reveal", rand: myRand });
  const reveal = await Promise.race([
    mux.next("reveal"),
    mux.next("reject").then((r) => Promise.reject(new Error(String(r.reason).slice(0, 2000)))),
  ]);
  if (hex(await sha256(reveal.rand)) !== hello.commit) throw new Error("Your opponent's seed does not match their initial commitment");

  const hostRand = opts.host ? myRand : reveal.rand;
  const guestRand = opts.host ? reveal.rand : myRand;
  const digest = await sha256(`${hostRand}:${guestRand}`);
  const seed = seedFrom(digest);

  // Lancio della moneta deterministico: entrambi ottengono lo stesso risultato.
  const hostWinsToss = (digest[31] & 1) === 0;
  const iWinToss = hostWinsToss === opts.host;
  let hostFirst;
  if (opts.iFirst != null) {
    // Rivincita: inizia chi ha perso il duello precedente (entrambi lo sanno, il duello è in lockstep).
    hostFirst = opts.host ? opts.iFirst : !opts.iFirst;
  } else if (iWinToss) {
    const goFirst = await opts.chooseFirst(true);
    hostFirst = opts.host ? goFirst : !goFirst;
    mux.send({ t: "first", hostFirst });
  } else {
    opts.chooseFirst(false);
    hostFirst = (await mux.next("first")).hostFirst;
  }
  const iAmFirst = hostFirst === opts.host;
  const myDeck = { main: opts.deck.main, extra: opts.deck.extra };
  const decks = iAmFirst ? [myDeck, hello.deck] : [hello.deck, myDeck];
  // Il nome dell'avversario arriva dalla rete: sempre testo, corto.
  const theirName = String(hello.name ?? "Opponent").slice(0, 40) || "Opponent";
  const names = iAmFirst ? [opts.name, theirName] : [theirName, opts.name];
  const theirSleeve = validSleeve(hello.sleeve);
  const sleeves = iAmFirst ? [opts.sleeve ?? null, theirSleeve] : [theirSleeve, opts.sleeve ?? null];
  const theirGems = validPendulumIcons(hello.pendulum);
  // Classificata solo se lo vogliono entrambi (e con due identità diverse): start firmato da tutti e due,
  // con l'impronta del seed comune come id della partita. Se le firme non vanno, il duello si gioca lo stesso.
  let ranked = null;
  if (opts.ranked && hello.ranked === true && hello.pk && hello.pk !== identity().pk) {
    const g = mux.game;
    const game = new RankedGame({ match: hex(digest), me: { pk: identity().pk, name: opts.name }, opp: { pk: hello.pk, name: theirName }, send: (m) => mux.send(m, g) });
    try {
      await game.begin(() => mux.next("rank-start", 20000));
      mux.addRanked(game);
      ranked = game;
      // La stanza per ritrovarsi viene dai numeri segreti dei due (non dall'id della partita, che è pubblico).
      if (hello.resume === true) {
        const room = hex(await sha256(`helios-resume-v1|${hostRand}|${guestRand}`));
        mux.link.enable(async () => (await import("./nostr-relay-link.js")).relayChannel(room, { patient: true }));
      }
    } catch (e) {
      console.warn("Ranked:", e.message);
    }
  }
  const pendulums = iAmFirst ? [opts.pendulum ?? null, theirGems] : [theirGems, opts.pendulum ?? null];
  const theirMoai = validMoai(hello.moai);
  const moais = iAmFirst ? [opts.moai ?? null, theirMoai] : [theirMoai, opts.moai ?? null];
  const theirRarity = validRarities(hello.rarity, { main: hello.deck.main, extra: hello.deck.extra });
  const rarities = iAmFirst ? [opts.rarity ?? null, theirRarity] : [theirRarity, opts.rarity ?? null];
  return {
    me: iAmFirst ? 0 : 1,
    names,
    // foto dell'avversario arrivata nel "hello" ("" se non c'è o non è un'immagine piccola)
    opponentAvatar: validAvatar(hello.avatar) ?? "",
    sleeves,
    pendulums,
    moais,
    rarities,
    sameData,
    iWinToss,
    options,
    ranked,
    surrenderAck: hello.ack === true,
    // Chiave pubblica e nome dell'avversario (per aggiungerlo agli amici).
    opponent: /^[0-9a-f]{64}$/.test(hello.pk ?? "") && hello.pk !== identity().pk ? { pk: hello.pk, name: theirName } : null,
    // Online i mazzi si mescolano sempre (con il seed comune): nessuna opzione per pescare in ordine.
    duel: { flags: String(options.flags), seed, lp: options.lp, hand: options.hand, draw: options.draw, decks, shuffle: [true, true] },
  };
}
