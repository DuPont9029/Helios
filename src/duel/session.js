// Gestione di una partita. Entrambi i peer eseguono lo stesso core con lo
// stesso seed e gli stessi mazzi (lockstep): sulla rete viaggiano solo le
// risposte del giocatore di turno, più un checksum per scoprire divergenze.
import { DATA_URL, db, getCard } from "../data/db.js";
import { SimpleAI, PassAI } from "../core/ai.js";
import { DuelView } from "../ui/duel/view.js";
import { confirmModal, toast } from "../ui/modal.js";
import { MSG, DUEL, IDLE, BATTLE, LOC, HINT } from "../core/constants.js";
import { DuelClock, RemoteBudget, TIMER_PRESETS } from "./clock.js";
import { applySleeves } from "../data/sleeve.js";
import { recordGame, seriesLabel } from "./series.js";
import { h } from "../ui/dom.js";
import { STANDALONE, loadArchive } from "../data/bundle.js";
import { EngineClient } from "./engine-client.js";
import { BAD_RESPONSE, rateLimit, validResponse } from "../net/guard.js";
import { settings } from "../data/settings.js";
import { Broadcast } from "../net/spectate.js";
import { statusChanged } from "../net/social.js";
import { startReportGame, endReportGame, closeReport, onReportChange } from "./coaching.js";
import { coachResultButton } from "../ui/coaching.js";
import { StatsRecorder } from "./duel-stats.js";
import { COACHING } from "../data/features.js";
import { saveReplay } from "../data/replays.js";
import { customCardsForSending } from "../data/custom-cards.js";
import { UsageRecorder, recordDuel } from "../data/challenges.js";
import { progressPanel } from "../ui/rarity.js";

const WIN_MATCH = 0x20; // motivo di vittoria "Match Victory"

// Risposte arrivate prima di questa soglia sono automatiche (es. catena saltata): non contano come azione.
const AUTO_RESPONSE_MS = 60;
// Margine per la latenza prima di dichiarare scaduto il tempo dell'avversario remoto.
const REMOTE_GRACE_MS = 8000;
// Attesa massima della conferma della propria resa (poi vale comunque).
const SURRENDER_ACK_MS = 15000;

const AUTOPLAY = (() => {
  try {
    return localStorage.getItem("ygoweb.autoplay") === "1";
  } catch {
    return false;
  }
})();

/** Coda dei messaggi in arrivo dall'avversario. */
class Inbox {
  constructor() {
    this.items = [];
    this.waiters = [];
  }
  push(msg) {
    const w = this.waiters.shift();
    if (w) w(msg);
    else this.items.push(msg);
  }
  next() {
    if (this.items.length) return Promise.resolve(this.items.shift());
    return new Promise((r) => this.waiters.push(r));
  }
}

// Summon, Set e attivazioni annullabili finché non avvengono: l'azione resta "in sospeso" (non va
// all'avversario, che quindi non vede i bersagli e i costi scelti) mentre il core chiede costi, bersagli,
// zona e posizione; "Back" ricostruisce lo stato di prima.
const UNDOABLE_ACTIONS = new Set([IDLE.SUMMON, IDLE.SPSUMMON, IDLE.MSET, IDLE.SSET, IDLE.ACTIVATE]);
const UNDOABLE_PROMPTS = new Set([
  MSG.SELECT_PLACE, MSG.SELECT_POSITION, MSG.SELECT_CARD, MSG.SELECT_TRIBUTE, MSG.SELECT_SUM, MSG.SELECT_UNSELECT_CARD,
  MSG.SELECT_OPTION, MSG.SELECT_YESNO, MSG.SELECT_COUNTER, MSG.ANNOUNCE_CARD, MSG.ANNOUNCE_RACE, MSG.ANNOUNCE_ATTRIB, MSG.ANNOUNCE_NUMBER,
]);
// Richieste in cui compare "Back".
const BACK_PROMPTS = UNDOABLE_PROMPTS;
// La summon/il set è avvenuto: non si torna più indietro. (Le attivazioni no: il core manda MSG_CHAINING
// prima di chiedere bersagli e costi, quindi restano annullabili finché durano quelle scelte.)
const DONE_MSGS = new Set([MSG.SUMMONING, MSG.SPSUMMONING, MSG.SET, MSG.FLIPSUMMONING]);

/** Azione annullabile iniziata dalla risposta: "summon" (summon/set), "activate" (attivazione) o null. */
function pendingKind(prompt, response) {
  if (prompt.type === MSG.SELECT_IDLECMD && UNDOABLE_ACTIONS.has(response.action)) return response.action === IDLE.ACTIVATE ? "activate" : "summon";
  if (prompt.type === MSG.SELECT_BATTLECMD && response.action === BATTLE.ACTIVATE) return "activate";
  if (prompt.type === MSG.SELECT_CHAIN && response.index != null) return "activate";
  return null;
}

