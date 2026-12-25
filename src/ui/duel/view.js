// Schermata del duello: campo, HUD, registro/chat e animazioni dei messaggi.
import { fullscreenButton } from "../fullscreen.js";
import { h, clear, sleep, rect, viewportSize } from "../dom.js";
import { cardFace } from "../card.js";
import { applyRarity, shownRarity } from "../rarity.js";
import { openModal } from "../modal.js";
import { createDetailPanel } from "../detail.js";
import { Board, key } from "./board.js";
import { Prompter } from "./prompts.js";
import { ChainContext } from "./chain-context.js";
import { DuelLoading } from "./loading.js";
import { seriesLabel } from "../../duel/series.js";
import { describe, cardList } from "./describe.js";
import { cardName, descString, getCard, victoryString } from "../../data/db.js";
import { settings } from "../../data/settings.js";
import { HINT, LOC, MSG, PHASE, PHASE_NAMES, POS } from "../../core/constants.js";
import { formatClock } from "../../duel/clock.js";
import { chooseField } from "../../data/fields3d.js";
import { startLevel } from "../lite.js";

// Inclinazione del campo 3D nel duello con "Tilted view" (Settings → Field), in gradi.
const FIELD_TILT = 30;
// Modi della catena, nell'ordine in cui il pulsante li cicla: On → Auto → Off → On.
const CHAIN_MODES = {
  always: { label: "On", next: "auto", title: "Always ask (also hold the left mouse button)" },
  auto: { label: "Auto", next: "never", title: "Ask only when a card or effect can be activated" },
  never: { label: "Off", next: "always", title: "Never ask (also hold the right mouse button)" },
};

const PHASES = [
  [PHASE.DRAW, "DP"], [PHASE.STANDBY, "SP"], [PHASE.MAIN1, "M1"],
  [PHASE.BATTLE_START | PHASE.BATTLE_STEP | PHASE.DAMAGE | PHASE.DAMAGE_CAL | PHASE.BATTLE, "BP"],
  [PHASE.MAIN2, "M2"], [PHASE.END, "EP"],
];

export class DuelView {
  /**
   * @param opts { me, names, reveal, onSurrender, onChat (null = chat disattivata), onLeave,
   *   moais: [aspetto del Moai del giocatore 0, del giocatore 1] (null = predefinito), onMoai() quando il mio spara,
   *   sideTab: { id, label, el } scheda in più accanto a Log e Chat, aperta all'inizio (es. le note dello spettatore),
   *   watch: modalità di chi guarda (replay, video del Trainer), vedi setWatch: "none" | "log" | "combo",
   *   replay: la schermata di caricamento ha anche il passo "Replay" }
   */
  constructor(opts) {
    this.opts = opts;
    this.me = opts.me;
    this.names = opts.names;
    this.reveal = !!opts.reveal;
    this.selectHint = null;
    this.lp = [0, 0];
    this.onPileActions = null;
    // Finestra della carta: compare tenendo premuta una carta (o cliccando un nome nel registro), non sempre.
    this.peek = createDetailPanel({ face: (code) => applyRarity(cardFace(code), this.peekRarity(code)) });
    this.hoverCode = 0;
    this.board = new Board({
      me: this.me,
      reveal: this.reveal,
      separatePz: !!opts.separatePz,
      pendulums: opts.pendulums ?? null,
      rarities: opts.rarities ?? null,
      onHover: (code) => this.hover(code),
      onPile: (p, loc) => this.openPile(p, loc),
      onCardMenu: (el, items) => this.openActionMenu(el, items),
      isConfirmed: (p, seq) => this.isConfirmed(p, seq),
    });
    this.prompter = new Prompter(this);
    // A cosa risponde la prossima richiesta di catena (catena in corso, summon, attacco, fase...).
    this.chainCtx = new ChainContext(
      (p) => this.names[p] ?? `Player ${p + 1}`,
      (p, loc, seq) => {
        const ps = this.board.snapshot?.players[p];
        const list = loc === LOC.MZONE ? ps?.mzone : loc === LOC.SZONE ? ps?.szone : null;
        const c = list?.[seq];
        // le carte coperte dell'avversario non si nominano
        return c && this.board.canSee(p, loc, c) ? c.code : 0;
      },
      (p, loc, pos) => this.canSeeMsg(p, loc, pos)
    );
    // Registro: anelli della catena (per dire cosa si risolve) e carte coinvolte nella risoluzione in corso.
    this.chainLinks = [];
    this.resolving = null;
    // Effetti persistenti ("lingering", come in Master Duel): descrizioni aggiunte dal core ai giocatori
    // (MSG_PLAYER_HINT) e alle carte (MSG_CARD_HINT), es. "Non puoi Evocare Specialmente mostri dall'Extra Deck".
    this.lingering = [];
    this.build();
    // Finestre aperte durante il duello (in <body>): si chiudono tutte uscendo dal duello.
    this.modals = new Set();
    this.modalObserver = new MutationObserver((list) => {
      for (const r of list) for (const n of r.addedNodes) if (n.classList?.contains("modal-backdrop")) this.modals.add(n);
    });
    this.modalObserver.observe(document.body, { childList: true });
    // Sul documento: le finestre delle richieste stanno fuori dal campo (in <body>).
    this.contextHandler = (e) => this.onContextMenu(e);
    document.addEventListener("contextmenu", this.contextHandler);
    this.heldChain = null;
    this.buttonsHandler = (e) => this.onPointerButtons(e);
    this.releaseHandler = () => this.onPointerButtons({ buttons: 0 });
    for (const ev of ["pointerdown", "pointerup", "pointermove"]) document.addEventListener(ev, this.buttonsHandler, true);
    window.addEventListener("blur", this.releaseHandler);
    // Copre il campo finché chi usa la vista non chiama loading.finish() (o fail).
    this.loading = new DuelLoading({ names: [this.names[this.me], this.names[1 - this.me]], replay: !!opts.replay, field: this.mountField3d(), onLeave: () => opts.onLeave?.() });
    this.el.append(this.loading.el);
  }

  /** Campo 3D (Settings → 3D field) sotto la griglia delle zone; senza, resta il campo disegnato in CSS. */
  async mountField3d() {
    // Con un campo 3D scelto, la griglia è già quella del campo 3D (fondo scuro) mentre si carica:
    // il campo 2D non compare per un attimo prima di quello importato.
    const wanted = !!settings.field3d;
    // Dispositivi lenti: effetti CSS più leggeri, anche con il campo 2D; con quello 3D segue la qualità automatica.
    const lite = (level) => {
      this.el.classList.toggle("gfx-lite", level.lite);
      document.documentElement.classList.toggle("foil-lite", level.lite); // le finestre stanno fuori dal duello
    };
    lite(startLevel());
    this.main.classList.toggle("field3d", wanted);
    this.main.classList.toggle("loading3d", wanted);
    let choice;
    try {
      choice = await chooseField();
    } catch (e) {
      console.warn("3D field list unavailable:", e);
    }
    if (!choice || this.destroyed) return this.main.classList.remove("field3d", "loading3d");
    try {
      // three.js si scarica solo quando serve.
      const { FieldStage } = await import("../../field3d/stage.js");
      if (this.destroyed) return;
      this.stage = new FieldStage(this.main, { fx: settings.field3dFx, tilt: settings.field3dTilt ? FIELD_TILT : 0, quality: settings.graphics, onLevel: lite });
      const zones = this.board.zoneEls;
      this.stage.setAnchors({ center: this.board.centerEl, left: zones.get(key(this.me, LOC.MZONE, 5)), right: zones.get(key(this.me, LOC.MZONE, 6)) });
      await (choice.theme ? this.stage.loadHelios(choice.theme) : this.stage.load(choice.base, choice.id, choice.sides));
      if (this.destroyed) return;
      // Log e Chat: pulsante nel campo, sul bordo sinistro (senza spazio ai lati resta quello normale).
      // Chi guarda non ce l'ha: il pannello di sinistra è sempre aperto o non c'è (setWatch).
      if (this.watchLeft == null) this.stage.setLogButton({
        onClick: () => this.toggleDrawer(true),
        onVisible: (v) => this.main.classList.toggle("log3d", v),
      });
      this.stage.setLogUnread(this.unread);
      // Moai ai lati del campo: cliccato il mio spara (online lo vede anche l'avversario).
      const moais = this.opts.moais ?? [];
      this.stage.setPets({ mine: moais[this.me], theirs: moais[1 - this.me], onFire: () => this.opts.onMoai?.() });
      let last = 0;
      this.main.addEventListener("mousemove", (e) => {
        const now = performance.now();
        if (now - last < 80) return;
        last = now;
        const free = !e.target.closest(".zone, .card, button, .hand, .lp");
        this.main.classList.toggle("over-log", free && !!(this.stage?.overLogButton(e.clientX, e.clientY) || this.stage?.overPet(e.clientX, e.clientY)));
      });
      if (this.board.snapshot) this.syncPiles(this.board.snapshot);
      for (let p = 0; p < 2; p++) if (this.lp[p]) this.stage.syncLP(this.board.side(p), this.lp[p], this.startLP);
      this.main.classList.remove("loading3d");
      this.main.dataset.field = choice.name;
      // Clic sul pavimento (non su zone, carte o pulsanti): animazione della creatura del campo.
      this.main.addEventListener("click", (e) => {
        if (!e.target.closest(".zone, .card, button, .hand, .lp, .prompt-dock, .fx-layer > *")) this.stage?.tap(e.clientX, e.clientY);
      });
    } catch (e) {
      console.warn("3D field unavailable:", e);
      this.stage?.dispose();
      this.stage = null;
      this.main.classList.remove("field3d", "loading3d");
      this.log({ text: `3D field "${choice.name}" could not be loaded: using the standard field.`, cls: "warn" });
    }
  }

