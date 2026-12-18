// Tavoli del Winston Draft e del Grid Draft (due giocatori, vedi src/draft/turns.js) e apertura dei pacchetti del
// Sealed. Stessa impaginazione del tavolo del draft (draft-table.js): testata con timer, posti, area di gioco a
// sinistra e binder (o dettagli della carta cliccata) a destra. Finito il draft si passa al mazzo (draft-deck.js).
import { h, clear, icon } from "./dom.js";
import { toast, confirmModal } from "./modal.js";
import { cardFace } from "./card.js";
import { createDetailPanel } from "./detail.js";
import { rarityOf, rarityRank, modeOf } from "../draft/format.js";
import { poolCards } from "../draft/table.js";
import { WinstonTable, GRID_LINES, lineName } from "../draft/turns.js";
import { poolView } from "./draft-pool.js";
import { openDeckViewer } from "./editor.js";
import { saveFinishedDraft } from "./draft-table.js";

/** Scheletro comune: testata, posti, area a sinistra, binder e dettagli a destra. */
function layout(app, { title, onBack }) {
  const root = clear(app.root);
  const detail = createDetailPanel();
  const head = h("div.dt-head");
  const ring = h("div.dt-ring");
  const area = h("div.dt-pack.dd-area");
  const binderEl = h("div.dt-binder");
  const detailBox = h("div.dt-detail", { hidden: true }, h("button.btn.ghost.small.dt-detail-close", { onclick: () => showBinder() }, icon("arrow_back"), " Binder"), detail.el);
  const showBinder = () => {
    detailBox.hidden = true;
    binderEl.hidden = false;
  };
  const showCard = (code) => {
    detail.show(code);
    detailBox.hidden = false;
    binderEl.hidden = true;
  };
  // Un clic su una carta dell'area di gioco ne mostra i dettagli al posto del binder.
  area.addEventListener("click", (e) => {
    const code = Number(e.target.closest?.(".card[data-code]")?.dataset.code) || 0;
    if (code && !e.target.closest("button.dd-take")) showCard(code);
  });
  const side = h("div.dt-side", h("div.dt-side-head", h("b", "Binder"), h("span.spacer")), binderEl, detailBox);
  const page = h("div.page.draft-table", head, ring, h("div.dt-main", area, side));
  page.addEventListener("contextmenu", (e) => !e.target.closest?.("input, textarea") && e.preventDefault());
  root.append(page);
  const back = h("button.btn.ghost.round.page-back", { title, onclick: onBack }, icon("chevron_left"));
  return { root, head, ring, area, binderEl, showCard, back };
}

/** Binder del giocatore (Deck / Side, come nel tavolo del draft). */
function binderView(f, binder, state, rerender, showCard, fresh = null) {
  const { main, extra } = poolCards(binder);
  return poolView([...main, ...extra], binder, state, { fresh, rarityOf: (id) => rarityOf(f, id), empty: "Your picks appear here.", rerender, onDetail: showCard });
}

/** Carta scoperta con il colore della sua rarità (e l'animazione di apertura se reveal). */
function cardTile(f, x, i = 0, reveal = false, extra = {}) {
  const r = rarityOf(f, x.rarity);
  const n = f.rarities.length;
  const tier = n > 1 ? Math.max(0, rarityRank(f, x.rarity)) / (n - 1) : 0;
  const code = x.main[0] ?? x.extra[0];
  return h(
    `div.dt-item.single.dd-card${reveal ? ".reveal" : ""}${tier >= 0.75 && r ? ".top" : ""}`,
    { style: `--rc: ${r?.color ?? "#5b6070"}; --tier: ${tier}; --d: ${i * 60}ms`, ...extra },
    cardFace(code),
    r ? h("span.rarity-chip.dt-single-rarity", r.name) : null
  );
}

// ---------------------------------------------------------------- Winston e Grid