export class DuelSession {
  /**
   * @param cfg {
   *   controllers: ["local"|"ai"|"remote"|"pass", ...] per giocatore del core (0 = chi inizia);
   *     "pass" = avversario passivo del duello di prova senza mazzo (chiude subito il turno),
   *   me: indice del core visto in basso, names: [n0, n1], reveal,
   *   duel: { flags, seed, lp, hand, draw, decks },
   *   timer: chiave di TIMER_PRESETS ("omega" | "off"),
   *   sleeves: [immagine del giocatore 0, del giocatore 1] (data URL o null),
   *   pendulums: [gemme Pendulum del giocatore 0, del giocatore 1] ({ red, blue, side } o null = gemme predefinite),
   *   moais: [aspetto del Moai del giocatore 0, del giocatore 1] (src/data/moai.js; null = predefinito),
   *   rarities: [rarità delle carte del giocatore 0, del giocatore 1] (data/challenges.js; null = nessuna),
   *   challenge: { deck, points }: il duello conta per le sfide di quel mazzo (punti se vinto), null = non conta,
   *   mux: LinkMux (solo P2P),
   *   surrenderAck: true = il client dell'avversario conferma le rese (vedi surrender),
   *   practice: true = giocata di prova (dal report del coaching): niente spettatori né report,
   *   prefix: risposte da rigiocare subito senza animazioni (la prova parte da quel momento del duello),
   *   sideTab: scheda in più accanto a Log e Chat (vedi DuelView),
   *   arbiter: true = duello eseguito dall'arbitro (cfg.engine: RemoteEngine; niente lockstep, "Back", spettatori;
   *     tempo e fine del duello li decide l'arbitro),
   *   onRematch(session): solo P2P, chiamata (in modo sincrono) quando entrambi hanno chiesto la rivincita,
   *   onExit()
   * }
   */
  constructor(cfg) {
    this.cfg = cfg;
    // Tornei a premi (prize/arbiter-duel.js): il motore è nel browser dell'arbitro, qui arrivano i passi già filtrati.
    this.engine = cfg.engine ?? new EngineClient();
    this.inbox = new Inbox();
    this.seq = 0;
    this.history = []; // tutte le risposte date al core, in ordine (per ricostruire lo stato)
    this.pending = null; // summon/set in sospeso: { player, seq, histLen, logMark, outbox }
    this.over = false;
    this.waiting = null; // "local" | "remote": il motore aspetta una scelta e non c'è altro da elaborare
    this.deferred = []; // uscite e rese dell'avversario arrivate mentre qui si elabora ancora (vedi whenCaughtUp)
    this.surrendering = false; // resa mandata, in attesa della conferma
    this.voided = false; // duello interrotto da un errore del motore: nessun risultato
    this.ai = new SimpleAI({ getCard, allCards: db.list });
    this.passer = cfg.controllers.includes("pass") || cfg.controllers.includes("trainer") ? new PassAI({ getCard, allCards: db.list }) : null;
    // Combo Trainer: segue la combo del giocatore e pilota l'avversario (interruzioni).
    this.trainer = cfg.trainer ?? null;
    if (this.trainer) this.trainer.me = cfg.me;
    // Rivincita (solo P2P): chi l'ha chiesta tra noi e l'avversario.
    this.rematch = { me: false, opp: false, oppLeft: false, started: false, ui: null };
    // Giocatori a cui una carta ha tolto la resa (Duel.Hint(HINT.NO_SURRENDER, p, 0)).
    this.noSurrender = [false, false];
    const p2p = cfg.controllers.includes("remote");
    this.view = new DuelView({
      me: cfg.me,
      names: cfg.names,
      reveal: cfg.reveal,
      trainerEl: cfg.trainer?.el ?? null,
      // Gemme delle zone Pendulum di ogni giocatore (come gli sleeve: l'avversario vede le sue).
      pendulums: cfg.pendulums ?? null,
      // Master Rule 3: zone Pendulum separate; altrimenti sono la prima e l'ultima zona Magie/Trappole.
      separatePz: (BigInt(cfg.duel.flags ?? 0) & DUEL.SEPARATE_PZONE) !== 0n,
      onChat: p2p ? (text) => this.send({ t: "chat", text }) : null,
      moais: cfg.moais ?? null,
      rarities: cfg.rarities ?? null,
      onMoai: p2p ? () => this.send({ t: "moai" }) : null,
      onSurrender: () => this.surrender(),
      onLeave: () => this.leave(),
      sideTab: cfg.sideTab ?? null,
      // Video del Trainer in auto-play: modalità di chi guarda (pannello a sinistra a scelta, niente comandi).
      watch: cfg.watch ?? null,
    });
    // La giocata di prova non è un duello per gli amici (la presenza resta "online").
    if (cfg.practice) this.view.el.classList.add("practice");
    // Test Duel: si gioca anche la mano dell'avversario (sul telefono è grande quanto la mia, vedi mobile.css).
    if (cfg.controllers.every((c) => c === "local")) this.view.el.classList.add("both-local");
    this.view.startLP = cfg.duel.lp;
    if (cfg.match?.bestOf > 1) this.view.setMatchInfo(cfg.match);
    this.clearSleeves = applySleeves(cfg.sleeves);
    const preset = TIMER_PRESETS[cfg.timer ?? "off"];
    this.clock = preset ? new DuelClock(preset) : null;
    this.budget = this.clock && p2p ? new RemoteBudget(this.clock) : null;
    if (this.clock) this.tick = setInterval(() => this.renderClock(), 200);
    if (p2p && cfg.arbiter) this.bindArbiter(cfg.mux);
    else if (p2p) this.bindLink(cfg.mux);
    // Amici spettatori: duelli contro la CPU e online (non il duello di prova né il Combo Trainer), se il
    // giocatore lo permette (Settings → Profile → Friends).
    const watchable = !this.trainer && !cfg.practice && !cfg.reveal && !cfg.arbiter && cfg.controllers.some((c) => c === "ai" || c === "remote") && settings.allowSpectators !== false;
    if (watchable) this.startBroadcast(p2p ? "Constructed" : "Vs CPU");
    this.usage = cfg.challenge ? new UsageRecorder(cfg.me) : null;
    // Statistiche per il report (e passi della giocata di prova).
    if ((this.broadcast && COACHING) || cfg.practice) this.stats = new StatsRecorder(cfg.me, { base: cfg.prefix?.length ?? 0, onChange: cfg.onStats });
  }

  // ---------------------------------------------------------------- sfide

  /** Duello finito: conta per le sfide del mazzo. Restituisce il riquadro con le carte avanzate, o null. */
  scoreChallenge(winner) {
    // Senza un vincitore (pareggio, collegamento perso, errore) il duello non conta.
    if (!this.usage || this.voided || (winner !== 0 && winner !== 1)) return null;
    const { deck, points } = this.cfg.challenge;
    try {
      const progress = recordDuel(deck, this.usage.codes(), { won: winner === this.cfg.me, points });
      return progress && progressPanel(progress);
    } catch (e) {
      console.warn("Challenges:", e); // la schermata del risultato compare comunque
      return null;
    }
  }

  // ---------------------------------------------------------------- spettatori

  /** Il duello va sui relay per gli amici che lo guardano (net/spectate.js); le loro note vanno nel report. */
  startBroadcast(mode) {
    const { cfg } = this;
    const series = cfg.match ?? null;
    // Un report per partita: al meglio di N tutti i duelli finiscono nello stesso.
    const report = series ? (series.reportId ??= crypto.randomUUID().slice(0, 18)) : crypto.randomUUID().slice(0, 18);
    this.broadcast = new Broadcast({ duel: cfg.duel, names: cfg.names, me: cfg.me, mode, match: series?.bestOf > 1 ? series : null, report });
    this.reportId = report;
    startReportGame({ report, stream: this.broadcast.id, game: series?.game ?? 1, names: [cfg.names[cfg.me], cfg.names[1 - cfg.me]], mode });
    // Chi guarda adesso (le note restano nascoste fino alla fine della partita).
    const watching = new Map();
    this.offReport = onReportChange((r, change, w) => {
      if (r?.id !== report || !w?.pk) return;
      if (change === "watcher") {
        this.broadcast.activate();
        if (!watching.has(w.pk) && !this.over) toast(`${w.name} is watching your Duel`, { ms: 3500 });
        watching.set(w.pk, w.name);
      } else if (change === "watcher-left") watching.delete(w.pk);
      else return;
      this.view.setWatchers([...watching.values()]);
    });
  }

  /** Risposte definitive agli spettatori: una summon annullabile ("Back") parte solo quando avviene. */
  cast() {
    this.broadcast?.update(this.history, this.pending ? this.pending.histLen : this.history.length);
  }

  /** Fine del duello per gli spettatori e per il report (testi dal punto di vista di chi gioca). */
  endBroadcast({ winner, reason, why, over }) {
    if (!this.broadcast || this.broadcastEnded) return;
    this.broadcastEnded = true;
    const me = this.cfg.names[this.cfg.me];
    const opp = this.cfg.names[1 - this.cfg.me];
    // Per gli spettatori "You" e "Your opponent" diventano i nomi.
    const neutral = why ? why.replace(/\bYour opponent\b/g, opp).replace(/\bYou\b/g, me) : "";
    this.broadcast.end({ winner, reason, sub: neutral || undefined });
    const outcome = winner === this.cfg.me ? "Victory" : winner === 0 || winner === 1 ? "Defeat" : "Draw";
    // Il duello resta nel report: si rigioca sul campo dai momenti segnalati, con le statistiche.
    const replay = { duel: this.cfg.duel, me: this.cfg.me, names: this.cfg.names, history: this.history.slice(), stats: this.stats?.result(this.cfg.duel.lp) ?? null };
    endReportGame(this.broadcast.id, why ? `${outcome} · ${why}` : outcome, over, replay);
    if (over && COACHING) this.view.overlay.append(coachResultButton(this.reportId));
  }

