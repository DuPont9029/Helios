// Deck Restrictions Analyzer: le restrizioni delle carte di un mazzo e le carte che rendono ingiocabili
// (src/data/deck-restrictions.js).
import { h, clear, icon } from "../dom.js";
import { miniCards } from "../card.js";
import { openDeckViewer } from "../editor.js";
import { getCard } from "../../data/db.js";
import { analyzeDeck, describe } from "../../data/deck-restrictions.js";
import { toolPage, toolIndex, cardRow, deckList, activeDeck, pct } from "./common.js";

/** Le restrizioni del mazzo come elenco di riquadri (anche per il deck builder). */
export function restrictionsView(deck) {
  const list = analyzeDeck(deck, toolIndex(), getCard);
  if (!list.length) return h("p.muted", "No restriction found in this deck: its cards don't stop you from Summoning, activating or searching.");
  return h("div.tool-rows",
    list.map((x) => {
      const locked = [...x.locked.main, ...x.locked.extra];
      const plural = describe(x.r).replace(/\bmonster$/, "monsters").replace(/\bmonster\b(?=,| or)/, "monsters");
      return h("section.card-box.tool-restr",
        cardRow(x.source,
          h("div.tool-tags",
            h(`span.tag.dur-${x.r.duration}`, x.r.durationLabel),
            x.r.dominus ? h("span.tag", "If activated from the hand") : null,
            x.r.readable ? h(`span.tag${x.lockedCopies ? ".solid" : ""}`, x.lockedCopies ? `${x.lockedCopies} cards locked · ${pct(x.share)} of the deck` : "Locks nothing in this deck") : h("span.tag", "Read on the card")),
          h("div.tool-restr-what", icon("block"), " You cannot: ", h("b", plural)),
          h("q.tool-quote", x.r.text),
          locked.length
            ? h("div.tool-locked",
                miniCards(locked.slice(0, 14).map((l) => l.code)),
                locked.length > 14 ? h("small.muted", ` +${locked.length - 14}`) : null,
                h("button.btn.small.ghost", {
                  onclick: () => openDeckViewer({ main: deck.main, extra: deck.extra, side: deck.side, title: `${getCard(x.source)?.name}: locked cards`, subtitle: plural, marks: new Map(locked.map((l) => [l.code, { kind: "short", count: l.copies }])), legend: "Outlined in red: the cards this restriction makes unplayable (in the turn or Duel it lasts)." }),
                }, icon("visibility"), " In the deck"))
            : null));
    }));
}

export function showRestrictions(app) {
  const decks = [];
  const a = activeDeck();
  if (a) decks.push(a);
  const out = h("div.tool-results");
  const paint = () => {
    clear(out);
    if (!decks[0]) return out.append(h("p.muted", "Choose a deck."));
    out.append(restrictionsView(decks[0]));
  };
  const list = deckList({ decks, max: 1, title: "Deck", onChange: paint });
  toolPage(app, "Deck Restrictions", "Which cards of your deck lock you out",
    h("div.tool-grid",
      h("div.tool-col", list.el),
      h("div.tool-col.wide", out, h("section.card-box", h("h3", "How it reads the cards"), h("p.muted.small", "Every \"you cannot …\" of the deck is read from the English text: Special Summon (also from the Extra Deck), Normal Summon, activating effects, searching the Deck, Battle Phase. The scope (\"except WATER monsters\", \"the effects of LIGHT monsters\") is checked on your Main and Extra Deck. Once per turn limits and locks on a single card name are left out; a scope too specific to read is marked \"Read on the card\"."), h("p.muted.small", "\"Whole turn\" (the turn you activate) also forbids what you already did before; \"Rest of the turn\" starts after the card resolves.")))));
  paint();
}