  /** Spessore di Deck ed Extra Deck sul campo 3D inclinato (lati dello schermo: 0 = in basso). */
  syncPiles(snap) {
    if (!this.stage || !snap) return;
    const counts = { deck: [0, 0], extra: [0, 0] };
    for (let p = 0; p < 2; p++) {
      const side = this.board.side(p);
      counts.deck[side] = snap.players[p].deck;
      counts.extra[side] = snap.players[p].extra.length;
    }
    this.stage.setPiles(counts);
  }

  /** Modo della catena in questo momento: quello tenuto premuto con il mouse, altrimenti quello scelto. */
  chainModeNow() {
    return this.heldChain ?? settings.chainMode;
  }

  /** A inizio duello e a ogni nuovo turno la catena torna su On (chiedi sempre). */
  resetChainMode() {
    settings.chainMode = "always";
    this.paintChainMode();
  }

  /** Pulsante della catena: mostra il modo attivo adesso (cambia anche tenendo premuto il mouse). */
  paintChainMode() {
    const now = this.chainModeNow();
    for (const b of this.chainBtns ?? []) {
      b.dataset.mode = now;
      b.lastChild.textContent = CHAIN_MODES[now]?.label ?? now;
      b.title = `${CHAIN_MODES[now]?.title ?? ""}. Click: ${CHAIN_MODES[CHAIN_MODES[now]?.next]?.label ?? "On"}`;
    }
  }

  /** Pulsanti del mouse tenuti premuti (e.buttons): destro = never, sinistro = always ask. */
  onPointerButtons(e) {
    // Tocco: su Android il tocco lungo genera anche un "tasto destro" (contextmenu), vedi onContextMenu.
    if (e.pointerType === "touch") this.lastTouch = performance.now();
    const held = e.buttons & 2 ? "never" : e.buttons & 1 ? "always" : null;
    if (held === this.heldChain) return;
    this.heldChain = held;
    this.paintChainMode();
  }

  /** Carta sotto il puntatore (per la finestra della carta tenendo premuto). */
  hover(code) {
    if (code) this.hoverCode = code;
  }

  /** Finestra della carta. sticky: resta finché non si clicca altrove (es. un nome nel registro). */
  peekCard(code, sticky = false) {
    if (!code) return;
    this.peek.clear(); // la stessa carta può avere un'altra rarità dall'altra parte del campo
    this.peek.show(code);
    this.peekEl.classList.add("show");
    this.peekSticky = sticky;
    // Aperta con una finestra già aperta (una carta cliccata nell'elenco del Cimitero, in una scelta...): la carta
    // si vede sopra la finestra. Si nasconde solo se una finestra si apre dopo, sopra una carta guardata prima.
    this.peekOverPopup = this.popupOpen();
    this.syncPeekMini();
  }

  /** C'è una finestra aperta? (anche quelle ridotte a icona contano come chiuse) o una richiesta compatta. */
  popupOpen() {
    return (
      [...document.querySelectorAll(".modal-backdrop")].some((b) => !b.classList.contains("minimized") && !b.classList.contains("closing")) ||
      !!document.querySelector(".prompt-pop")
    );
  }

  /**
   * Con una finestra aperta (scelte, conferme...) la finestra della carta non si vede: per guardare una carta si riduce
   * la finestra a icona.
   */
  syncPeekMini() {
    const popup = this.popupOpen();
    if (!popup) this.peekOverPopup = false;
    this.peekEl?.classList.toggle("under-popup", popup && !this.peekOverPopup);
    // Carta guardata sopra una finestra: la finestra si sposta a destra per non finirci sotto.
    document.body.classList.toggle("peek-beside", popup && !!this.peekOverPopup && !!this.peekEl?.classList.contains("show"));
  }

  hidePeek() {
    this.peekEl?.classList.remove("show");
    this.peekSticky = false;
    document.body.classList.remove("peek-beside");
  }

  /** Rarità nella finestra della carta: quella della carta toccata (le due copie possono averla diversa), se c'è. */
  peekRarity(code) {
    return Number(this.peekFace?.dataset.code) === code ? shownRarity(this.peekFace) : this.board.rarityOf(code);
  }

  /**
   * Finestra della carta, a sinistra sopra il campo: compare cliccando una carta (sul campo, in mano, nelle finestre
   * delle scelte, nel registro) e resta finché non si clicca altrove. Tenendo premuta una carta compare subito e
   * il clic che segue non vale come azione sulla carta.
   */
  bindPeek() {
    const cardAt = (t) => {
      const face = t.closest?.(".card[data-code]");
      const code = Number(face?.dataset.code) || 0;
      this.peekFace = code ? face : null;
      if (code) return code;
      return t.closest?.(".pick-card, .action-row, .announce-row, .activate-card, .lingering-card") ? this.hoverCode : 0;
    };
    this.peekDown = (e) => {
      if (e.button > 0) return;
      const t = e.target;
      if (!(this.el.contains(t) || t.closest?.(".modal-backdrop, .action-menu, .duel-float"))) return;
      const code = cardAt(t);
      if (!code) return;
      clearTimeout(this.peekTimer);
      this.peekTimer = setTimeout(() => {
        this.peekCard(code);
        this.swallowClick = true;
      }, 300);
    };
    this.peekUp = () => {
      clearTimeout(this.peekTimer);
      if (this.swallowClick) this.peekSticky = true;
    };
    this.peekClick = (e) => {
      if (this.swallowClick) {
        this.swallowClick = false;
        e.stopPropagation();
        e.preventDefault();
        return;
      }
      const t = e.target;
      // Ridurre a icona una finestra (o riaprirla) non chiude la carta: si riduce proprio per guardarla.
      if (this.peekEl.contains(t) || t.closest?.(".modal-min, .modal-restore")) return;
      const inDuel = this.el.contains(t) || t.closest?.(".modal-backdrop, .action-menu, .duel-float");
      const code = inDuel ? cardAt(t) : 0;
      // La carta cliccata nella finestra (l'azione sulla carta va avanti), un clic altrove la chiude.
      if (code) this.peekCard(code, true);
      else this.hidePeek();
    };
    this.peekKey = (e) => e.key === "Escape" && this.hidePeek();
    document.addEventListener("pointerdown", this.peekDown, true);
    document.addEventListener("pointerup", this.peekUp, true);
    document.addEventListener("pointercancel", this.peekUp, true);
    document.addEventListener("click", this.peekClick, true);
    document.addEventListener("keydown", this.peekKey);
  }