  // ---------------------------------------------------------------- replay

  /**
   * Il duello finito (o lasciato) resta tra i replay (pagina Replays): configurazione del core e risposte date.
   * Non il Combo Trainer né la giocata di prova; niente se non è stata data nessuna risposta.
   */
  keepReplay(winner, why) {
    const { cfg } = this;
    if (this.replayKept || this.trainer || cfg.practice || cfg.noReplay || !this.history.length) return;
    this.replayKept = true;
    const c = cfg.controllers;
    const mode = c.includes("remote") ? (cfg.ranked ? "Ranked" : "Online") : c.includes("ai") ? "Vs CPU" : "Test Duel";
    const outcome = winner === cfg.me ? "Victory" : winner === 0 || winner === 1 ? "Defeat" : "Draw";
    // Carte personalizzate dei mazzi: il replay se le porta dietro (artwork ridotto per non pesare troppo).
    const codes = cfg.duel.decks.flatMap((d) => [...d.main, ...(d.extra ?? [])]);
    const history = this.history.slice();
    customCardsForSending(codes, 120_000).catch(() => []).then((custom) => {
      try {
        saveReplay({ custom, mode, names: cfg.names, me: cfg.me, duel: cfg.duel, history, winner: winner === 0 || winner === 1 ? winner : null, result: why ? `${outcome} · ${why}` : outcome, game: cfg.match?.bestOf > 1 ? cfg.match.game : undefined });
      } catch (e) {
        console.warn("replay not saved", e);
      }
    });
  }

  // ---------------------------------------------------------------- timer

  /** Giocatori il cui tempo viene misurato (la CPU non ha timer). */
  timed(p) {
    return this.clock && (this.cfg.controllers[p] === "local" || this.cfg.controllers[p] === "remote");
  }

  renderClock() {
    if (!this.clock || this.over) return;
    const now = performance.now();
    for (const p of [0, 1]) if (!(this.linkDown && p !== this.cfg.me)) this.view.setClock(p, this.timed(p) ? this.clock.view(p, now) : null);
  }

  /** Fa partire il tempo di `p` e programma la sconfitta allo scadere. */
  startClock(p, grace = 0) {
    if (!this.timed(p)) return;
    const now = performance.now();
    this.clock.start(p, now);
    clearTimeout(this.timeout);
    // Con l'arbitro il tempo scaduto lo dichiara lui: qui l'orologio si mostra soltanto.
    if (this.cfg.arbiter) return this.renderClock();
    const arm = () => {
      const ms = this.clock.msToTimeout(performance.now());
      this.timeout = setTimeout(() => {
        if (this.over || this.clock.running?.player !== p) return;
        if (this.clock.msToTimeout(performance.now()) > 0) return arm();
        // Collegamento caduto: il tempo dell'avversario non si può dichiarare scaduto finché non torna.
        if (grace && this.linkDown) return void (this.timeout = setTimeout(arm, 1000));
        // Il tempo remoto si dichiara scaduto solo dopo un margine per la latenza e dopo averlo chiesto a lui.
        if (grace) this.timeout = setTimeout(() => !this.over && this.clock.running?.player === p && this.claimTimeout(p), grace);
        else this.timeUp(p);
      }, ms + 20);
    };
    arm();
    this.renderClock();
  }

  stopClock(p, acted) {
    if (!this.timed(p)) return;
    clearTimeout(this.timeout);
    const now = performance.now();
    if (acted) this.clock.act(p, now);
    else this.clock.pause(now);
    this.renderClock();
  }

  timeUp(p) {
    if (this.over) return;
    this.clock.pause(performance.now());
    this.clock.left[p] = 0;
    this.renderClock();
    this.send({ t: "timeout", player: p });
    this.finish({ winner: 1 - p, sub: `${this.cfg.names[p]} ran out of time` });
  }

  /**
   * Qui il tempo dell'avversario risulta finito, ma lo misura lui (es. in un'evocazione con più scelte, che arrivano
   * tutte insieme alla fine): glielo si chiede. Se gliene resta manda "clock" e si continua; se è finito manda il suo
   * "timeout"; se non risponde ha perso.
   */
  claimTimeout(p) {
    this.send({ t: "timeout", player: p, claim: true });
    const expired = () => {
      if (this.over || this.clock.running?.player !== p) return;
      if (this.linkDown) return void (this.timeout = setTimeout(expired, 1000));
      this.timeUp(p);
    };
    this.timeout = setTimeout(expired, REMOTE_GRACE_MS);
  }

  /** Il proprio tempo adesso, come va all'avversario. */
  ownClock() {
    const p = this.cfg.me;
    return { left: this.clock.view(p, performance.now()).left, bonus: this.clock.bonus[p] };
  }

  /** Tempo comunicato dall'avversario p con una risposta (o da solo, "clock"): si adotta entro il possibile. */
  adoptClock(p, m) {
    if (!this.timed(p)) return;
    clearTimeout(this.timeout);
    const now = performance.now();
    const waited = this.clock.running?.player === p ? now - this.clock.running.since : 0;
    if (m.clock && Number.isFinite(m.clock.left)) {
      const c = this.budget.accept(m.clock, waited, m.t === "clock");
      if (c.left < m.clock.left) console.warn(`Opponent's clock adjusted: reported ${Math.round(m.clock.left)} ms, allowed ${Math.round(c.left)} ms`);
      this.clock.sync(p, c.left, c.bonus);
    } else this.clock.pause(now);
    this.renderClock();
  }

  /**
   * Uscita o resa dell'avversario: vale quando qui il motore ha elaborato tutte le risposte arrivate. Il suo client può
   * essere già alla fine del duello mentre questo sta ancora mostrando le animazioni: in quel caso conta il risultato
   * del duello, uguale per tutti e due.
   */
  whenCaughtUp(fn) {
    if (this.over) return;
    this.deferred.push(fn);
    if (this.waiting) this.runDeferred();
  }

  runDeferred() {
    while (this.deferred.length && !this.over) this.deferred.shift()();
  }

  /** Il motore aspetta una scelta ("local" o "remote"): si eseguono le uscite e le rese rimaste. true = duello finito. */
  caughtUp(who) {
    this.waiting = who;
    this.runDeferred();
    return this.over;
  }

  /** Risposta dell'avversario che il motore non può usare: il suo client non è affidabile, vale come un'uscita. */
  badResponse() {
    this.opponentLeft("Your opponent's client sent an invalid move");
    this.finish({ winner: this.cfg.me, text: "Duel stopped", sub: "Your opponent's client sent an invalid move", rematch: false });
  }

  /**
   * Il motore non può continuare (es. lo script di una carta non si scarica): il duello si chiude senza un risultato
   * firmato da questo client. L'avversario non resta ad aspettare: per lui è un'uscita.
   */
  engineFailed(reason) {
    this.voided = true;
    this.finish({ winner: null, text: "Duel stopped", sub: reason, rematch: false });
    this.send({ t: "bye" });
  }

