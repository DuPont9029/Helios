// Tavolo del draft (ispirato a draftmancer): il pacchetto sullo schermo con l'animazione di apertura secondo la
// rarità, timer, coda dei pacchetti in attesa, giro del tavolo e binder privato (Main / Extra, per bundle).
// Contro i bot (DraftTable) o online con altri giocatori (NetDraft, vedi draft-online.js); finito il draft si passa al
// mazzo (draft-deck.js).
import { isMobile } from "./mobile.js";
import { h, clear, icon, scrollText } from "./dom.js";
import { openModal, toast, confirmModal } from "./modal.js";
import { cardFace, frameClass } from "./card.js";
import { getCard, isExtraDeckCard } from "../data/db.js";
import { openCardChooser, openDeckViewer } from "./editor.js";
import { artUrl } from "../data/settings.js";
import { createDetailPanel } from "./detail.js";
import { settings } from "../data/settings.js";
import { PACK_SIZE, rarityOf, rarityRank, loadFormats, draftFormat, modeOf, modeSettings, deckLimits } from "../draft/format.js";
import { formatErrors, readiness, poolNeed } from "../draft/packs.js";
import { DraftTable, DEFAULT_TIMER, botDeck, poolCards } from "../draft/table.js";
import { SnakeTable, WinstonTable, GridTable, sealedTable, DEFAULT_TURN, DEFAULT_PILE } from "../draft/turns.js";
import { newRun, storeRun } from "../draft/runs.js";
import { poolView } from "./draft-pool.js";

const DRAG = "text/x-draft-pick";
export const BOT_NAMES = ["Ishizu", "Rex", "Weevil", "Mako", "Keith", "Pegasus", "Bonz", "Mai", "Espa", "Odion", "Panik", "Arkana", "Rafael", "Valon"];

/**
 * Configurazione del draft: formato, bot, timer, partite. online: draft con altri giocatori (l'host sceglie anche
 * se i pool restano segreti), che poi apre la stanza (draft-online.js).
 */