  build() {
    const lpBar = (side) => {
      const fill = h("div.lp-fill");
      const num = h("div.lp-num", "8000");
      const name = h("div.lp-name", "");
      // titolo ed ELO accanto al nome, come su chess.com (setPlayerInfo, solo nei duelli online)
      const info = h("span.lp-info", { hidden: true });
      const clock = h("div.lp-clock", { hidden: true, title: "Thinking time" }, h("span.icon", { "aria-hidden": "true" }, "timer"), h("b", ""), h("i", ""));
      // Effetti persistenti su questo giocatore e sulle sue carte: compare solo se ce ne sono.
      const effects = h("button.lp-effects", { hidden: true, title: "Lingering effects", onclick: () => this.showLingering() }, h("span.icon", { "aria-hidden": "true" }, "auto_awesome"), h("b", ""));
      const el = h(`div.lp.lp-${side}`, h("div.avatar", ""), h("div.lp-body", h("div.lp-who", name, info), h("div.lp-track", fill), h("div.lp-row", num, clock, effects)));
      return { el, fill, num, name, info, clock, effects, avatar: el.firstChild };
    };
    this.lpEls = [lpBar("me"), lpBar("op")];
    this.lpEls[0].name.textContent = this.names[this.me];
    this.lpEls[1].name.textContent = this.names[1 - this.me];
    this.lpEls[0].avatar.textContent = (this.names[this.me] || "?")[0].toUpperCase();
    this.lpEls[1].avatar.textContent = (this.names[1 - this.me] || "?")[0].toUpperCase();

    this.phaseEl = h("div.phase-track", PHASES.map(([, label]) => h("div.phase-pip", label)));
    this.turnEl = h("div.turn-counter", "Turn 0");
    this.matchEl = h("div.match-info", { hidden: true });
    this.actionBar = h("div.action-bar");
    this.statusEl = h("div.duel-status");
    // Amici che guardano il duello (vedi setWatchers).
    this.watchersEl = h("div.duel-watchers", { hidden: true });
    this.logEl = h("div.log");
    this.chatLog = h("div.chat-log");
    const chatInput = h("input.input.chat-input", {
      placeholder: this.opts.onChat ? "Type a message…" : "Chat unavailable",
      disabled: !this.opts.onChat,
      maxLength: 300,
      onkeydown: (e) => {
        if (e.key === "Enter" && chatInput.value.trim()) {
          this.opts.onChat?.(chatInput.value.trim());
          this.addChat(this.names[this.me], chatInput.value.trim(), true);
          chatInput.value = "";
        }
      },
    });
    const tabs = h("div.tabs");
    // Ricerca nel registro: restano le righe che contengono il testo (e i turni, per sapere quando è successo).
    this.logQuery = "";
    this.logCount = h("span.log-search-count");
    const logSearch = h("input.input.log-search", {
      type: "search",
      placeholder: "Search the log…",
      oninput: () => {
        this.logQuery = logSearch.value.trim().toLowerCase();
        this.filterLog();
      },
      onkeydown: (e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        logSearch.value = "";
        this.logQuery = "";
        this.filterLog();
      },
    });
    const panes = { log: h("div.log-pane", h("div.log-search-row", logSearch, this.logCount), this.logEl), chat: h("div.chat", this.chatLog, chatInput) };
    const tabList = [["log", "Log"], ["chat", "Chat"]];
    // Combo Trainer: scheda "Combo" con i passi, aperta all'inizio.
    if (this.opts.trainerEl) {
      panes.combo = this.opts.trainerEl;
      tabList.unshift(["combo", "Combo"]);
    }
    const extra = this.opts.sideTab;
    if (extra) {
      panes[extra.id] = extra.el;
      tabList.unshift([extra.id, extra.label]);
    }
    for (const [id, label] of tabList) {
      tabs.append(
        h("button.tab", {
          dataset: { tab: id },
          onclick: () => {
            tabs.querySelectorAll(".tab").forEach((t) => t.classList.toggle("on", t.dataset.tab === id));
            Object.entries(panes).forEach(([k, p]) => (p.hidden = k !== id));
            if (id === "chat") this.chatTab.classList.remove("unread");
          },
        }, label)
      );
    }
    this.chatTab = tabs.lastChild;
    tabs.firstChild.classList.add("on");
    Object.entries(panes).forEach(([k, p]) => (p.hidden = k !== tabList[0][0]));

    // Catena: un pulsante che cicla On → Auto → Off → On. Tenendo premuto il mouse si cambia modo al volo:
    // sinistro = always ask, destro = never; rilasciando si torna a quello scelto.
    const chainBtn = () =>
      h("button.chain-cycle", {
        onclick: (e) => {
          e.stopPropagation();
          settings.chainMode = CHAIN_MODES[settings.chainMode]?.next ?? "always";
          this.paintChainMode();
        },
      }, h("span.chain-label", "Chain"), h("b", ""));
    const mainBtn = chainBtn();
    const floatBtn = chainBtn();
    this.chainBtns = [mainBtn, floatBtn];
    this.chainMode = h("div.chain-mode", mainBtn);
    // Barra sopra le finestre che oscurano il campo: timer di entrambi e priorità della catena restano visibili.
    const floatClock = (side) => h(`div.float-clock.side-${side}`, { hidden: true }, h("span.float-name", ""), h("span.icon", { "aria-hidden": "true" }, "timer"), h("b", ""), h("i", ""));
    this.floatClocks = [floatClock("me"), floatClock("op")];
    this.floatClocks[0].firstChild.textContent = this.names[this.me];
    this.floatClocks[1].firstChild.textContent = this.names[1 - this.me];
    // Effetti persistenti (si apre l'elenco) e istruzione del Combo Trainer, visibili anche con una finestra aperta.
    this.floatEffects = h("button.lp-effects.float-effects", { hidden: true, title: "Lingering effects", onclick: () => this.showLingering() }, h("span.icon", { "aria-hidden": "true" }, "auto_awesome"), h("b", ""));
    this.floatTrainer = h("div.float-trainer", { hidden: true });
    this.floatBar = h(
      "div.duel-float",
      h("div.float-row", this.floatClocks[1], h("div.chain-mode.float", floatBtn), this.floatEffects, this.floatClocks[0]),
      this.floatTrainer
    );
    document.body.append(this.floatBar);
    // Altezza della barra: le finestre delle scelte partono sotto (in orizzontale su mobile la coprivano).
    this.floatObs = new ResizeObserver(() => document.documentElement.style.setProperty("--float-h", this.floatBar.offsetHeight + "px"));
    this.floatObs.observe(this.floatBar);
    // Finestra della carta (tenendo premuta una carta): sopra tutto, anche sopra le finestre delle scelte.
    this.peekEl = h("div.card-peek", this.peek.el);
    document.body.append(this.peekEl);
    // Finestre che compaiono, spariscono o si riducono a icona: la finestra della carta si nasconde o ricompare.
    this.popupClassObs = new MutationObserver(() => this.syncPeekMini());
    this.popupObs = new MutationObserver(() => {
      for (const b of document.querySelectorAll(".modal-backdrop")) this.popupClassObs.observe(b, { attributes: true, attributeFilter: ["class"] });
      this.syncPeekMini();
    });
    this.popupObs.observe(document.body, { childList: true });
    if (this.opts.trainerEl) {
      const sync = () => {
        const st = this.opts.trainerEl.querySelector(".trainer-status");
        this.floatTrainer.hidden = !st?.textContent;
        this.floatTrainer.textContent = st?.textContent ?? "";
        this.floatTrainer.className = `float-trainer ${st?.className.replace("trainer-status", "") ?? ""}`;
      };
      this.trainerObserver = new MutationObserver(sync);
      this.trainerObserver.observe(this.opts.trainerEl, { subtree: true, childList: true, characterData: true });
      sync();
    }
    this.resetChainMode();

    this.overlay = h("div.fx-layer");
    // Richieste compatte (catena, "usare l'effetto?"): non coprono il campo, che resta cliccabile.
    this.promptDock = h("div.prompt-dock");
    this.popupObs.observe(this.promptDock, { childList: true });
    // Scelte sul campo (materiali, zona...): testo e conferma sopra la mano, sempre visibili finché servono.
    this.pickBar = h("div.pick-bar", { hidden: true });
    // Medaglione al centro (turno e fase, vedi setTurn): cliccato apre le azioni di fase, al centro dello schermo.
    this.phaseBtns = h("div.center-phases");
    this.centerMenu = h("div.center-menu", { hidden: true }, this.phaseBtns);
    this.medallionEl = h("div.medallion-slot");
    this.board.centerEl.append(this.medallionEl);
    this.medallionEl.addEventListener("click", (e) => {
      e.stopPropagation();
      // Il menu si apre solo se ci sono azioni di fase (l'auto-place ora è in basso a destra).
      if (this.phaseBtns.childElementCount || !this.centerMenu.hidden) this.toggleMenu(this.centerMenu);
      // Sul campo di Helios il medaglione sta sopra il sole: cliccato, il sole manda la sua onda.
      this.stage?.sunPulse();
    });
    this.centerMenu.addEventListener("click", (e) => e.stopPropagation());

    // Log e Chat: in un cassetto a sinistra, aperto dal pulsante nel campo 3D (o da questo, senza campo 3D).
    this.unread = 0;
    this.logBtnBadge = h("b.log-btn-badge", { hidden: true });
    this.logBtn = h("button.log-btn", { title: "Log and Chat", onclick: () => this.toggleDrawer(true) }, h("span.icon", { "aria-hidden": "true" }, "forum"), this.logBtnBadge);
    this.drawer = h("aside.duel-drawer",
      h("div.drawer-head", tabs, h("button.drawer-close", { title: "Close", onclick: () => this.toggleDrawer(false) }, h("span.icon", { "aria-hidden": "true" }, "close"))),
      panes.combo ?? null, extra ? panes[extra.id] : null, panes.log, panes.chat);
    // Combo Trainer o scheda in più (spettatore): il cassetto parte aperto, lì ci sono i passi.
    if (this.opts.trainerEl || extra) this.drawer.classList.add("open");

    // In basso a destra: catena sempre a portata di mano e impostazioni (animazioni, schermo intero, resa, uscita).
    this.settingsMenu = h("div.settings-menu", { hidden: true },
      h("label.anim-speed", h("span", "Animations"), h("input", { type: "range", min: 0, max: 2, step: 0.25, value: settings.animSpeed, oninput: (e) => (settings.animSpeed = +e.target.value) })),
      fullscreenButton("btn", "Fullscreen"),
      (this.surrenderBtn = this.opts.onSurrender ? h("button.btn.danger", { onclick: () => { this.toggleMenu(null); this.opts.onSurrender(); } }, "Surrender") : null),
      h("button.btn.duel-leave", { onclick: () => { this.toggleMenu(null); this.opts.onLeave?.(); } }, "Leave"));
    this.settingsMenu.addEventListener("click", (e) => e.stopPropagation());
    const gear = h("button.gear-btn", { title: "Settings", onclick: (e) => { e.stopPropagation(); this.toggleMenu(this.settingsMenu); } }, h("span.icon", { "aria-hidden": "true" }, "settings"));
    // Auto-place: la zona per evocare/posizionare la sceglie il gioco.
    const autoPlace = h("button.dock-btn.autoplace-btn", {
      onclick: (e) => {
        e.stopPropagation();
        settings.autoPlace = !settings.autoPlace;
        paintAutoPlace();
      },
    }, h("span.icon", { "aria-hidden": "true" }, "grid_view"));
    const paintAutoPlace = () => {
      autoPlace.classList.toggle("on", !!settings.autoPlace);
      autoPlace.title = `Auto-place zones: ${settings.autoPlace ? "on" : "off"}`;
    };
    paintAutoPlace();
    this.dock = h("div.duel-dock", this.chainMode, autoPlace, gear, this.settingsMenu);
    // A destra, a metà altezza: partita al meglio di N, stato (chi sta scegliendo) e amici che guardano.
    this.info = h("div.duel-info", this.matchEl, this.statusEl, this.watchersEl);
    this.closeMenus = () => this.toggleMenu(null);
    document.addEventListener("click", this.closeMenus);

    this.el = h(
      "div.duel-screen",
      (this.main = h(
        "div.duel-main",
        h("div.hud-top", this.lpEls[1].el, this.board.handEls[1]),
        h("div.field-wrap", this.board.el),
        h("div.hud-bottom", this.board.handEls[0], this.lpEls[0].el),
        this.overlay,
        this.promptDock,
        this.pickBar,
        this.info,
        this.centerMenu,
        this.dock,
        this.logBtn
      )),
      this.drawer
    );
    this.bindPeek();
    if (this.opts.watch) this.setWatch(this.opts.watch);
  }