  bindLink(mux) {
    this.mux = mux;
    const opp = () => this.cfg.names[1 - this.cfg.me];
    const push = (m) => {
      if (this.waiting === "remote") this.waiting = null;
      this.inbox.push(m);
    };
    mux.on("resp", push);
    if (this.clock) mux.on("clock", (m) => this.inbox.items.length < 500 && push(m));
    mux.on(BAD_RESPONSE, () => this.whenCaughtUp(() => this.badResponse()));
    // Chat dell'avversario: al massimo 8 messaggi ogni 10 secondi (gli altri si scartano).
    const chatOk = rateLimit(8, 10000);
    mux.on("chat", (m) => chatOk() && this.view.addChat(opp(), String(m.text).slice(0, 300)));
    // Colpo del Moai dell'avversario: al massimo 3 ogni 5 secondi.
    const moaiOk = rateLimit(3, 5000);
    mux.on("moai", () => moaiOk() && this.view.opponentMoai());
    // Resa dell'avversario: non vale se una carta gliel'ha tolta (stesso core, quindi lo sa anche il suo client).
    mux.on("surrender", () => this.whenCaughtUp(() => {
      if (this.noSurrender[1 - this.cfg.me]) return;
      // Mi stavo arrendendo anch'io: le due rese si sono incrociate, tutti e due i client lo vedono. Pareggio.
      if (this.surrendering) return this.finish({ winner: null, sub: "Both players surrendered" });
      this.send({ t: "surrender-ok" });
      this.finish({ winner: this.cfg.me, text: "Your opponent surrendered" });
    }));
    mux.on("surrender-ok", () => this.surrendering && this.surrendered());
    // "Tempo scaduto" dall'avversario: vale solo per il suo giocatore (equivale ad arrendersi). Il proprio
    // timeout lo decide solo il proprio orologio: un messaggio che dice il contrario si ignora.
    // Se l'avversario crede finito il mio tempo gli mando quello vero (claimTimeout).
    const clockOk = rateLimit(5, 5000);
    mux.on("timeout", (m) => {
      const p = 1 - this.cfg.me;
      if (m.player !== p) {
        if (!this.over && this.timed(this.cfg.me) && clockOk()) {
          const clock = this.ownClock();
          if (clock.left > 0) this.send({ t: "clock", clock });
        }
        return;
      }
      if (!this.timed(p)) return console.warn("Ignored a timeout message: this Duel has no timer");
      if (this.clock) {
        this.clock.pause(performance.now());
        this.clock.left[p] = 0;
        this.renderClock();
      }
      this.finish({ winner: 1 - p, sub: `${this.cfg.names[p]} ran out of time` });
    });
    // Partita classificata: firma del risultato dell'avversario (vedi net/elo.js). Chiudendo la scheda a duello
    // in corso si manda la firma della propria sconfitta: chi esce perde.
    if (this.cfg.ranked) {
      this.cfg.ranked.onStatus = (text, kind = "ok") => toast(text, { kind, ms: 4000 });
      mux.on("rank-result", (m) => this.cfg.ranked.receiveResult(m));
      mux.on("rank-turn", (m) => this.cfg.ranked.receiveTurn(m));
      this.onPageHide = () => {
        if (this.over) return;
        this.cfg.ranked.resign();
        this.send({ t: "bye" });
      };
      addEventListener("pagehide", this.onPageHide);
    }
    mux.on("bye", () => {
      this.opponentLeft("Your opponent left");
      this.whenCaughtUp(() => {
        // Avversario senza resa (tolta da una carta): uscendo perde tutta la partita. Lo stato è quello del
        // nostro core, non del messaggio.
        const matchKill = this.noSurrender[1 - this.cfg.me];
        this.finish({ winner: this.cfg.me, text: matchKill ? "Your opponent left: Match Victory" : "Your opponent left the Duel", rematch: false, matchKill });
      });
    });
    // Chiudere la scheda senza resa conta come uscire (perdita della partita), non come collegamento perso.
    this.onPageHideNoSurrender = () => !this.over && this.noSurrender[this.cfg.me] && this.send({ t: "bye" });
    addEventListener("pagehide", this.onPageHideNoSurrender);
    mux.on("rematch", () => {
      this.rematch.opp = true;
      this.updateRematch();
    });
    this.offLink = mux.onLink?.((state, d) => this.onLink(state, d));
    this.offClose = mux.onClose((reason) => {
      this.setLinkDown(false);
      this.opponentLeft("Connection closed: your opponent left");
      this.whenCaughtUp(() => {
        if (this.surrendering) return this.surrendered();
        // Classificata, l'avversario non è tornato in tempo (resume-link.js): conta a chi toccava giocare.
        if (mux.link?.expired) this.debt = { seq: this.seq, mine: this.waiting === "local", offline: mux.link.wasOffline };
        if (this.debt?.offline) return this.finish({ winner: null, text: "Duel interrupted", sub: "Your connection dropped and the Duel could not resume", rematch: false });
        if (this.debt && !this.debt.mine) return this.finish({ winner: this.cfg.me, text: "Your opponent did not come back", rematch: false });
        this.finish({ winner: null, text: "Connection lost", sub: reason, rematch: false });
      });
    });
  }

  // ---------------------------------------------------------------- collegamento caduto (classificate)

  onLink(state, d) {
    if (state === "down") this.setLinkDown(true);
    else if (state === "up") {
      this.setLinkDown(false);
      if (!this.over) toast("Connected again: the Duel continues", { kind: "ok" });
    } else this.renderLinkDown(d);
  }

  setLinkDown(down) {
    if (down === !!this.linkDown) return;
    if (down) {
      this.linkDown = { since: performance.now() };
      this.renderLinkDown({ left: null, online: true });
      return;
    }
    // Il tempo passato senza collegamento non è dell'avversario.
    const r = this.clock?.running;
    if (r && r.player !== this.cfg.me) r.since += performance.now() - Math.max(this.linkDown.since, r.since);
    this.linkDown = null;
    this.linkBox?.remove();
    this.linkBox = null;
  }

  renderLinkDown({ left, online }) {
    if (!this.linkDown || this.over) return void this.linkBox?.remove();
    const time = left == null ? "" : ` ${Math.floor(left / 60000)}:${String(Math.floor((left % 60000) / 1000)).padStart(2, "0")}`;
    const text = !online
      ? "You are offline: come back within 10 minutes, or you lose the Duel"
      : this.waiting === "local"
        ? `Connection lost: looking for ${this.cfg.names[1 - this.cfg.me]}. Make your move, it is sent as soon as they are back${time}`
        : `Connection lost: waiting for ${this.cfg.names[1 - this.cfg.me]} to come back${time}. If you leave, you lose the Duel`;
    if (!this.linkBox) this.view.el.append((this.linkBox = h("div.link-down", { role: "status" })));
    this.linkBox.textContent = text;
  }

  /**
   * Duello eseguito dall'arbitro: chat e Moai passano da lui; la fine (tempo scaduto, resa o uscita
   * dell'avversario, scollegato troppo a lungo) la dichiara lui, firmata (vedi prize/arbiter-duel.js).
   */
  bindArbiter(mux) {
    this.mux = mux;
    const opp = () => this.cfg.names[1 - this.cfg.me];
    const chatOk = rateLimit(8, 10000);
    mux.on("chat", (m) => chatOk() && this.view.addChat(opp(), String(m.text).slice(0, 300)));
    const moaiOk = rateLimit(3, 5000);
    mux.on("moai", () => moaiOk() && this.view.opponentMoai());
    mux.on("opp-away", (m) => this.view.setStatus(m.back ? "" : `${opp()} disconnected: they have ${Math.round((m.ms ?? 0) / 1000)} s to come back`));
    this.offClose = mux.onClose((reason) => {
      if (!this.over) this.finish({ winner: null, text: "Connection to the arbiter lost", sub: reason, rematch: false });
    });
  }