export function showDuoTable(app, table, { me = 0, bestOf = 3 } = {}) {
  const f = table.format;
  const seat = table.seats[me];
  const opp = table.seats[1 - me];
  const winston = table instanceof WinstonTable;
  const state = { tab: "deck", grouped: false, side: [] };
  let fresh = null;
  const timerEl = h("div.dt-timer");
  const ui = layout(app, { title: "Leave the draft", onBack: leave });
  let lastKey = "";
  let reveal = true;

  function renderHead() {
    const turn = table.seats[table.turn];
    const sub = winston
      ? `${table.deck.length} cards left in the deck · ${table.done ? "draft complete" : table.turn === me ? "your turn" : `${turn?.name} is choosing`}`
      : `Grid ${Math.min(table.g + 1, table.grids.length)}/${table.grids.length} · ${table.done ? "draft complete" : table.turn === me ? "your turn" : `${turn?.name} is choosing`}`;
    clear(ui.head).append(
      ui.back,
      h("div.dt-title", h("b", f.name), h("span.muted.small", `${modeOf(f.mode).name} · ${sub}`)),
      h("div.dt-progress", h("span.muted.small", "Cards"), h("b", `${seat.binder.length}`)),
      timerEl
    );
  }

  function renderRing() {
    clear(ui.ring).append(
      ...table.seats.map((s, i) =>
        h(
          // Grid: le scelte sono pubbliche (un clic le mostra); Winston: si vede solo quante carte ha preso l'altro.
          `${winston || i === me ? "div" : "button"}.dt-seat${i === me ? ".me" : ""}${s.bot ? ".bot" : ""}${table.turn === i ? ".turn" : ""}`,
          { title: winston || i === me ? s.name : `${s.name}: click to see the picks`, onclick: winston || i === me ? null : () => showPicks(i) },
          table.turn === i ? icon("touch_app") : null,
          h("span.dt-seat-name", s.name),
          h("span.muted.small", `${s.binder.length} card${s.binder.length === 1 ? "" : "s"}`)
        )
      ),
      h("span.dt-ring-dir.muted.small", icon("swap_horiz"), winston ? " Take a pile or refuse it: refused piles grow" : " Take a row or a column; the cards left after both picks are discarded")
    );
  }

  function showPicks(i) {
    const s = table.seats[i];
    const { main, extra } = poolCards(s.binder);
    openDeckViewer({ main, extra, title: `${s.name} · picks`, subtitle: `${s.binder.length} cards, public in Grid Draft` });
  }

  const logView = () => {
    const recent = table.log.slice(-8).reverse();
    return recent.length ? h("div.dd-log", h("span.muted.small", "Last moves"), recent.map((x) => h("div.small", h("b", table.seats[x.seat].name), ` ${x.text}`))) : null;
  };

  // ------------------------------------------------ Winston
  function renderWinston() {
    const myTurn = table.turn === me && !table.done;
    const piles = h(
      "div.dd-piles",
      h("div.dd-pile.deck", h("div.dd-back", h("b", `${table.deck.length}`)), h("span.muted.small", "Deck")),
      table.piles.map((p, i) =>
        h(
          `div.dd-pile${i === table.look && !table.done ? ".looking" : ""}${p.length ? "" : ".empty"}`,
          h("div.dd-back", h("b", `${p.length}`)),
          h("span.muted.small", `Pile ${i + 1}`)
        )
      )
    );
    const pile = myTurn ? table.pile() : [];
    const last = myTurn && !table.canPass();
    const lastPile = myTurn && table.firstPile(table.look + 1) < 0;
    const look = myTurn
      ? h(
          "div.dd-look",
          h("div.dd-look-head", h("b", `Pile ${table.look + 1} · ${pile.length} card${pile.length > 1 ? "s" : ""}`), h("span.muted.small", "Only you see it")),
          h("div.dd-cards", pile.map((x, i) => cardTile(f, x, i, reveal))),
          h(
            "div.dd-actions",
            h("button.btn.primary.dd-take", { onclick: () => table.take(me) }, icon("check"), ` Take the pile (${pile.length})`),
            h(
              "button.btn.dd-take",
              { disabled: last, title: last ? "The deck is empty: you must take this pile" : "", onclick: () => table.pass(me) },
              icon("close"),
              lastPile ? " Refuse and draw the top card of the deck" : " Refuse (a card is added to it)"
            )
          )
        )
      : h("div.dt-wait", icon(table.done ? "check_circle" : "hourglass_top"), h("b", table.done ? "Draft complete" : `${opp.name} is looking at pile ${table.look + 1}`), h("span.muted.small", "You see only how big the piles are, not what is inside."));
    clear(ui.area).append(...[piles, look, logView()].filter(Boolean));
  }

  // ------------------------------------------------ Grid
  function renderGrid() {
    const myTurn = table.turn === me && !table.done;
    if (table.done || !table.cells) {
      clear(ui.area).append(...[h("div.dt-wait", icon("check_circle"), h("b", "Draft complete")), logView()].filter(Boolean));
      return;
    }
    const lineBtn = (l) =>
      h(
        `button.btn.small.dd-line${l < 3 ? ".row" : ".col"}`,
        {
          disabled: !myTurn || !table.canTake(l),
          title: `Take ${lineName(l)} (${table.lineCards(l).length} cards)`,
          onclick: () => table.take(me, l),
          onmouseenter: () => mark(l, true),
          onmouseleave: () => mark(l, false),
        },
        icon(l < 3 ? "arrow_forward" : "arrow_downward")
      );
    const cells = table.cells.map((x, i) => (x ? cardTile(f, x, i, reveal, { dataset: { cell: i } }) : h("div.dd-cell-empty", { dataset: { cell: i } })));
    const grid = h(
      "div.dd-grid",
      h("span"),
      [3, 4, 5].map(lineBtn),
      ...[0, 1, 2].flatMap((r) => [lineBtn(r), ...cells.slice(r * 3, r * 3 + 3)])
    );
    function mark(l, on) {
      for (const i of GRID_LINES[l]) grid.querySelector(`[data-cell="${i}"]`)?.classList.toggle("dd-hot", on);
    }
    clear(ui.area).append(
      h("div.dt-pack-head", h("span.muted.small", myTurn ? (table.stage === 0 ? "Your pick: take a row or a column (the arrows)" : "Your pick: take a row or a column among the cards left") : `${opp.name} is choosing a row or a column`)),
      grid,
      ...[logView()].filter(Boolean)
    );
  }

  function renderBinder() {
    clear(ui.binderEl).append(binderView(f, seat.binder, state, renderBinder, ui.showCard, fresh));
  }

  function renderTimer() {
    const left = table.turnLeft();
    timerEl.hidden = left == null;
    if (left == null) return;
    const s = Math.ceil(left);
    timerEl.className = s <= 5 ? "dt-timer warn" : "dt-timer";
    timerEl.replaceChildren(icon("timer"), ` ${s}s`);
  }

  function renderAll() {
    const key = winston ? `${table.turn}:${table.look}:${table.deck.length}:${table.done}` : `${table.g}:${table.stage}:${table.done}`;
    reveal = key !== lastKey;
    lastKey = key;
    renderHead();
    renderRing();
    winston ? renderWinston() : renderGrid();
    renderBinder();
    renderTimer();
  }

  const off = table.onChange((ev) => {
    if (ev.type === "pick" && ev.seat === me) {
      const codes = (ev.cards ?? []).flatMap((x) => [...x.main, ...x.extra]);
      fresh = new Set(codes);
      // La scelta va nella scheda del binder aperta in quel momento.
      if (state.tab === "side") state.side.push(...codes);
      if (ev.auto) toast(winston ? "Time's up" : `Time's up: you took ${ev.item.label}`);
      if (ev.blind && codes.length) toast("You drew the top card of the deck");
    }
    if (ev.type === "done") return void finish();
    renderAll();
  });
  let tickError = false;
  const timer = setInterval(() => {
    if (!ui.root.isConnected) return stop();
    try {
      table.tick();
    } catch (e) {
      console.error("Draft table:", e);
      if (!tickError) toast(`Draft error: ${e?.message ?? e}`, { kind: "error" });
      tickError = true;
    }
    renderTimer();
  }, 200);
  const stop = () => {
    clearInterval(timer);
    off();
  };
  app.onLeave = stop;

  async function leave() {
    if (!table.done && !(await confirmModal("Leave the draft?", "The draft is lost: your picks are not saved.", "Leave", "Stay", { danger: true }))) return;
    stop();
    const { showDraft } = await import("./draft-editor.js");
    showDraft(app);
  }

  async function finish() {
    stop();
    await saveFinishedDraft(app, table, { me, bestOf, side: state.side });
  }

  table.start();
  renderAll();
}