  /**
   * Modalità di chi guarda (replay, video del Trainer): spariscono i comandi utili solo a chi gioca (catena,
   * auto-place, impostazioni) e i Life Points del giocatore in basso vanno a destra, al loro posto (a sinistra c'è
   * il pannello). left = cosa c'è a sinistra: "none" (niente), "log" (il registro) o "combo" (i passi del Trainer).
   */
  setWatch(left) {
    if (left === "combo" && !this.opts.trainerEl) left = "log";
    if (!["none", "log", "combo"].includes(left)) left = "log";
    this.watchLeft = left;
    for (const el of [this.el, this.floatBar]) {
      el.classList.add("watch");
      el.classList.toggle("watch-left-none", left === "none");
    }
    this.drawer.classList.toggle("open", left !== "none");
    if (left !== "none") this.drawer.querySelector(`.drawer-head .tab[data-tab="${left}"]`)?.click();
  }

  /** Apre un menu (medaglione o impostazioni) e chiude l'altro; null li chiude entrambi. */
  toggleMenu(menu) {
    for (const m of [this.centerMenu, this.settingsMenu]) m.hidden = m === menu ? !m.hidden : true;
  }

  /** Cassetto di Log e Chat. */
  toggleDrawer(open) {
    this.drawer.classList.toggle("open", open);
    if (open) this.setUnread(0);
  }

  setUnread(n) {
    this.unread = n;
    this.logBtnBadge.hidden = !n;
    this.logBtnBadge.textContent = n;
    this.stage?.setLogUnread?.(n);
  }

  // ---------------------------------------------------------------- HUD

  /** Timer del giocatore p: null lo nasconde, altrimenti { left (ms), speed, running }. */
  setClock(p, state) {
    const side = this.board.side(p);
    for (const ui of [this.lpEls[side].clock, this.floatClocks[side]]) {
      ui.hidden = !state;
      if (!state) continue;
      const [time, speed] = [...ui.children].slice(-2);
      // si scrive solo quello che cambia: l'orologio passa di qui cinque volte al secondo
      const left = formatClock(state.left);
      const mul = state.speed > 1 ? `×${state.speed}` : "";
      if (time.textContent !== left) time.textContent = left;
      if (speed.textContent !== mul) speed.textContent = mul;
      ui.classList.toggle("running", state.running);
      ui.classList.toggle("fast", state.speed > 1);
      ui.classList.toggle("low", state.left < 30000);
    }
  }

  /** Life Points iniziali: la barra piena, e i numeri fino al primo aggiornamento. */
  get startLP() {
    return this.startLP_;
  }
  set startLP(lp) {
    this.startLP_ = lp;
    for (const ui of this.lpEls) ui.num.textContent = lp;
  }