export function openBotDraftSetup(app, { online = false } = {}) {
  const title = online ? "Host a draft" : "Draft vs bots";
  // Online per ora solo l'Helios Bundle Draft (le altre modalità arrivano nella fase 2).
  const ready = loadFormats().filter((f) => (!online || modeOf(f.mode).online) && !formatErrors(f).length && !readiness(f).length);
  if (!ready.length) {
    return openModal({
      title,
      body: [h("p", online ? "You need a Helios Bundle Draft format that is ready (online drafts of the other modes are coming soon): create one in Limited formats." : "You need a draft format that is ready: create one in Limited formats.")],
      actions: [{ label: "OK", primary: true, value: true }],
    });
  }
  const sizeOf = (f) => (f.mode === "bundle" ? `${f.bundles.length} bundles · ${f.singles.length} singles` : `${modeOf(f.mode).name} · ${f.singles.length} cards`);
  const fmt = h("select.select", ready.map((f) => h("option", { value: f.id }, `${f.name} (${sizeOf(f)})`)));
  fmt.value = ready.some((f) => f.id === settings.lastDraftFormat) ? settings.lastDraftFormat : ready[0].id;
  const bots = h("input.input", { type: "number", min: online ? 0 : 1, max: 11, value: online ? settings.lastOnlineBots ?? 0 : settings.lastDraftBots ?? 7 });
  const botsField = h("label.field", h("span", online ? "Bots (also in the room)" : "Bots at the table"), bots);
  const pool = h(
    "select.select",
    h("option", { value: "open" }, "Open pool: after the draft everyone sees every pool (not the decks)"),
    h("option", { value: "closed" }, "Closed pool: what everyone drafted stays secret")
  );
  pool.value = settings.lastDraftPool ?? "open";
  // Timer di ogni round (bundle): con il pacchetto pieno e con l'ultimo oggetto (in mezzo si accorcia piano piano).
  const saved = Array.isArray(settings.lastDraftTimers) ? settings.lastDraftTimers : [];
  const tIn = (r, k, min) => h("input.input", { type: "number", min, max: 600, value: saved[r]?.[k] ?? DEFAULT_TIMER[k] });
  const timers = [0, 1].map((r) => ({ start: tIn(r, "start", 5), end: tIn(r, "end", 3) }));
  // Modalità a turni: un timer per turno (Winston: per pila).
  const turnIn = h("input.input", { type: "number", min: 5, max: 600 });
  const bestOf = h("input.input", { type: "number", min: 1, max: 9, step: 2, value: settings.lastDraftBestOf ?? 3 });
  const timerBox = h("div");
  const noteEl = h("p.muted.small");
  const current = () => ready.find((x) => x.id === fmt.value);
  let shownMode = null;
  // La parte dei timer e il numero dei bot cambiano con la modalità del formato scelto.
  function renderMode() {
    const f = current();
    const mode = f.mode;
    const changedMode = shownMode !== mode;
    shownMode = mode;
    const [minP, maxP] = modeOf(mode).players;
    const two = maxP === 2;
    bots.min = online ? 0 : Math.max(1, minP - 1);
    bots.max = maxP - 1;
    bots.disabled = two && !online;
    if (two && !online) bots.value = 1;
    const st = modeSettings(f);
    const need = (seats) => poolNeed(f, seats);
    noteEl.textContent = mode === "bundle" ? "" : `${modeOf(mode).sub}. Pool: ${f.singles.length} cards${need(2) ? `, ${need(Math.max(minP, (+bots.value || 0) + 1))} needed at this table` : ""}. Deck: Main ${st.minMain}+, Extra max ${st.maxExtra}.`;
    if (mode === "bundle")
      return clear(timerBox).append(
        h("div.ds-timers", h("span.ds-timers-title", "Pick timer (seconds)"), h("span.muted.small", "Full pack"), h("span.muted.small", "Last pick"), h("span", "Round 1 · bundles"), timers[0].start, timers[0].end, h("span", "Round 2 · cards"), timers[1].start, timers[1].end)
      );
    if (mode === "cube")
      return clear(timerBox).append(h("div.ds-timers", h("span.ds-timers-title", "Pick timer (seconds)"), h("span.muted.small", "Full pack"), h("span.muted.small", "Last pick"), h("span", "Every round"), timers[1].start, timers[1].end));
    if (mode === "sealed") return clear(timerBox);
    if (changedMode) turnIn.value = (mode === "winston" ? settings.lastPileTimer : settings.lastTurnTimer) ?? (mode === "winston" ? DEFAULT_PILE : DEFAULT_TURN);
    clear(timerBox).append(h("div.ds-grid", h("label.field", h("span", mode === "winston" ? "Timer for each pile (seconds)" : "Turn timer (seconds)"), turnIn)));
  }
  fmt.onchange = renderMode;
  bots.oninput = renderMode;
  renderMode();
  openModal({
    title,
    className: "wide",
    body: [
      h(
        "p.muted.small",
        online
          ? "You open a room with a code: your friends join with it, then you start the draft. Bots can fill the empty seats (they run on your computer)."
          : "You draft at a table of bots, build your deck from your pool, then play best-of matches against the bots with the CPU."
      ),
      // Impostazioni in righe allineate; i timer in una tabellina (round × pacchetto pieno / ultima scelta).
      h(
        "div.ds-grid",
        h("label.field.ds-wide", h("span", "Draft format"), fmt),
        botsField,
        h("label.field", h("span", "Matches: best of"), bestOf),
        online ? h("label.field.ds-wide", h("span", "Pools"), pool) : null
      ),
      noteEl,
      timerBox,
    ],
    actions: [
      { label: "Cancel", value: null },
      {
        label: online ? "Open the room" : "Start the draft",
        primary: true,
        onClick: (close) => {
          // Al tavolo va la versione attuale del formato (senza le precedenti), con la sua impronta per le statistiche.
          const f = draftFormat(current());
          const mode = f.mode;
          const [minP, maxP] = modeOf(mode).players;
          const n = Math.max(online ? 0 : minP - 1, Math.min(maxP - 1, Math.round(+bots.value) || (online ? 0 : Math.min(7, maxP - 1))));
          const t = timers.map((x) => {
            const start = Math.max(5, +x.start.value || DEFAULT_TIMER.start);
            return { start, end: Math.max(3, Math.min(start, +x.end.value || DEFAULT_TIMER.end)) };
          });
          const turn = Math.max(5, Math.min(600, Math.round(+turnIn.value) || DEFAULT_TURN));
          const bo = Math.max(1, Math.round(+bestOf.value) || 3) | 1;
          // Il pool deve bastare per tutti i posti (ogni carta esce una volta sola).
          const need = poolNeed(f, n + 1);
          if (need > f.singles.length) {
            toast(`${f.name} has ${f.singles.length} cards: ${n + 1} players need ${need}`, { kind: "error" });
            return;
          }
          settings.lastDraftFormat = f.id;
          if (online) {
            settings.lastOnlineBots = n;
            settings.lastDraftPool = pool.value;
          } else settings.lastDraftBots = n;
          if (mode === "bundle" || mode === "cube") settings.lastDraftTimers = mode === "cube" ? [saved[0] ?? DEFAULT_TIMER, t[1]] : t;
          else if (mode === "winston") settings.lastPileTimer = turn;
          else if (mode !== "sealed") settings.lastTurnTimer = turn;
          settings.lastDraftBestOf = bo;
          close();
          if (online) return import("./draft-online.js").then((m) => m.hostDraft(app, { format: f, timers: t, bestOf: bo, bots: n, pool: pool.value }));
          const names = [...BOT_NAMES].sort(() => Math.random() - 0.5);
          const seats = [{ name: settings.name, bot: false }, ...Array.from({ length: n }, (_, i) => ({ name: `${names[i % names.length]} (bot)`, bot: true }))];
          startLocalDraft(app, f, seats, { timers: t, turn, bestOf: bo });
        },
      },
    ],
  });
}

