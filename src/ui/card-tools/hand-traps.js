// Which hand trap / Which Dominus: quante probabilità ha ogni hand trap di trovare un bersaglio nella mano iniziale di
// ogni mazzo (di default il meta della settimana), e quale Dominus il proprio mazzo può giocare senza bloccarsi.
import { h, clear, icon } from "../dom.js";
import { cardFace, miniCards } from "../card.js";
import { openDeckViewer } from "../editor.js";
import { getCard } from "../../data/db.js";
import { cardLimit } from "../../deck/deck.js";
import { binom } from "../hdpc.js";
import { HAND_TRAPS, DOMINUS, targetsIn, handTrapCodes, dominusLocks } from "../../data/hand-traps.js";
import { toolPage, toolIndex, deckList, metaDecks, metaBar, activeDeck, formatBanlist, pct } from "./common.js";

const MAX = 20;
/** Probabilità di almeno una delle K carte in n pescate da N. */
const atLeastOne = (N, K, n) => (K <= 0 || N <= 0 ? 0 : 1 - binom(N - K, Math.min(n, N)) / binom(N, Math.min(n, N)));

export function showHandTraps(app, tab = "ht") {
  const body = h("div.tool-tabbody");
  const tabs = h("div.tool-seg.tool-tabs");
  const paintTabs = () => {
    clear(tabs).append(
      h(`button.btn${tab === "ht" ? ".primary" : ".ghost"}`, { onclick: () => { tab = "ht"; paintTabs(); render(); } }, "Which hand trap"),
      h(`button.btn${tab === "dom" ? ".primary" : ".ghost"}`, { onclick: () => { tab = "dom"; paintTabs(); render(); } }, "Which Dominus")
    );
  };
  const render = () => clear(body).append(tab === "ht" ? handTrapTab() : dominusTab());
  toolPage(app, "Hand Traps", "Which hand trap against the meta, which Dominus for your deck", tabs, body);
  paintTabs();
  render();
}

// ------------------------------------------------------------------ hand trap

