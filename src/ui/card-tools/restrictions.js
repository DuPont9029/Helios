// Deck Restrictions Analyzer: le restrizioni delle carte di un mazzo e le carte che rendono ingiocabili
// (src/data/deck-restrictions.js).
import { h, clear, icon } from "../dom.js";
import { cardFace } from "../card.js";
import { openDeckViewer } from "../editor.js";
import { getCard } from "../../data/db.js";
import { analyzeDeck, describe, LOCK_TYPES } from "../../data/deck-restrictions.js";
import { toolPage, toolIndex, cardRow, deckList, activeDeck, pct } from "./common.js";

/** Riga di una carta bloccata: immagine, nome, copie, "Extra". */
const lockedRow = (l, extra) => h("div.tool-locked-row", h("div.tool-card-img", cardFace(l.code)), h("span", getCard(l.code)?.name ?? `#${l.code}`), l.copies > 1 ? h("b", `×${l.copies}`) : "", extra ? h("span.tag", "Extra") : "");

/** La decklist nel deck builder con le etichette "Imposes · …" / "Locked · …" sotto le carte. */
export function restrictionsOverview(deck, list = analyzeDeck(deck, toolIndex(), getCard)) {
  const tags = new Map();
  const add = (code, kind, type) => {
    const text = `${kind === "imposes" ? "Imposes" : "Locked"} · ${LOCK_TYPES[type]}`;
    const arr = tags.get(code) ?? [];
    if (!arr.some((t) => t.text === text)) arr.push({ text, kind, type });
    tags.set(code, arr);
  };
  for (const x of list) {
    add(x.source, "imposes", x.type);
    for (const l of [...x.locked.main, ...x.locked.extra]) add(l.code, "locked", x.type);
  }
  const types = Object.keys(LOCK_TYPES).filter((t) => list.some((x) => x.type === t));
  openDeckViewer({
    main: deck.main, extra: deck.extra, side: deck.side, title: `${deck.name}: restrictions`,
    subtitle: `${list.length} restrictions`,
    legend: "Cards that impose a restriction (blue) and cards locked by one (red). Click a type to highlight its cards.",
    tags, highlight: types.map((t) => ({ key: t, label: LOCK_TYPES[t] })),
  });
}

/** Le restrizioni del mazzo come elenco di riquadri (anche per il deck builder). */
export function restrictionsView(deck) {
  const list = analyzeDeck(deck, toolIndex(), getCard);
  if (!list.length) return h("p.muted", "No restriction found in this deck: its cards don't stop you from Summoning, activating or searching.");
  const total = (deck.main?.length ?? 0) + (deck.extra?.length ?? 0);
  return h("div.tool-rows",
    h("div.tool-chips", h("span.muted.small", `${list.length} restrictions in ${deck.name}`), h("div.spacer"), h("button.btn.small", { onclick: () => restrictionsOverview(deck, list) }, icon("view_module"), " All the deck")),
    list.map((x) => {
      const locked = [...x.locked.main.map((l) => [l, false]), ...x.locked.extra.map((l) => [l, true])];
      const what = describe(x.r).replace(/\bmonster$/, "monsters").replace(/\bmonster\b(?=,| or)/, "monsters");
      const battle = x.type === "battle";
      return h("section.card-box.tool-restr",
        cardRow(x.source,
          h("div.tool-tags",
            h("span.tag.solid", LOCK_TYPES[x.type]),
            h(`span.tag.dur-${x.r.duration}`, x.r.durationLabel),
            x.r.dominus ? h("span.tag", "If activated from the hand") : "",
            x.r.both ? h("span.tag", "Both players") : ""),
          h("div.tool-restr-what", icon("block"), " You cannot: ", h("b", what)),
          h("q.tool-quote", x.r.text)),
        !x.r.readable
          ? h("p.tool-restr-note", h("b", "To check on the card. "), "The wording of this restriction is too specific to list the cards it hits: read it on the card.")
          : battle
          ? h("p.tool-restr-note", h("b", "To check on the card. "), "A battle lock weighs on the whole turn, not on specific cards.")
          : !locked.length
          ? h("p.tool-restr-note.muted", "It locks no card of this deck.")
          : h("div.tool-restr-locked",
              h("div.tool-restr-head",
                h(`b.${x.heavy ? "heavy" : "part"}`, x.heavy ? "Heavy on this deck" : "Hits part of the deck"),
                h("span.muted", ` · ${x.lockedCopies} / ${total} copies concerned`),
                h("div.spacer"),
                h("button.btn.small.ghost", {
                  onclick: () => openDeckViewer({ main: deck.main, extra: deck.extra, side: deck.side, title: `${getCard(x.source)?.name}: locked cards`, subtitle: what, marks: new Map([[x.source, { kind: "used", count: 3 }], ...locked.map(([l]) => [l.code, { kind: "short", count: l.copies }])]), legend: "Blue: the card that imposes the restriction. Red: the cards it makes unplayable (in the turn or Duel it lasts)." }),
                }, icon("visibility"), " In the deck")),
              x.inMain && x.first ? h("p.small", `With this card in hand, you also hold a card it locks in ${pct(x.first)} of hands going 1st, ${pct(x.second)} going 2nd.`) : "",
              h("div.tool-locked-list", locked.map(([l, extra]) => lockedRow(l, extra)))));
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