/** Draft contro i bot: il tavolo della modalità del formato (vedi table.js e turns.js). */
async function startLocalDraft(app, f, seats, { timers, turn, bestOf }) {
  try {
    if (f.mode === "bundle") return showDraftTable(app, new DraftTable(f, seats, { timers }), { me: 0, bestOf });
    if (f.mode === "cube") return showDraftTable(app, new DraftTable(f, seats, { timers: [timers[1]] }), { me: 0, bestOf });
    if (f.mode === "rochester" || f.mode === "rotisserie") return showDraftTable(app, new SnakeTable(f, seats, { turnTime: turn }), { me: 0, bestOf });
    const duo = await import("./draft-duo.js");
    if (f.mode === "sealed") return duo.showSealed(app, sealedTable(f, seats), { me: 0, bestOf });
    if (f.mode === "winston") return duo.showDuoTable(app, new WinstonTable(f, seats, { turnTime: turn }), { me: 0, bestOf });
    if (f.mode === "grid") return duo.showDuoTable(app, new GridTable(f, seats, { turnTime: turn }), { me: 0, bestOf });
  } catch (e) {
    console.error("Draft start:", e);
    toast(`The draft could not start: ${e?.message ?? e}`, { kind: "error" });
  }
}

/** Fine del draft: salva il run (pool di tutti i posti, mazzi dei bot) e apre il deck builder. */
export async function saveFinishedDraft(app, table, { me = 0, bestOf = 3, side = null } = {}) {
  let run = null;
  try {
    const botDecks = table.seats.map((s) => (s.bot ? botDeck(s.binder, deckLimits(table.format)) : null));
    run = storeRun(newRun(table, { me, bestOf, botDecks, side }));
    // Statistiche globali del cube: le mie scelte (pubbliche, senza nomi).
    import("../net/cube-stats.js").then((m) => m.shareRunStats(run));
    toast("Draft complete: build your deck");
    const { showDraftDeck, editDraftDeck } = await import("./draft-deck.js");
    await editDraftDeck(run);
    showDraftDeck(app, run.id);
  } catch (e) {
    await finishFailed(app, e, run);
  }
}

/** Fine del draft andata storta: si mostra l'errore e si apre il draft salvato (o la pagina Limited). */
export async function finishFailed(app, e, run) {
  console.error("Draft finish:", e);
  const { alertModal } = await import("./modal.js");
  await alertModal("Draft complete, but something went wrong", `${e?.message ?? e}${run ? "\n\nYour draft was saved: you can build your deck from the Limited page." : "\n\nThe draft could not be saved."}`);
  try {
    if (run) {
      const { showDraftDeck } = await import("./draft-deck.js");
      return showDraftDeck(app, run.id);
    }
  } catch (e2) {
    console.error("Draft page:", e2);
  }
  const { showDraft } = await import("./draft-editor.js");
  showDraft(app);
}

/**
 * Schermata del tavolo. Al termine del draft salva il run e apre il mazzo. online: { onDone(), onLeave() } per il
 * draft con altri giocatori (table è un NetDraft: posti fantasma, rientri, annullamento).
 */