  send(obj) {
    // Con l'arbitro, a duello finito non si manda più nulla (il collegamento serve ancora al duello dopo).
    if (this.cfg.arbiter && this.over) return;
    this.mux?.send(obj);
  }

  async start(container) {
    container.append(this.view.el);
    // Gli amici vedono subito che si può guardare il duello (anche nella rivincita, sulla stessa schermata).
    if (this.broadcast) statusChanged();
    // Il collegamento può essersi chiuso durante l'accordo (es. rivincita abbandonata).
    if (this.mux?.closed) return this.finish({ winner: null, text: "Connection lost", rematch: false });
    const { loading } = this.view;
    this.engine.onProgress = (step, value) => loading.set(step, value);
    try {
      // Un solo file: il worker riceve una copia dell'archivio dei dati (carte e script Lua).
      await this.engine.call("init", { dataUrl: DATA_URL, archive: STANDALONE ? (await loadArchive()).bytes : null });
      // Con l'arbitro il motore non è qui e non manda l'avanzamento.
      loading.set("engine", 1);
      loading.set("cards", 1);
      let res = await this.engine.call("start", this.cfg.duel);
      this.view.lp = [this.cfg.duel.lp, this.cfg.duel.lp];
      if (this.cfg.prefix?.length) res = await this.fastForward(this.cfg.prefix);
      await loading.finish();
      await this.loop(res);
    } catch (err) {
      if (this.over) return;
      console.error(err);
      const reason = String(err.message).split("\n")[0].replace(/^(\w*Error: )+/, "");
      if (loading.closed || this.mux) toast("Engine error: " + reason, { kind: "error", ms: 8000 });
      // Online il duello non può restare fermo: l'avversario aspetterebbe una mossa che non arriva.
      if (this.mux && !this.cfg.arbiter) {
        this.runDeferred(); // se era già uscito, vale quello
        if (!this.over) this.engineFailed(reason);
        return;
      }
      loading.fail(reason);
      this.view.setStatus("Error: " + reason);
    }
  }

  /** Giocata di prova: si arriva senza animazioni al momento scelto del duello (prefix = risposte date fin lì). */
  async fastForward(prefix) {
    const res = await this.engine.call("replay", { duel: this.cfg.duel, responses: prefix });
    this.history = prefix.slice();
    this.seq = prefix.length;
    this.view.render(res.snapshot);
    this.view.syncChain(res.snapshot.chain ?? []);
    if (this.stats) {
      this.stats.turn = res.snapshot.turn;
      this.stats.lp = res.snapshot.players.map((p) => p.lp);
    }
    return { ...res, messages: [] };
  }