  setLP(p, lp, animate = true) {
    const old = this.lp[p];
    this.lp[p] = lp;
    const ui = this.lpEls[this.board.side(p)];
    const pct = Math.max(0, Math.min(100, (lp / (this.startLP || 8000)) * 100));
    ui.fill.style.width = pct + "%";
    ui.fill.classList.toggle("low", pct < 25);
    // Campo 3D: il colpo sul lato di chi subisce danno, poi il campo si rompe a fasi con pochi LP.
    if (this.stage && old !== lp) {
      if (animate && lp < old) this.stage.damage(this.board.side(p), lp, this.startLP);
      else this.stage.syncLP(this.board.side(p), lp, this.startLP);
    }
    if (!animate || old === lp || !this.speed) {
      ui.num.textContent = lp;
      return;
    }
    const start = performance.now();
    const dur = 500 / this.speed;
    const tick = (t) => {
      const k = Math.min(1, (t - start) / dur);
      ui.num.textContent = Math.round(old + (lp - old) * k);
      if (k < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    const delta = lp - old;
    const pop = h(`div.lp-pop.${delta < 0 ? "dmg" : "heal"}`, (delta > 0 ? "+" : "") + delta);
    ui.el.append(pop);
    setTimeout(() => pop.remove(), 1200);
  }

  setTurn(turn, turnPlayer, phase) {
    this.turnEl.textContent = turn ? `Turn ${turn}` : "";
    this.turnEl.classList.toggle("mine", turnPlayer === this.me);
    [...this.phaseEl.children].forEach((pip, i) => pip.classList.toggle("on", !!(PHASES[i][0] & phase)));
    // Medaglione al centro del campo (turno + fase) e bagliore dal lato di chi è di turno.
    const short = { "Main Phase 1": "Main 1", "Main Phase 2": "Main 2", "Draw Phase": "Draw", "Standby Phase": "Standby", "Battle Phase": "Battle", "Damage Step": "Damage", "End Phase": "End" };
    const name = PHASE_NAMES[phase] ?? "";
    // Si ridisegna solo quando cambiano turno, fase o giocatore: ogni medaglione nuovo rifà l'animazione d'entrata,
    // e setTurn arriva a ogni aggiornamento del campo (il medaglione "pulsava" di continuo).
    const key = `${turn}:${turnPlayer === this.me}:${phase}`;
    if (key === this.medallionKey) return this.syncTurnGlow(turn, turnPlayer);
    this.medallionKey = key;
    clear(this.medallionEl).append(
      turn ? h(`div.medallion${turnPlayer === this.me ? ".mine" : ".theirs"}`, { title: "Phase actions" }, h("b", `Turn ${turn}`), h("span", short[name] ?? name)) : ""
    );
    this.syncTurnGlow(turn, turnPlayer);
  }

  syncTurnGlow(turn, turnPlayer) {
    this.main?.classList.toggle("turn-me", !!turn && turnPlayer === this.me);
    this.main?.classList.toggle("turn-op", !!turn && turnPlayer !== this.me);
  }

  /**
   * Sottotitolo sul campo (Combo Trainer): resta qualche secondo, il successivo lo sostituisce.
   * È parte della pagina, quindi compare anche nei video registrati.
   */
  caption(text, kind = "") {
    this.captionEl?.remove();
    clearTimeout(this.captionTimer);
    const el = h(`div.combo-caption${kind ? "." + kind : ""}`, text);
    this.captionEl = el;
    this.overlay.append(el);
    this.captionTimer = setTimeout(() => {
      el.classList.add("out");
      setTimeout(() => el.remove(), 400);
    }, 3600);
  }

  /** Partita al meglio di N: formato, numero del duello e punteggio (io–avversario). */
  setMatchInfo(series) {
    this.matchEl.hidden = !series;
    if (series) this.matchEl.textContent = seriesLabel(series);
  }

  /** Amici che guardano il duello (nomi): l'occhio con il numero, i nomi al passaggio del mouse. */
  /**
   * Titolo, ELO e immagine di un giocatore (side 0 = io, 1 = avversario), come su chess.com:
   * { title: { abbr, name, color, master } | null, rating: numero | null, avatar: data URL | "" }.
   */
  setPlayerInfo(side, { title = null, rating = null, avatar = "", name: shown = null } = {}) {
    const lp = this.lpEls?.[side];
    if (!lp) return;
    const name = shown ?? this.names[side === 0 ? this.me : 1 - this.me] ?? "";
    lp.name.replaceChildren(...[title?.master ? h("span.lp-title", { title: title.name, style: { "--tc": title.color } }, title.abbr) : null, name].filter((x) => x != null));
    lp.info.hidden = rating == null;
    lp.info.textContent = rating == null ? "" : `(${rating})`;
    lp.info.title = title ? `${title.name}${rating != null ? ` · ELO ${rating}` : ""}` : "";
    if (avatar) this.setAvatar(side, avatar);
  }

  /** Foto del profilo di un giocatore (side 0 = io, 1 = avversario) al posto dell'iniziale. */
  setAvatar(side, avatar) {
    const lp = this.lpEls?.[side];
    if (lp && avatar) lp.avatar.replaceChildren(h("img", { src: avatar, alt: "" }));
  }

  setWatchers(names) {
    this.watchersEl.hidden = !names.length;
    this.watchersEl.title = names.length ? `Watching: ${names.join(", ")}` : "";
    this.watchersEl.replaceChildren(h("span.icon", { "aria-hidden": "true" }, "visibility"), ` ${names.length} watching`);
  }

  setStatus(text) {
    this.statusEl.textContent = text || "";
    this.statusEl.classList.toggle("waiting", !!text);
  }

  /** Barra azioni: pulsanti di fase + "tutte le azioni" + testo guida. */
  /**
   * Comandi della richiesta in corso. Con un testo (scelte sul campo: materiali, zona...) stanno nella barra sopra la
   * mano; senza (fasi: Battle Phase, End Phase, All actions) nel menu del medaglione, che si accende.
   */
  setActionBar(cfg) {
    clear(this.pickBar);
    clear(this.phaseBtns);
    this.pickBar.hidden = true;
    this.board.centerEl.classList.remove("has-actions");
    if (!cfg) return void (this.centerMenu.hidden = true);
    const btn = (b, cls) => h(`button.btn.${cls}${b.ghost ? ".ghost" : ".primary"}`, { onclick: () => { this.toggleMenu(null); b.onClick(); }, disabled: !!b.disabled }, b.label);
    if (cfg.text) {
      this.pickBar.append(h("div.action-hint", cfg.text), ...(cfg.buttons ?? []).map((b) => btn(b, "pick-btn")));
      this.pickBar.hidden = false;
      return;
    }
    this.phaseBtns.append(...(cfg.buttons ?? []).map((b) => btn(b, "phase-btn")));
    if (cfg.all) this.phaseBtns.append(btn({ label: "All actions", ghost: true, onClick: cfg.all }, "phase-btn"));
    this.board.centerEl.classList.toggle("has-actions", !!(cfg.buttons?.length || cfg.all));
  }

  openActionMenu(anchor, items) {
    this.closeActionMenu();
    // Mostro Xyz con materiali: sotto le azioni c'è sempre "View materials".
    const mats = this.board.materialsAt(anchor.dataset?.key);
    if (mats.length) items = [...items, { label: `View materials (${mats.length})`, view: true, onClick: () => this.showMaterials(anchor.dataset.key, mats) }];
    if (!items.length) return;
    const r = rect(anchor);
    const menu = h(
      "div.action-menu",
      items.map((it) =>
        h(
          `button.action-item${it.glow === "attack" ? ".attack" : ""}${it.view ? ".view" : ""}`,
          { onclick: (e) => { e.stopPropagation(); this.closeActionMenu(); it.onClick(); } },
          it.label,
          // Più effetti sulla stessa carta: il testo dell'effetto sta sotto la voce, non in un tooltip
          // (che compariva tenendo premuto e sembrava ingrandire il menu).
          /\(\d+\)$/.test(it.label) && it.title ? h("small", it.title) : null
        )
      )
    );
    document.body.append(menu);
    const mw = menu.offsetWidth;
    const mh = menu.offsetHeight;
    menu.style.left = Math.max(8, Math.min(viewportSize().width - mw - 8, r.left + r.width / 2 - mw / 2)) + "px";
    // Finestra della carta aperta (su mobile in verticale sta in alto, a tutta larghezza): il menu non ci finisce
    // sotto. Sopra la carta solo se resta libero, altrimenti sotto; se non c'è posto in nessuno dei due, il menu
    // sta comunque sopra la finestra (z-index in duel.css).
    const peek = this.peekEl?.classList.contains("show") && !this.peekEl.classList.contains("under-popup") ? rect(this.peekEl) : null;
    const vh = viewportSize().height;
    const overPeek = (top) => peek && top < peek.bottom + 4 && top + mh > peek.top - 4 && r.left + r.width / 2 + mw / 2 > peek.left && r.left + r.width / 2 - mw / 2 < peek.right;
    const above = r.top - mh - 8;
    const below = r.bottom + 8;
    let top = above > 8 && !overPeek(above) ? above : below + mh <= vh - 8 && !overPeek(below) ? below : above > 8 ? above : below;
    if (overPeek(top) && peek.bottom + 8 + mh <= vh - 8) top = Math.max(top, peek.bottom + 8);
    menu.style.top = Math.max(8, Math.min(vh - mh - 8, top)) + "px";
    this.menu = menu;
    const off = (e) => {
      if (!menu.contains(e.target)) this.closeActionMenu();
    };
    setTimeout(() => document.addEventListener("mousedown", off), 0);
    this.menuOff = off;
  }

  /**
   * Tasto destro durante il duello: chiude il menu azioni, altrimenti rifiuta la richiesta aperta
   * se si può (non attivare in catena, "No", annulla una selezione). Mai per scelte obbligatorie.
   * Se la finestra della scelta è ridotta, invece, la riapre.
   */
  onContextMenu(e) {
    const inDuel = this.el.contains(e.target) || e.target.closest?.(".modal-backdrop, .action-menu, .prompt-pop");
    if (!inDuel) return;
    e.preventDefault();
    // Il tocco lungo serve a guardare la carta: non chiude menu e non rifiuta la richiesta come il tasto destro.
    if (performance.now() - (this.lastTouch ?? -1e9) < 2000) return;
    if (document.querySelector(".action-menu")) return this.closeActionMenu();
    // Finestra di scelta ridotta: il tasto destro la riapre invece di rifiutare la richiesta.
    const minimized = [...document.querySelectorAll(".modal-backdrop.minimized:not(.closing)")].at(-1);
    if (minimized) return minimized.classList.remove("minimized");
    const decline = this.prompter.decline;
    if (!decline) return;
    this.prompter.decline = null;
    decline();
  }

  closeActionMenu() {
    this.menu?.remove();
    this.menu = null;
    if (this.menuOff) document.removeEventListener("mousedown", this.menuOff);
    this.menuOff = null;
  }

  /**
   * Mostra una richiesta compatta. Senza `anchor` va nell'angolo in basso a destra del campo;
   * con `anchor` (elemento di una carta) compare accanto alla carta, dal lato con più spazio.
   * Restituisce la funzione che la chiude.
   */
  showPrompt(content, anchor = null) {
    const box = h("div.prompt-pop", content);
    if (!anchor) {
      clear(this.promptDock).append(box);
    } else {
      box.classList.add("floating");
      document.body.append(box);
      const r = rect(anchor);
      const bw = box.offsetWidth;
      const bh = box.offsetHeight;
      const vp = viewportSize();
      const right = r.right + 12 + bw < vp.width - 8;
      const left = right ? r.right + 12 : Math.max(8, r.left - 12 - bw);
      const top = Math.max(8, Math.min(vp.height - bh - 8, r.top + r.height / 2 - bh / 2));
      Object.assign(box.style, { left: left + "px", top: top + "px" });
      box.classList.add(right ? "at-right" : "at-left");
    }
    return () => box.remove();
  }

  /** Finestra con i materiali Xyz di un mostro (informazione pubblica: si vedono anche quelli dell'avversario). */
  showMaterials(k, mats) {
    const [p, , seq] = k.split(":").map(Number);
    const owner = this.board.snapshot?.players[p]?.mzone?.[seq];
    const items = mats.map((code) => {
      const tile = h("div.pile-item", applyRarity(cardFace(code), this.board.rarityOf(code, owner?.owner ?? p)));
      tile.addEventListener("mouseenter", () => this.hover(code));
      return tile;
    });
    openModal({
      title: `Xyz Materials${owner?.code ? ` of ${getCard(owner.code)?.name ?? ""}` : ""} (${mats.length})`,
      className: "wide pile-modal",
      body: [h("div.pile-grid", items)],
      actions: [{ label: "Close", value: null }],
    });
  }

  openPile(p, loc) {
    const snap = this.board.snapshot;
    if (!snap) return;
    const ps = snap.players[p];
    const list = loc === LOC.GRAVE ? ps.grave : loc === LOC.REMOVED ? ps.removed : ps.extra;
    const fdCount = loc === LOC.REMOVED ? list.filter((c) => c && c.position & POS.FACEDOWN).length : 0;
    const title = `${this.names[p]}'s ${loc === LOC.GRAVE ? "GY" : loc === LOC.REMOVED ? "Banishment" : "Extra Deck"}${fdCount ? ` · ${fdCount} face-down` : ""}`;
    const items = list
      .map((info, i) => ({ info, i }))
      .filter(({ info }) => info)
      .reverse()
      .map(({ info, i }) => {
        const visible = this.board.canSee(p, loc, info);
        const actions = this.onPileActions?.(key(p, loc, i)) ?? [];
        const face = cardFace(visible ? info.code : 0, { faceDown: !visible });
        face.dataset.owner = p;
        if (visible) applyRarity(face, this.board.rarityOf(info.code, p));
        // Bandita coperta: senza caratteristiche (non è un mostro né una magia/trappola per gli effetti),
        // nascosta all'avversario; il proprietario la vede, segnata come "Face-down".
        const fd = loc === LOC.REMOVED && info.position & POS.FACEDOWN;
        if (fd) face.classList.add("banished-fd");
        const tile = h("div.pile-item", face, fd && visible ? h("span.fd-badge", { title: "Banished face-down: it has no name, type or stats while face-down, so most effects cannot choose or count it" }, "Face-down") : null, actions.length > 0 && h("div.pile-actions", actions.map((a) =>
                h(
                  "button.btn.small.primary",
                  { onclick: () => { m.close(); a.onClick(); } },
                  a.label,
                  // Più effetti sulla stessa carta: il testo sta sotto la voce, non in un tooltip.
                  /\(\d+\)$/.test(a.label) && a.title ? h("small", a.title) : null
                )
              )));
        if (actions.length) tile.classList.add("has-actions");
        if (actions.some((a) => a.glow === "activate")) tile.classList.add("can-activate");
        tile.addEventListener("mouseenter", () => visible && this.hover(info.code));
        return tile;
      });
    const m = openModal({
      title: `${title} (${list.length})`,
      className: "wide pile-modal",
      body: [items.length ? h("div.pile-grid", items) : h("p.muted", "Empty")],
      actions: [{ label: "Close", value: null }],
    });
  }

  // ---------------------------------------------------------------- registro e chat

  /** Ultima riga del registro (per tornare indietro dopo una summon annullata). */
  logMark() {
    return this.logEl.lastElementChild;
  }

  logRewind(mark) {
    if (mark && !mark.isConnected) return;
    while (this.logEl.lastElementChild && this.logEl.lastElementChild !== mark) this.logEl.lastElementChild.remove();
  }

  /** Parti di una riga del registro come nodi: i nomi delle carte sono cliccabili (mostrano la carta). */
  logParts(parts) {
    return parts.map((p) =>
      typeof p === "string"
        ? p
        : p.code
          ? h("span.log-card", { title: "Show card", onclick: () => this.peekCard(p.code, true) }, cardName(p.code))
          : "a card"
    );
  }

  log(entry) {
    if (!entry) return null;
    const line = h(`div.log-line.${entry.cls || "plain"}${entry.sub ? ".sub" : ""}`, this.logParts(entry.parts ?? [entry.text]));
    this.logEl.append(line);
    while (this.logEl.childElementCount > 400) this.logEl.firstChild.remove();
    if (this.logQuery) this.filterLog();
    this.logEl.scrollTop = this.logEl.scrollHeight;
    return line;
  }

  /** Applica la ricerca del registro: nasconde le righe senza il testo cercato (i turni restano). */
  filterLog() {
    const q = this.logQuery;
    let found = 0;
    for (const line of this.logEl.children) {
      const hit = !!q && line.textContent.toLowerCase().includes(q);
      if (hit) found++;
      line.classList.toggle("log-hit", hit);
      line.hidden = !!q && !hit && !line.classList.contains("turn");
    }
    this.logCount.textContent = q ? `${found} found` : "";
    this.logEl.scrollTop = this.logEl.scrollHeight;
  }

  /** Il Moai dell'avversario spara (messaggio "moai" dei duelli online). */
  opponentMoai() {
    this.stage?.firePet(1);
  }

  addChat(name, text, mine = false) {
    this.chatLog.append(h(`div.chat-line${mine ? ".mine" : ""}`, h("b", name + ": "), text));
    this.chatLog.scrollTop = this.chatLog.scrollHeight;
    if (!mine && this.chatLog.parentElement.hidden) this.chatTab.classList.add("unread");
    if (!mine && !this.drawer.classList.contains("open")) this.setUnread(this.unread + 1);
  }

  // ---------------------------------------------------------------- animazioni

  get speed() {
    // Auto-play del Trainer (minSpeed = 1): la combo va guardata, quindi le animazioni restano almeno a
    // velocità normale anche se il giocatore le ha spente.
    // Spettatore che recupera il duello già giocato: niente animazioni finché non arriva al punto attuale.
    if (this.instant) return 0;
    return Math.max(settings.animSpeed, this.minSpeed ?? 0);
  }

  wait(ms) {
    return this.speed ? sleep(ms / this.speed) : Promise.resolve();
  }

  banner(text, cls = "") {
    if (!this.speed) return Promise.resolve();
    const b = h(`div.banner.${cls || "plain"}`, h("span", text));
    this.overlay.append(b);
    setTimeout(() => b.remove(), 1400 / this.speed);
    return this.wait(cls === "turn" ? 900 : 450);
  }

  async splash(code, label, cls = "", hidden = false, owner = null) {
    if (!this.speed || !code) return;
    const s = h(`div.splash.${cls || "plain"}`, h("div.splash-card", applyRarity(cardFace(hidden ? 0 : code, { faceDown: hidden }), hidden ? null : this.board.rarityOf(code, owner))), h("div.splash-label", label), h("div.splash-name", hidden ? "Face-down monster" : cardName(code)));
    this.overlay.append(s);
    if (!hidden) this.hover(code);
    await this.wait(750);
    s.classList.add("out");
    setTimeout(() => s.remove(), 250);
  }

  rectOf(p, loc, seq) {
    const el = this.board.zoneEl(p, loc, seq);
    return el ? rect(el) : null;
  }

  async fly(from, to, code, faceDown, owner) {
    if (!this.speed || !from || !to) return;
    const ghost = cardFace(faceDown ? 0 : code, { faceDown });
    if (owner != null) ghost.dataset.owner = owner;
    if (!faceDown) applyRarity(ghost, this.board.rarityOf(code, owner));
    ghost.classList.add("fly-ghost");
    const w = 64;
    const host = rect(this.overlay);
    Object.assign(ghost.style, { width: w + "px", left: from.left - host.left + from.width / 2 - w / 2 + "px", top: from.top - host.top + from.height / 2 - (w * 1.46) / 2 + "px" });
    this.overlay.append(ghost);
    const dx = to.left + to.width / 2 - (from.left + from.width / 2);
    const dy = to.top + to.height / 2 - (from.top + from.height / 2);
    const anim = ghost.animate(
      [{ transform: "translate(0,0) scale(1)", opacity: 1 }, { transform: `translate(${dx}px, ${dy}px) scale(1.05)`, opacity: 0.9 }],
      { duration: 320 / this.speed, easing: "cubic-bezier(.2,.8,.2,1)" }
    );
    await anim.finished.catch(() => {});
    ghost.remove();
  }

  async attackLine(attacker, target) {
    if (!this.speed) return;
    const a = this.rectOf(attacker.controller, attacker.location, attacker.sequence);
    const t = target
      ? this.rectOf(target.controller, target.location, target.sequence)
      : rect(this.lpEls[this.board.side(1 - attacker.controller)].el);
    if (!a || !t) return;
    const host = rect(this.overlay);
    const x1 = a.left + a.width / 2 - host.left;
    const y1 = a.top + a.height / 2 - host.top;
    const x2 = t.left + t.width / 2 - host.left;
    const y2 = t.top + t.height / 2 - host.top;
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("class", "attack-svg");
    const line = document.createElementNS(svgNS, "line");
    Object.entries({ x1, y1, x2, y2 }).forEach(([k, v]) => line.setAttribute(k, v));
    line.setAttribute("class", "attack-line");
    const head = document.createElementNS(svgNS, "circle");
    Object.entries({ cx: x2, cy: y2, r: 10 }).forEach(([k, v]) => head.setAttribute(k, v));
    head.setAttribute("class", "attack-head");
    svg.append(line, head);
    this.overlay.append(svg);
    await this.wait(700);
    svg.remove();
  }

  showChainBadge(m) {
    const z = this.board.zoneEl(m.controller, m.location, m.sequence);
    if (!z) return;
    const badge = h("div.chain-badge", m.chain_size);
    badge.dataset.chain = m.chain_size;
    (z.classList.contains("zone") ? z : z.parentElement)?.append(badge);
  }

  clearChainBadges() {
    this.el.querySelectorAll(".chain-badge").forEach((b) => b.remove());
  }

  /**
   * Dopo un ritorno indietro (Back): la catena torna quella dello stato ricostruito. Il core annuncia
   * l'attivazione prima dei costi, quindi senza questo il segnalino di un'attivazione annullata resterebbe.
   */
  syncChain(chain = []) {
    this.clearChainBadges();
    this.chainLinks = [];
    this.resolving = null;
    this.chainCtx.chain = [];
    chain.forEach((c, i) => {
      const link = { code: c.code, controller: c.controller, location: c.location, sequence: c.sequence, chain_size: i + 1 };
      this.chainLinks[i + 1] = { code: c.code, controller: c.controller };
      this.chainCtx.chain.push({ code: c.code, player: c.controller, link: i + 1 });
      this.showChainBadge(link);
    });
  }

  /** Carte rivelate: grandi al centro del campo per poco più di un secondo, come gli effetti in catena. */
  async confirmCards(cards, label = "Revealed") {
    const codes = cards.map((c) => c.code).filter(Boolean);
    if (!this.speed || !codes.length) return;
    const shown = codes.slice(0, 8);
    const owner = cards.find((c) => c.code)?.controller ?? null;
    const row = h("div.reveal-row", shown.map((code) => h("div.splash-card", applyRarity(cardFace(code), this.board.rarityOf(code, owner)))));
    row.style.setProperty("--n", shown.length);
    const s = h(
      "div.splash.reveal",
      row,
      h("div.splash-label", label),
      h("div.splash-name", shown.length === 1 ? cardName(shown[0]) : `${codes.length} cards`)
    );
    this.overlay.append(s);
    this.hover(shown[0]);
    await this.wait(1300 + (shown.length - 1) * 150);
    s.classList.add("out");
    setTimeout(() => s.remove(), 250);
  }

  /**
   * Carte in mano rivelate al giocatore (es. un effetto che guarda la mano dell'avversario e ne fa scegliere
   * una): restano scoperte nelle scelte e nella mano finché la mano non viene rimescolata o cambia.
   */
  trackConfirmed(m) {
    this.confirmed ??= new Set();
    const forget = (p) => [...this.confirmed].filter((k) => k.startsWith(`${p}:`)).forEach((k) => this.confirmed.delete(k));
    if (m.type === MSG.CONFIRM_CARDS && (m.player == null || m.player === this.me)) {
      for (const c of m.cards) if (c.location === LOC.HAND) this.confirmed.add(`${c.controller}:${c.sequence}`);
    }
    if (m.type === MSG.SHUFFLE_HAND) forget(m.player);
    if (m.type === MSG.MOVE && (m.from.location === LOC.HAND || m.to.location === LOC.HAND)) {
      forget(m.from.controller);
      forget(m.to.controller);
    }
    if (m.type === MSG.NEW_TURN) this.confirmed.clear();
  }

  isConfirmed(p, seq) {
    return !!this.confirmed?.has(`${p}:${seq}`);
  }

  /** Carte del Deck guardate da un solo giocatore (es. le prime carte del Deck): l'altro non le vede. */
  hiddenConfirm(m) {
    return m.type === MSG.CONFIRM_CARDS && !this.reveal && m.player != null && m.player !== this.me && m.cards.some((c) => c.location & LOC.DECK);
  }

  canSeeMsg(p, loc, pos) {
    if (this.reveal || p === this.me) return true;
    if (loc === LOC.HAND || loc === LOC.DECK) return false;
    return !(pos & POS.FACEDOWN);
  }

  /** Riproduce un blocco di messaggi del core con animazioni e registro. */
  async playMessages(messages) {
    for (const m of messages) {
      if (m.type === MSG.WIN) {
        if (this.winLogged) continue;
        this.winLogged = true;
      }
      this.trackWinCard(m);
      this.logMessage(m);
      this.trackConfirmed(m);
      this.trackLingering(m);
      this.chainCtx.track(m);
      await this.animate(m);
    }
  }

  /** Codice della carta in una posizione (dall'ultimo stato disegnato): campo, Cimitero, bandite, mano, Extra. 0 se non si conosce. */
  codeAt(p, loc, seq) {
    const ps = this.board.snapshot?.players[p];
    const list = loc & LOC.MZONE ? ps?.mzone : loc & LOC.SZONE ? ps?.szone : loc & LOC.GRAVE ? ps?.grave : loc & LOC.REMOVED ? ps?.removed : loc & LOC.HAND ? ps?.hand : loc & LOC.EXTRA ? ps?.extra : null;
    return list?.[seq]?.code ?? 0;
  }

  /**
   * Registro: le righe durante la risoluzione di un anello della catena stanno sotto "Chain Link N resolves",
   * i bersagli sulla riga dell'attivazione (non si ripetono alla risoluzione).
   */
  logMessage(m) {
    const canSee = (p, loc, pos) => this.canSeeMsg(p, loc, pos);
    const ctx = {
      codeAt: (p, loc, seq) => this.codeAt(p, loc, seq),
      chainCode: (n) => this.chainLinks[n]?.code ?? 0,
      pendulum: !!this.pendulumSummon,
      me: this.me,
      hiddenConfirm: this.hiddenConfirm(m),
    };
    // Bersagli scelti all'attivazione: vanno sulla riga "Chain N: ... activates X".
    if (m.type === MSG.BECOME_TARGET && !this.resolving && this.lastChain?.line.isConnected && m.cards.length) {
      const parts = cardList(m.cards, canSee, ctx);
      this.lastChain.line.append(this.lastChain.targeted ? ", " : " targeting ", ...this.logParts(parts));
      this.lastChain.targeted = true;
      this.logEl.scrollTop = this.logEl.scrollHeight;
      return;
    }
    const entry = describe(m, this.names, canSee, ctx);
    switch (m.type) {
      case MSG.CHAINING:
        this.chainLinks[m.chain_size] = { code: m.code, controller: m.controller };
        break;
      case MSG.CHAIN_SOLVING:
        this.resolving = { link: m.chain_size };
        break;
    }
    if (entry) {
      if (this.resolving && m.type !== MSG.CHAIN_SOLVING && !["turn", "phase"].includes(entry.cls)) entry.sub = true;
      else if (m.type === MSG.BECOME_TARGET || m.type === MSG.CARD_SELECTED) entry.sub = true;
      const line = this.log(entry);
      // Riga dell'ultima attivazione: ci si aggiungono i bersagli che il core comunica subito dopo.
      if (m.type === MSG.CHAINING) this.lastChain = { line, link: m.chain_size, targeted: false };
      else if (m.type !== MSG.BECOME_TARGET) this.lastChain = null;
    }
    // Fine dell'anello: le righe che seguono non sono più della sua risoluzione (che è già descritta riga per riga).
    if (m.type === MSG.CHAIN_SOLVED) this.resolving = null;
    if (m.type === MSG.CHAIN_END) this.chainLinks = [];
  }

  // ---------------------------------------------------------------- effetti persistenti

  trackLingering(m) {
    const ADD = 6;
    const REMOVE = 7;
    if (m.type === MSG.PLAYER_HINT) {
      const desc = String(m.description);
      if (m.player_hint === ADD) this.lingering.push({ player: m.player, desc });
      else if (m.player_hint === REMOVE) {
        const i = this.lingering.findIndex((x) => x.player === m.player && x.desc === desc && x.code == null);
        if (i >= 0) this.lingering.splice(i, 1);
      } else return;
    } else if (m.type === MSG.CARD_HINT) {
      // Solo le carte sul campo: sulle carte in mano il core mette suggerimenti temporanei
      // (es. "aggiunta alla mano dall'effetto in risoluzione"), non effetti persistenti.
      if (!(m.location & LOC.ONFIELD)) return;
      const desc = String(m.description);
      if (m.card_hint === ADD) {
        this.lingering.push({ player: m.controller, desc, code: this.codeAt(m.controller, m.location, m.sequence), location: m.location, sequence: m.sequence });
      } else if (m.card_hint === REMOVE) {
        const i = this.lingering.findIndex((x) => x.code != null && x.desc === desc && x.player === m.controller && x.location === m.location && x.sequence === m.sequence);
        if (i >= 0) this.lingering.splice(i, 1);
      } else return;
    } else if (m.type === MSG.MOVE && m.from.location & LOC.ONFIELD && m.from.location !== m.to.location) {
      // La carta lascia il campo: i suoi effetti persistenti mostrati sulla carta finiscono.
      const before = this.lingering.length;
      this.lingering = this.lingering.filter((x) => !(x.code != null && x.player === m.from.controller && x.location === m.from.location && x.sequence === m.from.sequence));
      if (this.lingering.length === before) return;
    } else return;
    this.paintLingering();
  }

  paintLingering() {
    for (let p = 0; p < 2; p++) {
      const ui = this.lpEls[this.board.side(p)].effects;
      const n = this.lingering.filter((x) => x.player === p).length;
      ui.hidden = !n;
      ui.lastChild.textContent = n || "";
    }
    this.floatEffects.hidden = !this.lingering.length;
    this.floatEffects.lastChild.textContent = this.lingering.length || "";
    if (this.lingeringModal) this.fillLingering(this.lingeringModal.body);
  }

  fillLingering(body) {
    const section = (p) => {
      const items = this.lingering.filter((x) => x.player === p);
      return h(
        "section.lingering-sec",
        h("h4", p === this.me ? "Your side" : `${this.names[p]}'s side`),
        items.length
          ? items.map((x) =>
              h(
                "div.lingering-row",
                x.code ? h("div.lingering-card", { onmouseenter: () => this.hover(x.code), onclick: () => this.peekCard(x.code, true) }, cardFace(x.code)) : h("div.lingering-icon", h("span.icon", "auto_awesome")),
                h("div", x.code ? h("b", cardName(x.code)) : null, h("div", descString(BigInt(x.desc)) || "Effect active"))
              )
            )
          : h("p.muted.small", "No lingering effects.")
      );
    };
    clear(body).append(h("p.muted.small", "Effects that keep applying for the rest of the turn or the Duel (like restrictions on Special Summons)."), section(this.me), section(1 - this.me));
  }

  showLingering() {
    this.lingeringModal?.close();
    const m = openModal({ title: "Lingering effects", className: "lingering", body: [], actions: [{ label: "Close", value: null, primary: true }] });
    this.fillLingering(m.body);
    this.lingeringModal = m;
    m.result.then(() => this.lingeringModal === m && (this.lingeringModal = null));
  }

  /** Pulsante Surrender: nascosto quando una carta toglie la resa al giocatore. */
  setSurrender(allowed) {
    if (this.surrenderBtn) this.surrenderBtn.hidden = !allowed;
  }

  async animate(m) {
    switch (m.type) {
      case MSG.HINT:
        if (m.hint_type === HINT.SELECTMSG && m.player === this.me) this.selectHint = m.hint;
        if (m.hint_type === HINT.SELECTMSG && this.reveal) this.selectHint = m.hint;
        if (m.hint_type === HINT.MESSAGE && (m.player === this.me || this.reveal)) await this.banner(descString(m.hint), "hint");
        if (m.hint_type === HINT.OPSELECTED && m.player === this.me) await this.banner(descString(m.hint), "hint");
        // Nome di carta dichiarato: lo si mostra come una carta rivelata.
        if (m.hint_type === HINT.CODE) await this.confirmCards([{ code: Number(m.hint) }], "Declared");
        return;
      case MSG.NEW_TURN:
        this.resetChainMode();
        this.setTurn(this.turn = (this.turn ?? 0) + 1, m.player, 0);
        this.turnPlayer = m.player;
        return this.banner(m.player === this.me ? "YOUR TURN" : "OPPONENT'S TURN", "turn");
      case MSG.NEW_PHASE:
        this.setTurn(this.turn, this.turnPlayer, m.phase);
        return this.banner(PHASE_NAMES[m.phase] ?? "", "phase");
      case MSG.DRAW: {
        const from = this.rectOf(m.player, LOC.DECK, 0);
        const to = rect(this.board.handEl(m.player));
        for (const d of m.drawn) {
          await this.fly(from, to, d.code, !(this.reveal || m.player === this.me), m.player);
        }
        return;
      }
      case MSG.MOVE: {
        const { from, to } = m;
        if (from.location === 0 || to.location === 0) return;
        if (from.location & LOC.OVERLAY && to.location & LOC.OVERLAY) return;
        const visible = this.canSeeMsg(to.controller, to.location, to.position) || this.canSeeMsg(from.controller, from.location, from.position);
        await this.fly(this.rectOf(from.controller, from.location, from.sequence), this.rectOf(to.controller, to.location, to.sequence), m.card, !visible, from.controller);
        if (to.location === LOC.GRAVE && from.location & LOC.ONFIELD) this.board.flash(from.controller, from.location, from.sequence, "flash-destroy", 500);
        return;
      }
      case MSG.SUMMONING:
        return this.splash(m.code, "Normal Summon", "summon", false, m.controller);
      case MSG.SPSUMMONING:
        // Coperto: all'avversario non si dice quale mostro è.
        return this.splash(m.code, this.pendulumSummon ? "Pendulum Summon" : "Special Summon", "spsummon", !this.canSeeMsg(m.controller, m.location, m.position), m.controller);
      case MSG.SPSUMMONED:
        this.pendulumSummon = false; // fine della Pendulum Summon (vedi DuelSession)
        return;
      case MSG.FLIPSUMMONING:
        return this.splash(m.code, "Flip Summon", "summon", false, m.controller);
      case MSG.CHAINING:
        this.showChainBadge(m);
        return this.splash(m.code, `Chain ${m.chain_size}`, "chain", false, this.board.ownerOf(m));
      case MSG.CHAIN_END:
        this.clearChainBadges();
        return;
      case MSG.CHAIN_SOLVING:
        this.el.querySelectorAll(`.chain-badge[data-chain="${m.chain_size}"]`).forEach((b) => b.classList.add("solving"));
        return this.wait(250);
      case MSG.CHAIN_SOLVED:
        this.el.querySelectorAll(`.chain-badge[data-chain="${m.chain_size}"]`).forEach((b) => b.remove());
        return;
      case MSG.CHAIN_NEGATED:
      case MSG.CHAIN_DISABLED:
        return this.banner("Negated!", "warn");
      case MSG.DAMAGE:
      case MSG.PAY_LPCOST:
        this.setLP(m.player, Math.max(0, this.lp[m.player] - m.amount));
        if (m.type === MSG.DAMAGE) this.el.classList.add("shake");
        setTimeout(() => this.el.classList.remove("shake"), 400);
        return this.wait(450);
      case MSG.RECOVER:
        this.setLP(m.player, this.lp[m.player] + m.amount);
        return this.wait(400);
      case MSG.LPUPDATE:
        this.setLP(m.player, m.lp);
        return;
      case MSG.ATTACK:
        return this.attackLine(m.card, m.target);
      case MSG.BECOME_TARGET:
        for (const c of m.cards) this.board.flash(c.controller, c.location, c.sequence, "flash-target", 1200);
        return this.wait(350);
      case MSG.CARD_SELECTED:
      case MSG.RANDOM_SELECTED:
        for (const c of m.cards) this.board.flash(c.controller, c.location, c.sequence, "flash-target", 900);
        return this.wait(250);
      case MSG.CONFIRM_CARDS:
        return this.hiddenConfirm(m) ? undefined : this.confirmCards(m.cards);
      case MSG.CONFIRM_DECKTOP:
        return this.confirmCards(m.cards, "Top of the Deck");
      case MSG.CONFIRM_EXTRATOP:
        return this.confirmCards(m.cards, "Revealed from the Extra Deck");
      case MSG.TOSS_COIN:
        return this.banner(`Coin toss: ${m.results.map((r) => (r ? "Heads" : "Tails")).join(", ")}`, "hint");
      case MSG.TOSS_DICE:
        return this.banner(`Die roll: ${m.results.join(", ")}`, "hint");
      case MSG.SHUFFLE_HAND:
        this.board.handEl(m.player).classList.add("shuffle");
        setTimeout(() => this.board.handEl(m.player).classList.remove("shuffle"), 400);
        return this.wait(200);
      case MSG.SHUFFLE_DECK:
        this.board.flash(m.player, LOC.DECK, 0, "flash-shuffle", 500);
        return;
      case MSG.SHUFFLE_SET_CARD:
        for (const c of m.cards) this.board.flash(c.from.controller, c.from.location, c.from.sequence, "flash-shuffle", 500);
        return this.wait(300);
      case MSG.CARD_HINT:
        return;
      default:
        return;
    }
  }

  render(snapshot) {
    this.stage?.wake(); // una mossa: il campo 3D torna a piena velocità
    this.board.render(snapshot);
    this.syncPiles(snapshot);
    this.turn = snapshot.turn;
    this.turnPlayer = snapshot.turnPlayer;
    this.setTurn(snapshot.turn, snapshot.turnPlayer, snapshot.phase);
    for (let p = 0; p < 2; p++) if (this.lp[p] !== snapshot.players[p].lp) this.setLP(p, snapshot.players[p].lp, false);
  }

  /**
   * Ultima carta che ha agito (attivazione, risoluzione, Duel.Hint(HINT_CARD)): una vittoria per effetto con un codice
   * personalizzato prende il testo di questa carta, non del codice, così due giocatori possono usare lo stesso codice.
   */
  trackWinCard(m) {
    if (m.type === MSG.CHAINING) this.winCard = m.code;
    else if (m.type === MSG.CHAIN_SOLVING) this.winCard = this.chainLinks[m.chain_size]?.code ?? this.winCard;
    else if (m.type === MSG.HINT && m.hint_type === HINT.CARD) this.winCard = Number(m.hint);
    // finita la catena o cambiata la fase, la carta non è più quella che agisce
    else if (m.type === MSG.CHAIN_END || m.type === MSG.NEW_PHASE) this.winCard = null;
  }

  /** Testo sotto VICTORY/DEFEAT: quello della carta personalizzata che ha vinto, o quello ufficiale del codice. */
  victoryText(reason) {
    if (reason == null) return "";
    const official = victoryString(reason);
    // 0-4: LP, Deck, tempo, resa, connessione; gli effetti partono da 0x10
    const c = reason >= 0x10 && this.winCard ? getCard(this.winCard) : null;
    if (c?.custom && (c.victory?.trim() || !official)) return c.victory?.trim() || `Victory by the effect of "${c.name}"`;
    return official;
  }

  /** panel: riquadro in più sotto il risultato (es. le sfide avanzate, ui/rarity.js). */
  showResult({ winner, reason, text, sub: extra, panel = null }) {
    this.loading.close(); // duello finito prima di cominciare (es. collegamento perso durante il caricamento)
    const won = winner === this.me;
    const draw = winner === 2 || winner == null;
    const title = text ?? (draw ? "DRAW" : won ? "VICTORY" : "DEFEAT");
    const sub = extra || this.victoryText(reason);
    // Un clic in qualsiasi punto della schermata del risultato esce dal duello (i pulsanti sopra fanno il loro).
    this.overlay.append(
      h(
        `div.result.${draw ? "draw" : won ? "win" : "lose"}`,
        { title: "Click to leave", onclick: () => this.opts.onLeave?.() },
        h(`div.result-title${title.length > 11 ? ".long" : ""}`, title),
        sub && h("div.result-sub", sub),
        panel,
        h("div.result-leave", "Click anywhere to leave")
      )
    );
    this.showFieldToggle();
  }

  /**
   * In alto a destra, a duello finito: "View the field" nasconde la schermata del risultato per guardare il campo
   * com'era alla fine (le carte si possono ancora cliccare); il pulsante diventa "Show the result" e la fa riapparire.
   */
  showFieldToggle() {
    this.el.classList.remove("viewing-field");
    if (!this.fieldToggle) {
      this.fieldToggle = h("button.btn.field-toggle", {
        onclick: (e) => {
          e.stopPropagation();
          this.el.classList.toggle("viewing-field");
          this.paintFieldToggle();
        },
      });
      this.main.append(this.fieldToggle);
    }
    this.paintFieldToggle();
  }

  paintFieldToggle() {
    const viewing = this.el.classList.contains("viewing-field");
    this.fieldToggle.replaceChildren(h("span.icon", { "aria-hidden": "true" }, viewing ? "emoji_events" : "visibility"), viewing ? " Show the result" : " View the field");
  }

  destroy() {
    document.body.classList.remove("peek-beside");
    this.destroyed = true;
    document.documentElement.classList.remove("foil-lite");
    this.stage?.dispose();
    document.removeEventListener("contextmenu", this.contextHandler);
    for (const ev of ["pointerdown", "pointerup", "pointermove"]) document.removeEventListener(ev, this.buttonsHandler, true);
    window.removeEventListener("blur", this.releaseHandler);
    this.prompter.abort();
    this.closeActionMenu();
    this.lingeringModal?.close();
    this.trainerObserver?.disconnect();
    this.popupObs?.disconnect();
    this.popupClassObs?.disconnect();
    this.floatObs?.disconnect();
    document.documentElement.style.removeProperty("--float-h");
    this.floatBar.remove();
    this.peekEl?.remove();
    clearTimeout(this.peekTimer);
    document.removeEventListener("pointerdown", this.peekDown, true);
    document.removeEventListener("pointerup", this.peekUp, true);
    document.removeEventListener("pointercancel", this.peekUp, true);
    document.removeEventListener("click", this.peekClick, true);
    document.removeEventListener("keydown", this.peekKey);
    document.removeEventListener("click", this.closeMenus);
    // Finestre del duello rimaste aperte (anche ridotte): non devono restare né ricomparire dopo l'uscita.
    this.modalObserver.disconnect();
    for (const b of this.modals) b.remove();
    this.el.remove();
  }
}

export { getCard };