export function showDraftTable(app, table, { me = 0, bestOf = 3, online = null } = {}) {
  const root = clear(app.root);
  const f = table.format;
  const seat = table.seats[me];
  const detail = createDetailPanel();
  // Binder: il mazzo che si costruisce durante il draft (scheda Deck o Side, vedi poolView); il Side resta sul tavolo
  // (table.trackedSide) e a fine draft il deck builder si apre con questo mazzo.
  const poolState = { tab: "deck", grouped: false, side: (table.trackedSide ??= []) };
  let shownPack = null; // id del pacchetto mostrato (per l'animazione di apertura solo all'arrivo)

  const head = h("div.dt-head");
  const ring = h("div.dt-ring");
  const packEl = h("div.dt-pack");
  const binderEl = h("div.dt-binder");
  const timerEl = h("div.dt-timer");
  const pickBtn = h("button.btn.primary.dt-pick", { onclick: () => seat.selected && table.pick(me, seat.selected) }, icon("check"), " Pick");

  const rarity = (id) => rarityOf(f, id);
  const tierOf = (id) => {
    const r = rarityRank(f, id);
    return f.rarities.length > 1 ? Math.max(0, r) / (f.rarities.length - 1) : 0;
  };

  // Modalità del tavolo: bundle e cube (pacchetti che girano), Rochester e Rotisserie (a turni, a serpentina).
  const snake = table instanceof SnakeTable;
  const rotisserie = snake && !table.rochester;
  const rounds = table.rounds ?? 2;
  const size = table.packSize ?? PACK_SIZE;
  const pickedBy = (s) => s.picks.reduce((a, b) => a + b, 0);

  function subtitle(round) {
    if (f.mode === "bundle") return [round === 1 ? "Round 1 · Bundles · passing left" : "Round 2 · Singles · passing right", icon(round === 1 ? "arrow_back" : "arrow_forward")];
    if (f.mode === "cube") return [`Round ${round} · passing ${round % 2 ? "left" : "right"}`, icon(round % 2 ? "arrow_back" : "arrow_forward")];
    const turn = table.seats[table.turn];
    const who = table.done ? "" : turn ? ` · ${table.turn === me ? "your pick" : `${turn.name} is picking`}` : "";
    if (rotisserie) return [`Whole pool face-up · snake order${who}`];
    return [`Round ${round} · pack ${table.packNo + 1}/${table.packs.length} · snake order${who}`];
  }

  function renderHead() {
    const round = table.round;
    const pack = seat.queue[0];
    const pick = Math.min(size, seat.picks[round - 1] + 1);
    const progress = rotisserie
      ? h("div.dt-progress", h("span.muted.small", "Picks"), h("b", `${seat.picks[0]}/${table.quota}`), h("span.muted.small", `· ${table.board?.items.length ?? 0} cards left`))
      : snake
        ? h("div.dt-progress", h("span.muted.small", "Picks"), h("b", `${pickedBy(seat)}`), h("span.muted.small", `· Round ${round}/${rounds}`))
        : h("div.dt-progress", h("span.muted.small", "Pick"), h("b", `${pack ? pick : seat.picks[round - 1]}/${size}`), h("span.muted.small", `· Round ${round}/${rounds}`));
    clear(head).append(
      ...[
        h("button.btn.ghost.round.page-back", { title: "Leave the draft", onclick: leave }, icon("chevron_left")),
        h("div.dt-title", h("b", f.name), h("span.muted.small", ...subtitle(round))),
        progress,
        !snake && seat.queue.length > 1 ? h("span.dt-queue", { title: "Packs waiting for you" }, icon("layers"), ` +${seat.queue.length - 1}`) : null,
        timerEl,
        rotisserie ? null : pickBtn,
      ].filter(Boolean)
    );
  }

  function renderRing() {
    const dir = table.round % 2 ? 1 : -1;
    const total = table.totalPicks ?? null;
    clear(ring).append(
      ...table.seats.map((s, i) =>
        h(
          // Rochester e Rotisserie: le scelte sono pubbliche, un clic su un posto le mostra.
          `${snake ? "button" : "div"}.dt-seat${i === me ? ".me" : ""}${s.bot ? ".bot" : ""}${s.ghost ? ".ghost" : ""}${snake && table.turn === i ? ".turn" : ""}`,
          {
            title: s.ghost ? `${s.name} left: the seat is played by the timer until they come back` : snake ? `${s.name}: click to see the picks` : `${s.name}: ${s.queue.length} pack(s) waiting`,
            onclick: snake ? () => showPicks(i) : null,
          },
          s.ghost ? icon("wifi_off") : null,
          snake && table.turn === i ? icon("touch_app") : null,
          h("span.dt-seat-name", s.name),
          snake ? null : h("span.dt-seat-packs", Array.from({ length: Math.min(5, s.queue.length) }, () => h("i"))),
          h("span.muted.small", total ? `${pickedBy(s)}/${total}` : `${pickedBy(s)}`)
        )
      ),
      snake
        ? h("span.dt-ring-dir.muted.small", icon("swap_horiz"), " Snake order: the last seat picks twice, then the order goes back")
        : h("span.dt-ring-dir.muted.small", icon(dir === 1 ? "east" : "west"), dir === 1 ? " Packs go to the next seat" : " Packs go to the previous seat")
    );
  }

  // Scelte pubbliche di un posto (Rochester, Rotisserie) nella schermata del deck builder.
  function showPicks(i) {
    const s = table.seats[i];
    const { main, extra } = poolCards(s.binder);
    openDeckViewer({ main, extra, title: `${s.name} · picks`, subtitle: `${s.binder.length} picks, public in ${modeOf(f.mode).name}` });
  }

  function itemEl(x, i, reveal) {
    const r = rarity(x.rarity);
    const tier = tierOf(x.rarity);
    const sel = seat.selected === x.uid;
    const codes = [...x.main, ...x.extra];
    const el = h(
      `button.dt-item${x.round === 1 ? ".bundle" : ".single"}${sel ? ".selected" : ""}${reveal ? ".reveal" : ""}${tier >= 0.75 && r ? ".top" : ""}`,
      {
        // Bundle: l'artwork della copertina è lo sfondo di tutto il riquadro (sfocato fuori dalla finestra della copertina).
        style: `--rc: ${r?.color ?? "#5b6070"}; --tier: ${tier}; --d: ${i * 70}ms${x.round === 1 && coverOf(x) ? `; --art: url("${artUrl(coverOf(x))}")` : ""}`,
        draggable: true,
        dataset: { uid: x.uid },
        onclick: () => table.select(me, x.uid),
        ondblclick: () => table.pick(me, x.uid),
        // Trascinato nel binder: è la scelta confermata.
        ondragstart: (e) => {
          e.dataTransfer.setData(DRAG, x.uid);
          e.dataTransfer.effectAllowed = "move";
          table.select(me, x.uid);
          showBinder();
          binderEl.classList.add("drop-ready");
        },
        ondragend: () => binderEl.classList.remove("drop-ready", "drop"),
      },
      x.round === 1
        ? [
            // Nome lungo: scorre con il mouse sopra (scrollText).
            h("div.dt-item-head", h("b", scrollText(x.label)), r ? h("span.rarity-chip", r.name) : null),
            bundleCover(x),
            bundleStrips(x),
          ]
        : [cardFace(codes[0]), r ? h("span.rarity-chip.dt-single-rarity", r.name) : null]
    );
    return el;
  }

  // Bundle: copertina (l'artwork della prima carta del bundle, come per i mazzi) e una striscia per carta.
  const coverOf = (x) => (x.cover && getCard(x.cover) ? x.cover : [...x.main, ...x.extra].find((c) => getCard(c)));
  function bundleCover(x) {
    return h("div.dt-cover", h("span.dt-cover-count", `Main ${x.main.length} · Extra ${x.extra.length}`));
  }

  function bundleStrips(x) {
    const strip = ([code, n]) =>
      h(
        `div.dt-strip.${frameClass(getCard(code))}`,
        { dataset: { code }, title: getCard(code)?.name ?? "" },
        h("img.dt-strip-art", { src: artUrl(code), alt: "", loading: "lazy", draggable: false, onerror: (e) => (e.target.style.visibility = "hidden") }),
        h("span.dt-strip-name", getCard(code)?.name ?? `#${code}`),
        n > 1 ? h("b.dt-strip-n", `×${n}`) : null
      );
    const stacks = (codes) => {
      const m = new Map();
      for (const c of codes) m.set(c, (m.get(c) ?? 0) + 1);
      return [...m];
    };
    const main = stacks(x.main);
    const extra = stacks(x.extra);
    // Altezza delle strisce secondo le carte del bundle: grandi nei bundle piccoli, più fitte in quelli grandi.
    const rows = Math.max(6, main.length + extra.length + (extra.length && main.length ? 0.5 : 0));
    const el = h(
      "div.dt-strips",
      { style: `--n: ${rows}` },
      ...main.map(strip),
      ...(extra.length && main.length ? [h("div.dt-strip-sep")] : []),
      ...extra.map(strip)
    );
    // Nessuna barra di scorrimento: la lista scorre da sola (vedi autoScroll) o con la rotella.
    el.addEventListener("wheel", (e) => {
      if (el.scrollHeight <= el.clientHeight) return;
      e.preventDefault();
      el.scrollTop += e.deltaY;
    }, { passive: false });
    return el;
  }

  let packKey = "";
  let chooser = null; // scelta dal pool del Rotisserie aperta
  function renderPack() {
    if (rotisserie) return renderPool();
    // Rochester: il pacchetto sul tavolo si vede anche quando sceglie un altro (in sola lettura).
    const pack = seat.queue[0] ?? (snake && !table.done ? table.board : null);
    const mine = !!seat.queue[0];
    pickBtn.disabled = !seat.selected;
    // Lo stesso pacchetto con la stessa selezione non si ridisegna (le scelte degli altri posti arrivano di
    // continuo): lo scorrimento delle liste dei bundle resta dov'è.
    const key = pack ? `${pack.id}:${pack.items.length}:${seat.selected}:${mine}` : `wait:${table.round}:${seat.picks.join()}:${table.done}`;
    if (key === packKey) return;
    packKey = key;
    if (!pack) {
      shownPack = null;
      const waitingRound = seat.picks[table.round - 1] >= size;
      clear(packEl).append(
        h(
          "div.dt-wait",
          icon("hourglass_top"),
          h("b", table.done ? "Draft complete" : waitingRound ? `Waiting for the others to finish Round ${table.round}` : "Waiting for the next pack…"),
          h("span.muted.small", waitingRound ? `The next round starts when every seat has made its ${size} picks.` : "The player before you is still choosing.")
        )
      );
      return;
    }
    const reveal = pack.id !== shownPack;
    shownPack = pack.id;
    // Tutto il pacchetto in una schermata: colonne e righe secondo gli oggetti rimasti (più grandi quando sono pochi).
    const n = pack.items.length;
    const cols = Math.min(n, pack.round === 1 && f.mode === "bundle" ? (n > 12 ? 5 : n > 6 ? 4 : 3) : n > 10 ? 5 : n > 6 ? 4 : n > 2 ? 3 : n);
    const rows = Math.ceil(n / cols);
    // Cambia solo la selezione: le liste ripartono da dove erano.
    const scrolled = new Map([...packEl.querySelectorAll(".dt-item")].map((el) => [el.dataset.uid, el.querySelector(".dt-strips")?.scrollTop ?? 0]));
    const turnName = table.seats[table.turn]?.name ?? "";
    const bundlesShown = pack.round === 1 && f.mode === "bundle";
    clear(packEl).append(
      !mine
        ? h("div.dt-pack-head", h("span.muted.small", `${n} cards face-up · ${turnName} is picking: wait for your turn`))
        : h("div.dt-pack-head", h("span.muted.small", isMobile() ? `${n} ${bundlesShown ? "bundles" : "cards"} · tap to select, then Pick to take it` : `${n} ${bundlesShown ? "bundles" : "cards"} · click to select, then double-click, Pick or drag it into your binder to take it`)),
      h(`div.dt-items${pack.round === 1 && f.mode === "bundle" ? ".bundles" : ".singles"}${mine ? "" : ".watching"}`, { style: `--cols: ${cols}; --rows: ${rows}` }, pack.items.map((x, i) => itemEl(x, i, reveal)))
    );
    if (!reveal) for (const el of packEl.querySelectorAll(".dt-item")) {
      const list = el.querySelector(".dt-strips");
      if (list && scrolled.get(el.dataset.uid)) list.scrollTop = scrolled.get(el.dataset.uid);
    }
  }

  // Carte dell'ultima scelta: evidenziate nel binder.
  const lastPick = () => {
    const last = seat.binder.at(-1);
    return last ? new Set([...last.main, ...last.extra]) : null;
  };

  function renderBinder() {
    const { main, extra } = poolCards(seat.binder);
    clear(binderEl).append(
      poolView([...main, ...extra], seat.binder, poolState, { fresh: lastPick(), rarityOf: rarity, empty: "Your picks appear here.", rerender: renderBinder, onDetail: showCard })
    );
  }

  // Rotisserie: tutto il pool scoperto. Le carte si guardano e si scelgono nella schermata del deck builder.
  function renderPool() {
    const board = table.board;
    const myTurn = table.turn === me && !table.done;
    const key = `pool:${board?.items.length}:${table.turn}:${table.done}`;
    if (key === packKey) return;
    packKey = key;
    if (!myTurn && chooser) {
      chooser.close();
      chooser = null;
    }
    const recent = table.log.slice(-12).reverse();
    clear(packEl).append(
      h(
        "div.dt-wait.dt-pool",
        icon(myTurn ? "touch_app" : table.done ? "check_circle" : "hourglass_top"),
        h("b", table.done ? "Draft complete" : myTurn ? "Your pick" : `${table.seats[table.turn]?.name ?? ""} is picking`),
        h("span.muted.small", `${board.items.length} cards left in the pool · ${seat.picks[0]}/${table.quota} picks made`),
        h(
          "div.dt-pool-actions",
          myTurn ? h("button.btn.primary", { onclick: choose }, icon("style"), " Choose a card") : null,
          h("button.btn", { onclick: viewPool }, icon("visibility"), " See the pool")
        ),
        recent.length
          ? h(
              "div.dt-pool-log",
              h("span.muted.small", "Last picks"),
              recent.map((x) => h("div.dt-pool-pick", h("span.dt-pool-mini", miniCards(x.codes)), h("span.small", h("b", table.seats[x.seat].name), ` · ${x.text}`)))
            )
          : null
      )
    );
  }
  const miniCards = (codes) => (codes ?? []).slice(0, 3).map((c) => h("span.dt-mini", cardFace(c)));
  const splitCodes = (items) => {
    const codes = items.flatMap((x) => [...x.main, ...x.extra]);
    return { main: codes.filter((c) => !isExtraDeckCard(getCard(c))), extra: codes.filter((c) => isExtraDeckCard(getCard(c))) };
  };
  async function choose() {
    if (chooser) return;
    const { main, extra } = splitCodes(table.board.items);
    const left = Math.ceil(table.turnLeft() ?? 0);
    chooser = openCardChooser({ main, extra, title: `${f.name} · your pick`, subtitle: `Click the card you take · ${left}s left when opened` });
    const code = await chooser;
    chooser = null;
    if (!code || table.turn !== me) return;
    const item = table.board.items.find((x) => x.main.includes(code) || x.extra.includes(code));
    if (item) table.pick(me, item.uid);
  }
  function viewPool() {
    const { main, extra } = splitCodes(table.board.items);
    // Le carte già prese nel Side, con il nome di chi le ha prese.
    const taken = table.seats.flatMap((s) => s.binder.map((x) => ({ s, codes: [...x.main, ...x.extra] })));
    // Etichetta sotto la carta (la prima copia): solo per le carte che non hanno più copie libere.
    const free = new Set([...main, ...extra]);
    const who = new Map();
    for (const t of taken) for (const c of t.codes) if (!free.has(c)) who.set(c, new Set([...(who.get(c) ?? []), t.s.name]));
    const tags = new Map([...who].map(([c, names]) => [c, [{ text: `Taken by ${[...names].join(", ")}`, kind: "imposes", type: "taken" }]]));
    openDeckViewer({ main, extra, side: taken.flatMap((t) => t.codes), title: `${f.name} · pool`, subtitle: `Main and Extra: the cards still free (${table.board.items.length}) · Side: the cards already taken`, tags });
  }

  function renderTimer() {
    const left = snake ? table.turnLeft() : table.timeLeft(me);
    if (left == null) {
      timerEl.hidden = true;
      return;
    }
    timerEl.hidden = false;
    const s = Math.ceil(left);
    timerEl.className = s <= 10 ? "dt-timer warn" : "dt-timer";
    timerEl.replaceChildren(icon("timer"), ` ${s}s`);
  }

  const renderAll = () => {
    renderHead();
    renderRing();
    renderPack();
    renderBinder();
    renderTimer();
  };

  const off = table.onChange((ev) => {
    // La scelta va nella scheda del binder aperta in quel momento: con "Side" tutte le sue carte vanno nel Side.
    if (ev.type === "pick" && ev.seat === me && poolState.tab === "side") poolState.side.push(...ev.item.main, ...ev.item.extra);
    if (ev.type === "pick" && ev.seat === me && ev.auto) toast(`Time's up: you took ${ev.item.label}`);
    if (ev.type === "round" && ev.round > 1) toast(f.mode === "bundle" ? "Round 2: single cards, passing right" : f.mode === "cube" ? `Round ${ev.round}: passing ${ev.round % 2 ? "left" : "right"}` : `Round ${ev.round}`);
    if (ev.type === "done") return void finish();
    if (ev.type === "abort") return void aborted(ev.reason);
    if (ev.type === "ghost") toast(`${ev.seats.map((i) => table.seats[i].name).join(", ")} left the draft: the seat is played by the timer until they come back`);
    if (ev.type === "seat") toast(`${table.seats[ev.seat].name} is back`);
    if (ev.type === "select" && ev.seat !== me) return;
    // L'animazione di apertura riparte solo per un pacchetto nuovo (vedi shownPack).
    renderAll();
  });
  // Un errore nel tavolo (es. un pacchetto che non si riesce a fare) non deve fermare tutto in silenzio.
  let tickError = false;
  const timer = setInterval(() => {
    if (!root.isConnected) return stop();
    try {
      table.tick();
    } catch (e) {
      console.error("Draft table:", e);
      if (!tickError) toast(`Draft error: ${e?.message ?? e}`, { kind: "error" });
      tickError = true;
    }
    renderTimer();
  }, 200);
  // Bundle con più carte di quelle che stanno nella cella: la lista scorre da sola, avanti e indietro, con una pausa
  // alle estremità; si ferma con il mouse sopra (e si scorre a mano).
  const scrollState = new WeakMap();
  let lastFrame = performance.now();
  const autoScroll = (t) => {
    if (!root.isConnected) return;
    const dt = Math.min(100, t - lastFrame);
    lastFrame = t;
    for (const el of packEl.querySelectorAll(".dt-strips")) {
      const max = el.scrollHeight - el.clientHeight;
      if (max <= 1) continue;
      const st = scrollState.get(el) ?? { dir: 1, wait: 1200, pos: el.scrollTop };
      scrollState.set(el, st);
      if (el.matches(":hover")) {
        st.pos = el.scrollTop;
        continue;
      }
      if (st.wait > 0) {
        st.wait -= dt;
        continue;
      }
      st.pos = Math.max(0, Math.min(max, st.pos + st.dir * dt * 0.018));
      el.scrollTop = st.pos;
      if (st.pos >= max || st.pos <= 0) {
        st.dir = -st.dir;
        st.wait = 1500;
      }
    }
    requestAnimationFrame(autoScroll);
  };
  requestAnimationFrame(autoScroll);
  const stop = () => {
    clearInterval(timer);
    chooser?.close();
    offReclose();
    document.removeEventListener("click", onCardClick, true);
    off();
  };
  app.onLeave = stop;

  async function leave() {
    if (online) {
      if (!table.done && !(await confirmModal("Leave the draft?", "Your seat is played by the timer: you can rejoin from the Limited page until the draft ends.", "Leave", "Stay", { danger: true }))) return;
      stop();
      return online.onLeave();
    }
    if (!table.done && !(await confirmModal("Leave the draft?", "The draft is lost: your picks are not saved.", "Leave", "Stay", { danger: true }))) return;
    stop();
    const { showDraft } = await import("./draft-editor.js");
    showDraft(app);
  }

  // Fine del draft: si salva e si apre subito il deck builder sulla collezione.
  // Un errore qui (salvataggio, mazzi dei bot, deck builder) lasciava il tavolo fermo dopo l'ultima scelta: ora si
  // dice cosa è successo e si va avanti (alla pagina del draft se è stato salvato, altrimenti a Limited).
  async function finish() {
    stop();
    if (online) return online.onDone();
    await saveFinishedDraft(app, table, { me, bestOf, side: poolState.side });
  }

  // A destra c'è il binder; cliccando una carta (nel pacchetto o nel binder) al suo posto compaiono i dettagli della
  // carta, finché non si clicca altrove.
  const detailBox = h("div.dt-detail", { hidden: true }, h("button.btn.ghost.small.dt-detail-close", { onclick: () => showBinder() }, icon("arrow_back"), " Binder"), detail.el);
  const showBinder = () => {
    detailBox.hidden = true;
    binderEl.hidden = false;
  };
  // Carta del binder: il clic ne mostra i dettagli (come nel pacchetto), il tasto destro la sposta tra Deck e Side.
  const showCard = (code) => {
    detail.show(code);
    detailBox.hidden = false;
    binderEl.hidden = true;
  };
  const onCardClick = (e) => {
    if (!root.isConnected) return document.removeEventListener("click", onCardClick, true);
    if (detailBox.contains(e.target) || binderEl.contains(e.target)) return;
    const code = Number(e.target.closest?.(".dt-main .card[data-code], .dt-main .dt-strip[data-code]")?.dataset.code) || 0;
    if (!code) return showBinder();
    detail.show(code);
    detailBox.hidden = false;
    binderEl.hidden = true;
  };
  document.addEventListener("click", onCardClick, true);

  async function aborted(reason) {
    stop();
    const { alertModal } = await import("./modal.js");
    await alertModal("Draft cancelled", `${reason}. The draft was cancelled and its picks deleted.`);
    online?.onAbort?.();
  }

  // Binder: si rilascia qui un oggetto del pacchetto per sceglierlo.
  binderEl.addEventListener("dragover", (e) => {
    if (!e.dataTransfer.types.includes(DRAG)) return;
    e.preventDefault();
    binderEl.classList.add("drop");
  });
  binderEl.addEventListener("dragleave", (e) => !binderEl.contains(e.relatedTarget) && binderEl.classList.remove("drop"));
  binderEl.addEventListener("drop", (e) => {
    const uid = e.dataTransfer.getData(DRAG);
    binderEl.classList.remove("drop", "drop-ready");
    if (!uid) return;
    e.preventDefault();
    table.pick(me, uid);
  });

  if (!online) table.start();
  // Una schermata sola, senza scorrere: pacchetto a sinistra; a destra il binder (o i dettagli della carta cliccata).
  // Binder laterale riducibile: chiuso resta una striscia; trascinando un oggetto verso di essa si riapre (e si
  // richiude dopo la scelta, se era chiuso).
  const dtMain = h("div.dt-main");
  let autoOpened = false;
  const setMin = (v) => {
    settings.draftBinderMin = v;
    dtMain.classList.toggle("binder-min", v);
  };
  const sideEl = h(
    "div.dt-side",
    h(
      "div.dt-side-head",
      h("b", "Binder"),
      h("span.muted.small.dt-side-count", ""),
      h("span.spacer"),
      h("button.btn.ghost.small.dt-side-min", { title: "Minimize the binder", onclick: () => setMin(true) }, icon("right_panel_close"))
    ),
    h("button.dt-side-open", { title: "Open the binder (or drag a pick here)", onclick: () => setMin(false) }, icon("left_panel_open"), h("span", "Binder")),
    binderEl,
    detailBox
  );
  sideEl.addEventListener("dragenter", (e) => {
    if (!e.dataTransfer.types.includes(DRAG) || !dtMain.classList.contains("binder-min")) return;
    autoOpened = true;
    dtMain.classList.remove("binder-min");
  });
  const reclose = () => {
    if (!autoOpened) return;
    autoOpened = false;
    // Dopo un attimo: si vede dove è finita la scelta.
    setTimeout(() => settings.draftBinderMin && dtMain.classList.add("binder-min"), 900);
  };
  document.addEventListener("dragend", reclose);
  function offReclose() {
    document.removeEventListener("dragend", reclose);
  }
  setMin(!!settings.draftBinderMin);
  dtMain.append(packEl, sideEl);
  // Durante il draft il tasto destro non porta fuori dalla pagina (vedi main.js): nel binder apre i dettagli.
  const page = h("div.page.draft-table", head, ring, dtMain);
  page.addEventListener("contextmenu", (e) => !e.target.closest?.("input, textarea") && e.preventDefault());
  root.append(page);
  renderAll();
}