  async loop(res) {
    for (;;) {
      if (this.over) return;
      for (const l of res.logs ?? []) console.warn("[script]", l.text);
      // Arbitro: il tempo di tutti e due come lo misura lui.
      if (this.cfg.arbiter && res.clock && this.clock) for (const q of [0, 1]) this.clock.sync(q, res.clock.left[q], res.clock.bonus?.[q]);
      await this.view.playMessages(res.messages);
      this.stats?.messages(res.messages, this.history.length, res.snapshot);
      this.usage?.messages(res.messages, this.history.length);
      this.trainer?.onMessages(res.messages);
      if (this.over) return;
      // Combo Trainer: "Back" premuto mentre il duello non aspettava il giocatore (animazioni, avversario).
      if (this.trainer?.rewindTo) {
        const mark = this.trainer.rewindTo;
        this.trainer.rewindTo = null;
        res = await this.rewind(mark);
        continue;
      }
      this.view.render(res.snapshot);
      if (this.clock && res.messages.some((m) => m.type === MSG.NEW_TURN)) {
        this.clock.newTurn();
        this.budget?.newTurn();
      }
      // Vittoria del Match per effetto di una carta ("Victory Dragon"): vale per tutta la partita al meglio di N.
      if (res.messages.some((m) => m.type === MSG.MATCH_KILL)) this.matchKill = true;
      // Duel.Hint(HINT.NO_SURRENDER, p, 0) da una carta: il giocatore p non può più arrendersi in questo duello.
      for (const m of res.messages) if (m.type === MSG.HINT && m.hint_type === HINT.NO_SURRENDER) this.blockSurrender(m.player);
      // Summon in sospeso: diventa definitiva appena avviene o il core chiede altro (anche all'avversario).
      const next = res.prompt;
      const done = this.pending?.kind === "summon" && res.messages.some((m) => DONE_MSGS.has(m.type));
      if (this.pending && (res.ended || !next || done || next.player !== this.pending.player || !UNDOABLE_PROMPTS.has(next.type))) this.commitPending();
      if (res.ended) {
        const win = res.messages.find((m) => m.type === MSG.WIN);
        // reason 0x20 = "Match Victory" (Duel.Win(tp,0x20) negli script delle carte personalizzate)
        this.finish({ winner: win?.player ?? res.snapshot.winner, reason: win?.reason, matchKill: this.matchKill || win?.reason === WIN_MATCH });
        return;
      }
      // Arbitro: tocca all'avversario (la sua richiesta non arriva qui), si aspetta il passo successivo.
      if (this.cfg.arbiter && !res.prompt) {
        const opp = 1 - this.cfg.me;
        this.view.setStatus("Waiting for opponent...");
        this.startClock(opp);
        res = await this.engine.call("next");
        this.view.setStatus("");
        continue;
      }
      const prompt = res.prompt;
      // Di nuovo alla scelta dell'azione: una Pendulum Summon annullata non vale per le summon successive.
      if (prompt.type === MSG.SELECT_IDLECMD || prompt.type === MSG.SELECT_BATTLECMD) this.view.pendulumSummon = false;
      this.trainer?.onPrompt(prompt);
      let who = this.cfg.controllers[prompt.player];
      // Classificata: si firma che tocca a me, prima di scegliere (dentro un'azione annullabile vale la firma di prima).
      if (who === "local" && this.mux && !this.pending) this.cfg.ranked?.myTurn(this.seq).catch((e) => console.warn("Ranked:", e.message));
      // Flag di test: il giocatore locale viene pilotato dall'IA (localStorage "ygoweb.autoplay").
      if (who === "local" && AUTOPLAY) who = "ai";
      let response;
      let thought = null; // tempo per decidere (statistiche del report)
      if (who === "local") {
        if (this.cfg.reveal) this.view.setStatus(`${this.cfg.names[prompt.player]}'s move`);
        if (this.caughtUp("local")) return;
        const asked = performance.now();
        this.startClock(prompt.player);
        this.view.prompter.back = this.pending && BACK_PROMPTS.has(prompt.type) ? true : null;
        // Dentro una summon i materiali si scelgono sul campo (vedi Prompter.fieldKeys).
        this.view.prompter.summoning = !!this.pending;
        // Combo Trainer: il pulsante "Back" interrompe l'attesa della scelta e fa tornare indietro.
        const back = this.trainer ? new Promise((r) => (this.trainer.onBack = () => r({ trainerBack: true }))) : null;
        // Auto-play (esportazione video): il trainer sceglie da solo; undefined = tocca al giocatore.
        // Combo Trainer: prima si arriva alla fase di partenza della combo (es. Battle Phase), poi l'auto-play.
        let auto = this.trainer?.phaseRespond?.(prompt) ?? this.trainer?.autoRespond?.(prompt);
        if (auto === undefined) {
          for (;;) {
            // Auto-play acceso mentre si aspetta la scelta: si smette di aspettare e sceglie il trainer.
            const autoOn = this.trainer ? new Promise((r) => (this.trainer.onAutoplay = (on) => on && r({ trainerAuto: true }))) : null;
            response = await Promise.race([this.view.prompter.ask(prompt), back, autoOn].filter(Boolean));
            if (this.trainer) this.trainer.onAutoplay = null;
            // Duello chiuso mentre si sceglieva (es. "Leave"): niente nuove richieste.
            if (this.over) return;
            if (response?.trainerAuto) {
              this.view.prompter.abort();
              auto = this.trainer.autoRespond(prompt);
              if (auto !== undefined) break;
              continue;
            }
            if (!response || response.trainerBack || response.back) break;
            // Modalità strict: azione o scelta diversa dalla combo, si richiede (senza scelte automatiche).
            const err = this.trainer?.check?.(prompt, response);
            if (!err) break;
            toast(err, { kind: "error", ms: 3200 });
            this.view.caption(err, "wrong");
            this.view.prompter.forceManual = true;
          }
          this.view.prompter.forceManual = false;
        }
        if (auto !== undefined) {
          await this.trainer?.waitResume?.(); // auto-play in pausa
          if (this.over) return;
          await this.view.wait(prompt.type === MSG.SELECT_IDLECMD || prompt.type === MSG.SELECT_BATTLECMD ? 650 : 300);
          response = auto ?? this.ai.respond(prompt, { turn: res.snapshot.turn });
        }
        if (this.trainer) this.trainer.onBack = null;
        if (response?.trainerBack) {
          this.view.prompter.abort();
          this.view.prompter.back = null;
          this.view.prompter.summoning = false;
          this.stopClock(prompt.player, false);
          const mark = this.trainer.rewindTo;
          this.trainer.rewindTo = null;
          res = await this.rewind(mark);
          continue;
        }
        this.view.prompter.back = null;
        this.view.prompter.summoning = false;
        const took = performance.now() - asked;
        this.stopClock(prompt.player, took >= AUTO_RESPONSE_MS);
        if (took >= AUTO_RESPONSE_MS) thought = took;
        // Resa già mandata: niente altre mosse, si aspetta la conferma.
        if (this.over || this.surrendering) return;
        this.view.setStatus("");
        this.waiting = null;
        if (response?.back) {
          res = await this.undoPending();
          continue;
        }
        // Stato da ricostruire tornando indietro: anche quello del trainer (passo e scelta attesi).
        const mark = () => ({ histLen: this.history.length, seq: this.seq, logMark: this.view.logMark(), trainer: this.trainer?.save?.() });
        const kind = pendingKind(prompt, response);
        if (kind && !this.pending && !this.cfg.arbiter) this.pending = { kind, player: prompt.player, ...mark(), outbox: [] };
        this.trainer?.onResponse(prompt, response, mark());
        const clock = this.timed(prompt.player) ? { left: this.clock.left[prompt.player], bonus: this.clock.bonus[prompt.player] } : undefined;
        const out = { t: "resp", seq: this.seq, response, sum: res.checksum, clock };
        if (this.pending) {
          this.pending.outbox.push(out);
          // L'avversario non vede ancora la scelta, ma il tempo sì: altrimenti lo misurerebbe come una sola lunga attesa.
          if (this.mux && clock) this.send({ t: "clock", clock });
        }
        else if (this.mux && !this.cfg.arbiter) this.send(out);
      } else if (who === "pass") {
        response = this.passer.respond(prompt, { turn: res.snapshot.turn });
      } else if (who === "trainer") {
        if (prompt.type === MSG.SELECT_CHAIN) await this.view.wait(250);
        response = this.trainer.respond(prompt, (pr) => this.passer.respond(pr, { turn: res.snapshot.turn }));
      } else if (who === "ai") {
        if (prompt.type === MSG.SELECT_IDLECMD || prompt.type === MSG.SELECT_BATTLECMD) await this.view.wait(350);
        response = this.ai.respond(prompt, { turn: res.snapshot.turn });
        if (this.mux && this.cfg.controllers[prompt.player] === "local") this.send({ t: "resp", seq: this.seq, response, sum: res.checksum });
      } else {
        this.view.setStatus("Waiting for opponent...");
        let m;
        for (;;) {
          if (!this.inbox.items.length && this.caughtUp("remote")) return;
          this.startClock(prompt.player, REMOTE_GRACE_MS);
          m = await this.inbox.next();
          this.waiting = null;
          if (this.over) return;
          this.adoptClock(prompt.player, m);
          if (m.t !== "clock") break;
          // Solo il tempo (sta ancora scegliendo): si continua ad aspettare, finché gliene può restare.
          if (this.timed(prompt.player) && this.clock.left[prompt.player] <= 0) return this.timeUp(prompt.player);
        }
        this.view.setStatus("");
        if (m.seq !== this.seq || !validResponse(m.response, prompt)) {
          console.error("invalid response", { seq: m.seq, expected: this.seq, prompt: prompt.type, response: m.response });
          return this.badResponse();
        }
        if (m.sum !== res.checksum) {
          toast("Warning: Duel state differs from your opponent's (different data versions?)", { kind: "error", ms: 8000 });
          console.error("desync", { seq: this.seq, mine: res.checksum, theirs: m.sum });
        }
        response = m.response;
      }
      // Pendulum Summon (azione "Special Summon" della carta nella zona Pendulum): le summon che seguono
      // si chiamano così nel campo e nel registro.
      if (prompt.type === MSG.SELECT_IDLECMD && response?.action === IDLE.SPSUMMON && prompt.special_summons?.[response.index]?.location & LOC.SZONE) {
        this.view.pendulumSummon = true;
      }
      this.stats?.response(this.history.length, prompt, response, res.snapshot, thought);
      this.seq++;
      this.history.push(response);
      this.cast();
      res = await this.engine.call("respond", { response });
    }
  }

  /** La summon in sospeso è avvenuta: ora l'avversario riceve le risposte, nell'ordine. */
  commitPending() {
    const p = this.pending;
    this.pending = null;
    if (this.mux) for (const out of p.outbox) this.send(out);
    this.cast();
  }

  /** "Back" durante la scelta della zona: si ricostruisce lo stato di prima della summon. */
  async undoPending() {
    const p = this.pending;
    this.pending = null;
    return this.rewind(p);
  }