// ---------------------------------------------------------------- Sealed

/** Sealed: si aprono i propri pacchetti uno alla volta (o tutti insieme), poi si costruisce il mazzo. */
export function showSealed(app, table, { me = 0, bestOf = 3 } = {}) {
  const f = table.format;
  const seat = table.seats[me];
  const packs = seat.packs;
  let opened = 0;
  const state = { tab: "deck", grouped: false, side: [] };
  const ui = layout(app, { title: "Leave", onBack: leave });

  function render(reveal = false) {
    const got = packs.slice(0, opened).flat();
    clear(ui.head).append(
      ...[
      ui.back,
      h("div.dt-title", h("b", f.name), h("span.muted.small", `Sealed · ${packs.length} packs of ${packs[0]?.length ?? 0} cards · no picks: your pool is what you open`)),
      h("div.dt-progress", h("span.muted.small", "Packs"), h("b", `${opened}/${packs.length}`)),
      opened < packs.length
        ? h("button.btn.primary", { onclick: () => { opened++; render(true); } }, icon("inventory_2"), opened ? " Open the next pack" : " Open the first pack")
        : h("button.btn.primary", { onclick: finish }, icon("style"), " Build your deck"),
      opened < packs.length ? h("button.btn", { onclick: () => { opened = packs.length; render(true); } }, " Open all") : null,
      ].filter(Boolean)
    );
    clear(ui.ring).append(...table.seats.map((s, i) => h(`div.dt-seat${i === me ? ".me" : ""}${s.bot ? ".bot" : ""}`, h("span.dt-seat-name", s.name), h("span.muted.small", `${s.packs.length} packs`))));
    const last = opened ? packs[opened - 1] : [];
    clear(ui.area).append(
      ...(opened
        ? [
            h("div.dt-pack-head", h("span.muted.small", `Pack ${opened} · the cards of every pack go to your pool`)),
            h("div.dt-items.singles", { style: `--cols: ${Math.min(5, last.length)}; --rows: ${Math.ceil(last.length / 5)}` }, last.map((x, i) => cardTile(f, x, i, reveal))),
          ]
        : [h("div.dt-wait", icon("inventory_2"), h("b", `${packs.length} sealed packs`), h("span.muted.small", "Open them to see your pool."))])
    );
    const binder = seat.binder.filter((x) => got.some((y) => y.uid === x.uid));
    const { main, extra } = poolCards(binder);
    clear(ui.binderEl).append(poolView([...main, ...extra], binder, state, { rarityOf: (id) => rarityOf(f, id), empty: "The cards you open appear here.", rerender: () => render(), onDetail: ui.showCard, fresh: reveal ? new Set(last.flatMap((x) => [...x.main, ...x.extra])) : null }));
  }

  async function leave() {
    if (!(await confirmModal("Leave the Sealed?", "Your packs are lost.", "Leave", "Stay", { danger: true }))) return;
    const { showDraft } = await import("./draft-editor.js");
    showDraft(app);
  }

  async function finish() {
    await saveFinishedDraft(app, table, { me, bestOf, side: state.side });
  }

  render();
}