function handTrapTab() {
  const opp = metaDecks().slice(0, MAX);
  let n = 5;
  const out = h("div.tool-results");
  const traps = () => {
    const bl = formatBanlist();
    const byName = toolIndex().byName;
    return HAND_TRAPS.map((t) => ({ ...t, card: byName.get(t.name.toLowerCase()) })).filter((t) => t.card && (!bl || cardLimit(bl, t.card.code) > 0));
  };

  function compute() {
    clear(out);
    if (!opp.length) return out.append(h("p.muted", "Add the decks you want to check."));
    const idx = toolIndex();
    const skip = handTrapCodes(idx.byName);
    const list = traps();
    // r[i][j]: hand trap i contro il mazzo j
    const r = list.map((t) => opp.map((d) => {
      const tg = targetsIn(t, d, { getCard, idx, skip });
      return { ...tg, p: atLeastOne(d.main.length, tg.mainCopies, n) };
    }));
    const best = opp.map((_, j) => list.reduce((b, _t, i) => (r[i][j].p > r[b][j].p ? i : b), 0));
    const generic = list.map((t, i) => ({ t, i, hits: r[i].filter((x) => x.p >= 0.8).length, avg: r[i].reduce((a, x) => a + x.p, 0) / opp.length })).sort((a, b) => b.hits - a.hits || b.avg - a.avg);
    const view = (i, j) => {
      const t = list[i];
      const d = opp[j];
      const x = r[i][j];
      const marks = new Map([...x.main, ...x.extra].map((m) => [m.code, { kind: "used", count: m.copies }]));
      openDeckViewer({ main: d.main, extra: d.extra, title: `${d.name} against ${t.name}`, subtitle: `${pct(x.p)} of their opening hands have a target · ${t.reacts}`, marks, legend: `Outlined: what ${t.name} reacts to. The deck's own hand traps are never counted.` });
    };
    out.append(
      h("section.card-box",
        h("h3", "The most generic hand traps against these decks"),
        h("p.muted.small", `Decks where the hand trap has a target in at least 8 opening hands out of 10 (${n} cards).`),
        h("div.tool-rows", generic.slice(0, 6).map(({ t, i, hits, avg }) => h("div.tool-card-row",
          h("div.tool-card-img", cardFace(t.card.code)),
          h("div.tool-card-info", h("b", t.name), h("small.muted", t.reacts), h("div.tool-tags", h("span.tag.solid", `${hits} / ${opp.length} decks`), h("span.tag", `average ${pct(avg)}`))))))),
      h("section.card-box",
        h("h3", "Deck by deck"),
        h("p.muted.small", "Chance that their opening hand holds a card the hand trap reacts to (Main Deck); +N: cards of their Extra Deck it reacts to. Outlined: the best hand trap against that deck. Click a cell to see the cards."),
        h("div.tool-matrix-wrap", h("table.tool-matrix.pct",
          h("thead", h("tr", h("th", "Hand trap"), opp.map((d) => h("th", { title: d.name }, h("span", d.name))))),
          h("tbody", list.map((t, i) => h("tr",
            h("th", h("div.tool-matrix-card", h("div.tool-card-img", cardFace(t.card.code)), h("div", h("b", t.name), h("small.muted", t.reacts)))),
            opp.map((_, j) => {
              const x = r[i][j];
              return h(`td.tool-cell.heat${best[j] === i ? ".best" : ""}`, { style: `--p:${x.p}`, title: `${t.name} vs ${opp[j].name}`, onclick: () => view(i, j) }, pct(x.p), x.extraCount ? h("small", ` +${x.extraCount}`) : null);
            }))))))),
      h("section.card-box",
        h("h3", "The decks most exposed to hand traps"),
        h("p.muted.small", "Average chance, over the hand traps compared, of finding a target in their opening hand."),
        h("div.tool-rows", opp.map((d, j) => ({ d, j, avg: list.reduce((a, _t, i) => a + r[i][j].p, 0) / list.length })).sort((a, b) => b.avg - a.avg).map(({ d, j, avg }) =>
          h("div.tool-expose", h("b", d.name), h("div.tool-bar", h("i", { style: `width:${Math.round(avg * 100)}%` })), h("span", pct(avg)), h("small.muted", `best: ${list[best[j]].name}`)))))
    );
  }

  const oppList = deckList({ decks: opp, max: MAX, title: "Decks", onChange: compute });
  const seg = h("div.tool-seg");
  const paintSeg = () => clear(seg).append(
    h(`button.btn.small${n === 5 ? ".primary" : ".ghost"}`, { onclick: () => { n = 5; paintSeg(); compute(); } }, "Going second: they open 5 cards"),
    h(`button.btn.small${n === 6 ? ".primary" : ".ghost"}`, { onclick: () => { n = 6; paintSeg(); compute(); } }, "Going first: they have 6 cards")
  );
  paintSeg();
  const meta = metaBar(() => {
    opp.length = 0;
    opp.push(...metaDecks().slice(0, MAX));
    oppList.paint();
    compute();
  });
  const legend = h("section.card-box", h("h3", "Hand trap and what it reacts to"),
    h("div.tool-rows", traps().map((t) => h("div.tool-card-row.small", h("div.tool-card-img", cardFace(t.card.code)), h("div.tool-card-info", h("b", t.name), h("small.muted", t.reacts))))));
  compute();
  return h("div", meta, h("div.tool-grid", h("div.tool-col", oppList.el, h("section.card-box", seg)), h("div.tool-col.wide", out, legend)));
}

// ------------------------------------------------------------------ Dominus

