// How to get any card: le carte che aggiungono alla mano, Evocano, mandano al GY o posizionano una carta prendendola
// dal Deck o dall'Extra Deck (src/data/card-access.js), divise per quanto sono dedicate.
import { h, clear, icon } from "../dom.js";
import { cardFace } from "../card.js";
import { openCardCollector, openDeckViewer } from "../editor.js";
import { getCard, isExtraDeckCard } from "../../data/db.js";
import { waysToGet, ACCESS_ACTIONS, ACCESS_GROUPS } from "../../data/card-access.js";
import { toolPage, toolIndex, cardRow, deckList } from "./common.js";

const KEY = "ygoweb.tools.access";
const PAGE = 24;

export function showCardAccess(app) {
  let target = +localStorage.getItem(KEY) || 0;
  let action = "all";
  const only = []; // un mazzo: solo le sue carte
  const open = new Set(); // gruppi aperti per intero
  const pickBox = h("section.card-box.tool-target");
  const filters = h("div.tool-chips");
  const results = h("div.tool-results");

  const choose = async () => {
    const v = await openCardCollector({ title: "How to get any card", subtitle: "Choose the card you want to get", parts: [{ key: "card", label: "Card", cards: target ? [target] : [], max: 1 }], noBanlist: true });
    const code = v?.card?.[0];
    if (!code) return;
    target = code;
    localStorage.setItem(KEY, String(code));
    open.clear();
    paint();
  };

  function paint() {
    const c = target ? getCard(target) : null;
    clear(pickBox).append(
      c ? h("div.tool-target-card", cardFace(target)) : "",
      h("div.tool-target-info",
        h("h3", c ? c.name : "Choose a card"),
        h("p.muted.small", "Every card whose text adds it to the hand, Special Summons it, sends it to the GY or places it, taking it from the Deck (or the Extra Deck). Cards that only take it back from the GY or banishment are not counted."),
        h("button.btn.primary", { onclick: choose }, icon("search"), c ? " Another card" : " Choose a card"))
    );
    clear(filters);
    clear(results);
    if (!c) return;
    const idx = toolIndex();
    const deck = only[0];
    const set = deck ? new Set([...deck.main, ...deck.extra, ...deck.side]) : null;
    const all = waysToGet(c, idx, { only: set });
    const ways = action === "all" ? all : all.filter((w) => w.action === action);
    filters.append(
      ...[["all", "All"], ...Object.entries(ACCESS_ACTIONS)].map(([k, label]) => {
        const n = k === "all" ? all.length : all.filter((w) => w.action === k).length;
        return h(`button.btn.small${action === k ? ".primary" : ".ghost"}`, { disabled: !n && k !== "all", onclick: () => { action = k; paint(); } }, `${label} `, h("b", String(n)));
      }),
      h("div.spacer"),
      ways.length ? h("button.btn.small", {
        title: "All these cards in the Deck Builder screen",
        onclick: () => {
          const codes = [...new Set(ways.map((w) => w.card.code))];
          openDeckViewer({ main: codes.filter((x) => !isExtraDeckCard(getCard(x))), extra: codes.filter((x) => isExtraDeckCard(getCard(x))), title: `Ways to get ${c.name}`, subtitle: `${codes.length} cards${deck ? ` in ${deck.name}` : ""}` });
        },
      }, icon("view_module"), " See as a decklist") : ""
    );
    if (!ways.length) results.append(h("p.muted", deck ? `No card of ${deck.name} can get ${c.name} from the Deck.` : `No card gets ${c.name} from the Deck.`));
    for (const [g, title, help] of ACCESS_GROUPS) {
      const list = ways.filter((w) => w.group === g);
      if (!list.length) continue;
      const shown = open.has(g) ? list : list.slice(0, PAGE);
      results.append(h("section.card-box.tool-group",
        h("div.tool-group-head", h("h3", title), h("b.tool-count", String(list.length))),
        h("p.muted.small", help),
        h("div.tool-rows", shown.map((w) => cardRow(w.card.code,
          h("div.tool-tags", h(`span.tag.act-${w.action}`, ACCESS_ACTIONS[w.action]), h("span.tag", `from the ${w.from.filter((z) => z === "deck" || z === "extra").map((z) => (z === "deck" ? "Deck" : "Extra Deck")).join(" / ")}`)),
          h("q.tool-quote", w.text)))),
        list.length > shown.length ? h("button.btn.small.ghost", { onclick: () => { open.add(g); paint(); } }, `Show all (${list.length})`) : null));
    }
  }

  const decks = deckList({ decks: only, max: 1, title: "Only the cards of a deck (optional)", onChange: () => paint() });
  toolPage(app, "How to get any card", "Searchers, Summoners and senders of a card, read from the card texts", h("div.tool-grid", h("div.tool-col", pickBox, decks.el), h("div.tool-col.wide", filters, results)));
  paint();
}