  /**
   * Torna allo stato di un punto precedente ({ histLen, seq, logMark }) ricostruendolo nel worker
   * con le risposte date fin lì (il duello è deterministico). Usato da "Back" e dal Combo Trainer.
   */
  async rewind(mark) {
    this.pending = null;
    this.view.prompter.abort();
    this.view.setStatus("Going back...");
    const res = await this.engine.call("replay", { duel: this.cfg.duel, responses: this.history.slice(0, mark.histLen) });
    this.history.length = mark.histLen;
    this.seq = mark.seq;
    this.stats?.rewind(mark.histLen);
    this.usage?.rewind(mark.histLen);
    this.view.logRewind(mark.logMark);
    if (mark.trainer) this.trainer?.restore?.(mark.trainer);
    this.view.pendulumSummon = false;
    // Segnalini e contesto della catena come nello stato ricostruito (l'attivazione annullata sparisce).
    this.view.render(res.snapshot);
    this.view.syncChain(res.snapshot.chain ?? []);
    this.view.setStatus("");
    // Niente animazioni: lo stato si ridisegna dalla fotografia e si torna alla scelta dell'azione.
    return { ...res, messages: [] };
  }

  /** rematch=false: duello chiuso da un abbandono o da una disconnessione (niente rivincita). */
  finish({ winner, reason, text, sub, rematch = true, matchKill = false }) {
    if (this.over) return;
    this.over = true;
    this.linkBox?.remove();
    const why = [text, sub].filter(Boolean).join(" · ");
    if (!this.voided) this.rankedEnd(winner, rematch);
    this.drawn = rematch && winner !== 0 && winner !== 1; // pareggio vero (non un collegamento perso)
    this.winner = winner; // indice del core del vincitore (2 o null = pareggio): serve alla rivincita
    clearTimeout(this.timeout);
    clearInterval(this.tick);
    this.clock?.pause(performance.now());
    this.view.prompter.abort();
    this.view.setStatus("Duel over");
    // Partita al meglio di N: il duello conta per il punteggio; uscite e disconnessioni chiudono la partita.
    const series = this.cfg.match?.bestOf > 1 ? this.cfg.match : null;
    let nextGame = false;
    // Uscita di chi non può arrendersi (matchKill): la partita si chiude con la sua sconfitta.
    if (series && (rematch || matchKill)) {
      const outcome = winner === this.cfg.me ? "me" : winner === 0 || winner === 1 ? "opp" : null;
      recordGame(series, outcome, matchKill);
      this.view.setMatchInfo(series);
      const score = `${series.wins[0]}–${series.wins[1]}`;
      if (series.over) {
        const won = series.wins[0] > series.wins[1];
        // Il motivo dell'ultimo duello (es. "You surrendered") resta accanto al punteggio.
        const why = [text, sub].filter(Boolean).join(" · ");
        text = won ? "MATCH WON" : "MATCH LOST";
        sub = why ? `${score} · ${why}` : score;
      } else {
        nextGame = true;
        sub = `${outcome === "me" ? "You win this Duel" : outcome === "opp" ? "Your opponent wins this Duel" : `Draw: it does not count, Game ${series.game} is replayed`} · ${score}`;
      }
    }
    this.view.showResult({ winner, reason, text, sub, panel: this.scoreChallenge(winner) });
    this.keepReplay(winner, why);
    // Report del coaching: si legge a partita finita (al meglio di N: dopo l'ultimo duello, o uscendo).
    this.endBroadcast({ winner, reason, why, over: !series || series.over || !rematch });
    this.inbox.push({ t: "end" });
    // Avversario già uscito: il pannello lo dice (senza rivincita).
    if (rematch && this.mux && this.cfg.onRematch && (!this.mux.closed || this.rematch.oppLeft)) this.showRematch({ nextGame, final: !!this.cfg.finalMatch?.(this) });
    else if (!this.mux && nextGame && this.cfg.onNextGame) this.showNextGame();
    else if (!this.mux && this.cfg.onLocalRematch) this.showLocalRematch();
  }

  /**
   * Partita classificata: a fine duello si firma il risultato (vincitore, o pareggio); se l'avversario se ne
   * va (rematch = false: uscita o collegamento perso) o non firma entro 30 secondi, vale l'abbandono.
   */
  rankedEnd(winner, rematch) {
    const r = this.cfg.ranked;
    if (!r) return;
    // Uscita o collegamento perso: se l'avversario ha già mandato la firma della sua sconfitta (è uscito lui),
    // la si controfirma; altrimenti vale l'abbandono.
    if (!rematch && !r.pendingOpp) return void r.abandoned(this.debt ?? null);
    const pk = !rematch ? r.me : winner === this.cfg.me ? r.me : winner === 1 - this.cfg.me ? r.opp : null;
    r.finished(pk);
    // Firma dell'avversario che non arriva (se n'è andato o non vuole firmare la sconfitta): vale l'abbandono,
    // che RankedGame pubblica solo per chi ha vinto.
    setTimeout(() => r.abandoned(), 30000);
    this.mux?.onClose(() => r.abandoned());
  }

  /** Partita locale non finita: il duello successivo parte da solo (o subito con il pulsante). */
  showNextGame() {
    let left = 4;
    const status = h("div.rematch-status");
    const go = () => {
      clearInterval(timer);
      if (!this.view.el.isConnected) return;
      this.cfg.onNextGame(this);
    };
    // Con un Side Deck si apre prima il side decking (nel deck editor), poi parte il duello.
    const side = !!this.cfg.sideDeck;
    const paint = () => (status.textContent = side ? `Opening the Side Deck for Game ${this.cfg.match.game} in ${left}...` : `Next Duel (Game ${this.cfg.match.game}) in ${left}...`);
    const timer = setInterval(() => (--left <= 0 ? go() : paint()), 1000);
    paint();
    const el = h(
      "div.rematch-panel.asked",
      status,
      h("div.rematch-actions", h("button.btn", { onclick: () => { clearInterval(timer); this.leave(); } }, "Leave"), h("button.btn.primary", { onclick: go }, side ? "Open Side Deck" : "Next Duel"))
    );
    this.view.overlay.append(el);
  }

  /**
   * Duello di prova / Combo Trainer: rivincita immediata con gli stessi mazzi (nessun avversario da aspettare).
   * keepPlaying: il duello non è finito (combo completa), il pannello si può chiudere e continuare.
   */
  showLocalRematch({ text = "Play again with the same Decks?", label = "Rematch", keepPlaying = false } = {}) {
    this.view.overlay.querySelector(".rematch-panel")?.remove();
    const el = h(
      "div.rematch-panel",
      h("div.rematch-status", text),
      h(
        "div.rematch-actions",
        keepPlaying ? h("button.btn.ghost", { onclick: () => el.remove() }, "Keep playing") : h("button.btn", { onclick: () => this.leave() }, "Leave"),
        h("button.btn.primary", { onclick: () => this.cfg.onLocalRematch(this) }, label)
      )
    );
    this.view.overlay.append(el);
  }

  // ---------------------------------------------------------------- rivincita

  /**
   * nextGame: partita al meglio di N non ancora finita, si passa da soli al duello successivo. final: partita di torneo
   * finita, il risultato è quello: niente rivincita.
   */
  showRematch({ nextGame = false, final = false } = {}) {
    const btn = h("button.btn.primary", { onclick: () => this.askRematch() }, "Rematch");
    const text = h("div.rematch-status");
    const el = h("div.rematch-panel", text, h("div.rematch-actions", h("button.btn", { onclick: () => this.leave() }, "Leave"), btn));
    this.rematch.ui = { el, btn, text };
    this.rematch.nextGame = nextGame;
    this.rematch.final = final;
    if (nextGame || final) btn.hidden = true;
    this.view.overlay.append(el);
    this.updateRematch();
    if (nextGame) this.askRematch();
  }