function dominusTab() {
  const decks = [];
  const a = activeDeck();
  if (a) decks.push(a);
  const out = h("div.tool-results");
  const byName = toolIndex().byName;
  const hts = handTrapCodes(byName);

  function compute() {
    clear(out);
    const d = decks[0];
    if (!d) return out.append(h("p.muted", "Choose your deck."));
    const N = d.main.length;
    const rows = DOMINUS.map((x) => {
      const l = dominusLocks(x.attrs, d, getCard);
      // la Dominus in mano + 4 carte: almeno un mostro bloccato tra le altre 4
      const p = atLeastOne(N - 1, l.mainCopies, 4);
      const ht = l.main.filter((m) => hts.has(m.code)).reduce((s, m) => s + m.copies, 0);
      return { x, l, p, ht, card: byName.get(x.name.toLowerCase()) };
    });
    const free = rows.filter((r) => !r.l.main.length && !r.l.extra.length);
    out.append(h("section.card-box.tool-verdict",
      free.length
        ? h("p", icon("check_circle"), " Free for your deck: ", h("b", free.map((r) => r.x.name).join(", ")))
        : h("p", icon("warning"), " Every Dominus locks some of your monsters: the lightest is ", h("b", rows.slice().sort((a, b) => a.l.mainCopies - b.l.mainCopies || a.l.extra.length - b.l.extra.length)[0].x.name))));
    out.append(...rows.map((r) => {
      const locked = [...r.l.main, ...r.l.extra];
      return h("section.card-box.tool-dominus",
        h("div.tool-card-row",
          h("div.tool-card-img", r.card ? cardFace(r.card.code) : null),
          h("div.tool-card-info",
            h("b", r.x.name),
            h("small.muted", `From the hand, locks for the rest of the Duel: ${r.x.label} · negates: ${r.x.negates}`),
            h("div.tool-tags",
              h(`span.tag${locked.length ? ".solid" : ""}`, locked.length ? `${r.l.mainCopies} Main Deck cards · ${r.l.extra.length} Extra Deck cards locked` : "Locks nothing"),
              r.l.mainCopies ? h("span.tag", `${pct(r.p)}: a locked card in hand with it`) : null,
              r.ht ? h("span.tag", `${r.ht} of them are hand traps`) : null),
            locked.length
              ? h("div.tool-locked", h("small.muted", "Cut to play it freely: "), miniCards(locked.map((m) => m.code)),
                  h("button.btn.small.ghost", { onclick: () => openDeckViewer({ main: d.main, extra: d.extra, side: d.side, title: `${d.name} with ${r.x.name}`, subtitle: `Locked: ${r.x.label}`, marks: new Map(locked.map((m) => [m.code, { kind: "short", count: m.copies }])), legend: "Outlined in red: monsters with an activated effect of a locked Attribute. They can still be Summoned and used as Material." }) }, icon("visibility"), " In the deck"))
              : null)));
    }));
    // coppie: i blocchi si sommano
    const pairs = [];
    for (let i = 0; i < DOMINUS.length; i++) for (let j = i + 1; j < DOMINUS.length; j++) {
      const l = dominusLocks(DOMINUS[i].attrs | DOMINUS[j].attrs, d, getCard);
      pairs.push({ a: DOMINUS[i].name, b: DOMINUS[j].name, n: l.mainCopies, e: l.extra.length });
    }
    out.append(h("section.card-box", h("h3", "Two Dominus in the same Duel"), h("p.muted.small", "The locks add up."),
      h("table.hdpc-table", pairs.sort((a, b) => a.n - b.n || a.e - b.e).map((p) => h("tr", h("td", `${p.a} + ${p.b}`), h("td", p.n || p.e ? `${p.n} Main · ${p.e} Extra locked` : "Free"))))));
  }

  const list = deckList({ decks, max: 1, title: "Your deck", onChange: compute });
  compute();
  return h("div.tool-grid",
    h("div.tool-col", list.el),
    h("div.tool-col.wide", out, h("section.card-box", h("h3", "The rules"), h("p.muted.small", "Activated from the hand, a Dominus card stops you from activating the effects of monsters of some Attributes for the rest of the Duel; Set and activated normally it locks nothing. A monster is locked if its Attribute is locked and it has an activated effect: Normal Monsters, continuous effects and Pendulum effects are not, and Summoning or using a monster as Material stays allowed."))));
}
