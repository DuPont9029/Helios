// Super Polymerization Simulator: contro i mazzi scelti (di default il meta della settimana), i mostri Fusion con
// Materiali generici che si Evocano prendendo i loro mostri (src/data/super-poly.js). Per ogni mazzo si possono
// scegliere i mostri da prendere (quelli che di solito restano sul campo); senza scelta conta tutto il mazzo.
import { h, clear, icon } from "../dom.js";
import { cardFace } from "../card.js";
import { openDeckPicker, openDeckViewer } from "../editor.js";
import { getCard } from "../../data/db.js";
import { TYPE } from "../../core/constants.js";
import { superPolyTable } from "../../data/super-poly.js";
import { toolPage, toolIndex, deckList, metaDecks, metaBar, activeDeck } from "./common.js";

const MAX = 10;
const SHOW = 30;

export function showSuperPoly(app) {
  const opp = metaDecks().slice(0, MAX).map((d) => ({ ...d }));
  const selected = new Map(); // mazzo → Set dei mostri scelti
  const mine = [];
  let countMine = false;
  let showAll = false;
  const table = h("div.tool-results");
  const selBox = h("section.card-box");

  const paintSel = () => {
    clear(selBox).append(
      h("h3", "Cards to Super Poly in each deck"),
      h("p.muted.small", "Choose the monsters you expect on their field: the ranking only uses those. With nothing chosen, every monster of the deck counts."),
      opp.length
        ? h("div.tool-sel", opp.map((d) => {
            const s = selected.get(d);
            return h("button.btn.small.ghost.tool-sel-btn", {
              onclick: async () => {
                const v = await openDeckPicker({
                  main: d.main.filter((x) => getCard(x)?.type & TYPE.MONSTER),
                  extra: d.extra,
                  picked: [...(s ?? [])].flatMap((x) => [...d.main, ...d.extra].filter((y) => y === x)),
                  title: d.name,
                  label: "Super Poly",
                  max: 60,
                  block: true,
                  allowExtra: true,
                  hint: "The monsters you want to take with Super Polymerization.",
                });
                if (!v) return;
                if (v.length) selected.set(d, new Set(v));
                else selected.delete(d);
                paintSel();
                compute();
              },
            }, h("span", d.name), s?.size ? h("b.tool-count", String(s.size)) : h("small.muted", "all"));
          }))
        : ""
    );
  };

  function compute() {
    clear(table);
    if (!opp.length) return table.append(h("p.muted", "Add the decks you are facing."));
    const rows = superPolyTable(toolIndex(), opp, { getCard, selected: opp.map((d) => selected.get(d) ?? null), mineDeck: mine[0] ?? null, countMine });
    if (!rows.length) return table.append(h("p.muted", "No Fusion Monster with generic Materials can use these monsters."));
    const shown = showAll ? rows : rows.slice(0, SHOW);
    const cell = (r, i) => {
      const c = r.cells[i];
      const d = opp[i];
      if (c.status === "no") return h("td.tool-cell.no", "–");
      return h(`td.tool-cell.${c.status}`, {
        title: c.status === "opp" ? "Their monsters are enough: click to see them" : "Needs one of your monsters: click to see theirs",
        onclick: () => {
          const theirs = c.used.filter((u) => !u.mine).map((u) => u.code);
          const yours = c.used.filter((u) => u.mine).map((u) => getCard(u.code)?.name);
          const marks = new Map(theirs.map((code) => [code, { kind: "used", count: theirs.filter((x) => x === code).length }]));
          openDeckViewer({ main: d.main, extra: d.extra, title: `${r.card.name} vs ${d.name}`, subtitle: r.mat.line, marks, legend: `Outlined: the Materials taken from ${d.name}.${yours.length ? ` Plus 1 of your monsters (e.g. ${yours[0]}).` : ""}` });
        },
      }, c.status === "opp" ? icon("check") : "+1");
    };
    table.append(
      h("section.card-box",
        h("div.tool-group-head", h("h3", "Most versatile Fusion Monsters against these decks"), h("b.tool-count", String(rows.length))),
        h("p.muted.small", "✓: their monsters are enough. +1: you need one of your monsters too. Click a cell to see the Materials in their deck."),
        h("div.tool-matrix-wrap", h("table.tool-matrix",
          h("thead", h("tr", h("th", "Fusion Monster"), opp.map((d) => h("th", { title: d.name }, h("span", d.name))), h("th", "Decks"))),
          h("tbody", shown.map((r) => h("tr",
            h("th", h("div.tool-matrix-card", h("div.tool-card-img", cardFace(r.card.code)), h("div", h("b", r.card.name), h("small.muted", r.mat.line)))),
            r.cells.map((_, i) => cell(r, i)),
            h("td.tool-cell.total", `${r.cells.filter((c) => c.status === "opp").length}/${opp.length}`)))))),
        rows.length > shown.length ? h("button.btn.small.ghost", { onclick: () => { showAll = true; compute(); } }, `Show all (${rows.length})`) : null)
    );
  }

  const oppList = deckList({ decks: opp, max: MAX, title: "Decks you are facing", onChange: () => { for (const d of selected.keys()) if (!opp.includes(d)) selected.delete(d); paintSel(); compute(); } });
  const mineToggle = h("input", { type: "checkbox", checked: countMine, onchange: () => { countMine = mineToggle.checked; mineBox.hidden = !countMine; compute(); } });
  if (!mine.length) {
    const a = activeDeck();
    if (a) mine.push(a);
  }
  const mineList = deckList({ decks: mine, max: 1, meta: false, title: "Your deck", onChange: compute });
  const mineBox = h("div", { hidden: !countMine }, mineList.el);
  const meta = metaBar(() => {
    opp.length = 0;
    opp.push(...metaDecks().slice(0, MAX));
    selected.clear();
    oppList.paint();
    paintSel();
    compute();
  });
  toolPage(app, "Super Polymerization", "Fusion Monsters with generic Materials you can make with the opponent's monsters",
    meta,
    h("div.tool-grid",
      h("div.tool-col", oppList.el, selBox, h("section.card-box", h("label.check", mineToggle, " Also count my own monsters"), h("p.muted.small", "One Material can be one of your monsters (from your deck, or any monster if you remove it)."), mineBox)),
      h("div.tool-col.wide", table)));
  paintSel();
  compute();
}