  askRematch() {
    const r = this.rematch;
    if (r.me || r.oppLeft || r.started || r.final) return;
    r.me = true;
    this.send({ t: "rematch" });
    this.updateRematch();
  }

  opponentLeft(text) {
    if (this.rematch.oppLeft) return;
    this.rematch.oppLeft = text;
    this.updateRematch();
  }

  /** Aggiorna il pannello e, quando entrambi sono d'accordo, avvia la nuova negoziazione. */
  updateRematch() {
    const r = this.rematch;
    if (this.over && r.me && r.opp && !r.oppLeft && !r.started) {
      r.started = true;
      // Sincrono: play.js passa subito il collegamento alla partita successiva (mux.newGame).
      this.cfg.onRematch(this);
    }
    const ui = r.ui;
    if (!ui) return;
    if (r.final) {
      ui.text.textContent = "The Match is over: leave to send its result to the tournament.";
    } else if (r.nextGame && !r.failed && !r.oppLeft) {
      const game = this.cfg.match.game;
      ui.text.textContent = this.cfg.sideDeck
        ? r.started ? `Opening the Side Deck for Game ${game}...` : `Side Deck for Game ${game}: waiting for your opponent...`
        : r.started ? `Starting Game ${game}...` : `Next Duel: Game ${game}. Waiting for your opponent...`;
    } else if (r.started && !r.failed) {
      ui.text.textContent = "Starting the rematch...";
      ui.btn.disabled = true;
    } else if (r.failed) {
      ui.text.textContent = r.failed;
      ui.btn.disabled = true;
    } else if (r.oppLeft) {
      ui.text.textContent = r.oppLeft;
      ui.btn.disabled = true;
    } else if (r.me) {
      ui.text.textContent = "Waiting for opponent...";
      ui.btn.disabled = true;
    } else if (r.opp) {
      ui.text.textContent = "Your opponent wants a rematch";
      ui.btn.textContent = "Accept rematch";
    } else {
      ui.text.textContent = "Play again with the same opponent?";
    }
    ui.el.classList.toggle("asked", !!(r.opp && !r.me && !r.oppLeft));
  }

  /**
   * La partita al meglio di N finisce senza giocare altri duelli (resa dal side deck): won = ha vinto
   * il giocatore locale (me). Il risultato del duello lascia il posto a quello della partita.
   */
  /** won: null = nessuno dei due ha vinto. */
  concludeMatch({ won, why }) {
    const s = this.cfg.match;
    if (s) {
      s.over = true;
      this.view.setMatchInfo(s);
    }
    this.rematch.started = true; // niente più rivincite su questa partita
    this.view.overlay.querySelectorAll(".result, .rematch-panel").forEach((e) => e.remove());
    const score = s ? `${s.wins[0]}–${s.wins[1]}` : "";
    this.view.showResult({ winner: won == null ? null : won ? this.cfg.me : 1 - this.cfg.me, text: won == null ? "MATCH DRAWN" : won ? "MATCH WON" : "MATCH LOST", sub: [score, why].filter(Boolean).join(" · ") });
    const panel = h(
      "div.rematch-panel",
      h("div.rematch-status", why),
      h(
        "div.rematch-actions",
        h("button.btn", { onclick: () => this.leave() }, "Leave"),
        this.cfg.onLocalRematch ? h("button.btn.primary", { onclick: () => this.cfg.onLocalRematch(this) }, "Rematch") : null
      )
    );
    this.view.overlay.append(panel);
    if (this.broadcast) {
      closeReport(this.broadcast.id);
      if (COACHING) this.view.overlay.append(coachResultButton(this.reportId));
    }
  }

  /** La negoziazione della rivincita è fallita: resta la schermata del risultato con il motivo. */
  rematchFailed(message) {
    this.rematch.failed = `Rematch failed: ${message}`;
    this.updateRematch();
  }

  /** Una carta ha tolto la resa al giocatore p (fino alla fine del duello). */
  blockSurrender(p) {
    if (this.noSurrender[p]) return;
    this.noSurrender[p] = true;
    if (p === this.cfg.me) this.view.setSurrender(false);
  }

  async surrender() {
    if (this.over) return;
    if (this.noSurrender[this.cfg.me]) return toast("A card's effect prevents you from surrendering this Duel");
    // Sopra a qualsiasi altra finestra aperta (scelte del duello comprese).
    if (!(await confirmModal("Surrender?", "Your opponent will win the Duel.", "Surrender", "Cancel", { top: true }))) return;
    if (this.over || this.surrendering) return; // duello finito mentre si confermava
    this.send({ t: "surrender" });
    if (!this.mux || this.mux.closed || !this.cfg.surrenderAck) return this.surrendered();
    // L'avversario può arrendersi nello stesso momento: si aspetta la sua conferma (o la sua resa, vedi bindLink),
    // così i due client danno lo stesso risultato.
    this.surrendering = true;
    this.view.setStatus("Surrendering...");
    setTimeout(() => this.surrendered(), SURRENDER_ACK_MS);
  }

  surrendered() {
    this.finish({ winner: 1 - this.cfg.me, text: "You surrendered" });
  }

  async leave() {
    // Resa tolta da una carta: chi esce perde tutta la partita (al meglio di N), non solo il duello.
    const matchLoss = !this.over && this.noSurrender[this.cfg.me];
    const warning = matchLoss
      ? "A card's effect prevents you from surrendering: leaving now loses the whole Match."
      : this.cfg.arbiter ? "You will lose the whole Match." : this.cfg.ranked ? "You will lose the current Duel (ranked: it counts as a loss)." : "You will lose the current Duel.";
    if (!this.over && !this.cfg.practice && !(await confirmModal("Leave the Duel?", warning, "Leave", "Stay", { top: true, danger: matchLoss }))) return;
    if (matchLoss && this.cfg.match?.bestOf > 1) recordGame(this.cfg.match, "opp", true);
    if (!this.over && this.history.length) this.scoreChallenge(1 - this.cfg.me); // chi esce ha perso: contano le carte usate
    if (!this.over) this.cfg.ranked?.resign(); // classificata: chi esce perde
    if (!this.over) this.endBroadcast({ winner: 1 - this.cfg.me, why: "You left the Duel", over: true });
    if (!this.over) this.keepReplay(1 - this.cfg.me, "You left the Duel");
    else if (this.broadcast) closeReport(this.broadcast.id);
    this.send({ t: "bye" });
    this.destroy();
    this.cfg.onExit?.();
  }

  /** keepLink: il collegamento resta aperto per la rivincita. */
  destroy({ keepLink = false } = {}) {
    this.over = true;
    this.broadcast?.close();
    this.offReport?.();
    if (this.onPageHide) removeEventListener("pagehide", this.onPageHide);
    if (this.onPageHideNoSurrender) removeEventListener("pagehide", this.onPageHideNoSurrender);
    this.offClose?.();
    this.offLink?.();
    this.clearSleeves?.();
    clearTimeout(this.timeout);
    clearInterval(this.tick);
    this.view.destroy();
    this.engine.terminate();
    // Con l'arbitro il collegamento è di chi ha aperto la partita (serve per i duelli successivi).
    if (!keepLink && !this.cfg.arbiter) this.mux?.close();
  }
}
