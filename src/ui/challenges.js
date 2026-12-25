// Pagina "Challenges" (solo con settings.rarities): le carte di un mazzo e la strada verso le rarità, in una schermata:
// a sinistra una griglia fitta, a destra la carta scelta. Disegno fatto con Google Stitch.
import { h, clear, icon } from "./dom.js";
import { cardFace } from "./card.js";
import { applyRarity, rarityChip, progressBar } from "./rarity.js";
import { getCard } from "../data/db.js";
import { settings } from "../data/settings.js";
import { loadDecks } from "../deck/deck.js";
import { RARITIES, WIN_POINTS, activeCards, nextRarity, progressOf, rarityFor, usedCards } from "../data/challenges.js";

const left = (c) => (nextRarity(c.p)?.points ?? Infinity) - c.p;
const SORTS = {
  close: ["Closest to next rarity", (a, b) => left(a) - left(b) || b.p - a.p],
  rarity: ["Highest rarity", (a, b) => b.p - a.p],
  used: ["Most used", (a, b) => b.n - a.n],
};
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function showChallenges(app) {
  const root = clear(app.root);
  const decks = loadDecks();
  let deck = decks.find((d) => d.id === settings.lastDeck) ?? decks[0];
  let filter = "active";
  let sort = "close";
  let picked = null; // codice della carta nel riquadro
  const stats = h("span.rar-stats");
  const filters = h("div.rar-filters");
  const grid = h("div.rar-grid");
  const detail = h("aside.rar-detail");
  const help = `Win a Duel: +${WIN_POINTS.online} online, +${WIN_POINTS.cpu} against the CPU, for every card you Summoned, Set or activated.`;

  /** Riquadro della carta; preview = rarità da provare sull'immagine (passando sui rombi della scala). */
  const paintDetail = (c) => {
    if (!c) return clear(detail).append(h("p.muted.small", help));
    const now = rarityFor(c.p);
    const next = nextRarity(c.p);
    const face = h("div.rar-big");
    const chip = h("div.rar-now");
    const show = (r, preview = false) => {
      face.replaceChildren(applyRarity(cardFace(c.code), r?.id));
      chip.replaceChildren(rarityChip(r), ...(preview ? [h("small.muted", plural(r.points, "point"))] : []));
    };
    show(now);
    const pip = (r) => {
      const on = c.p >= r.points;
      const text = `${r.name}: ${plural(r.points, "point")}${on ? ", unlocked" : ""}`;
      return h(`button.rar-pip.c-${r.id}${on ? ".on" : ""}${r === next ? ".next" : ""}`, {
        title: text, "aria-label": text,
        onpointerenter: (e) => e.pointerType === "mouse" && show(r, true), onclick: () => show(r, true),
      }, h("i"));
    };
    clear(detail).append(
      face,
      h("div.rar-info",
        h("b.rar-name", getCard(c.code).name),
        chip,
        progressBar(c.p),
        h("small", next ? `${c.p} / ${next.points} to ${next.name}` : "Highest rarity unlocked"),
        h("small.muted", `Used in ${plural(c.n, "Duel")}`),
        h("div.rar-pips", { onpointerleave: (e) => e.pointerType === "mouse" && show(now) }, RARITIES.map(pip)),
        h("p.muted.small.rar-help", help)));
  };

  const render = () => {
    const progress = deck ? progressOf(deck) : null;
    const all = deck ? usedCards(deck, progress) : [];
    const active = activeCards(all);
    const lists = { active, done: all.filter((c) => !active.includes(c)), all };
    stats.textContent = progress ? `${plural(progress.wins, "win")} / ${plural(progress.duels, "Duel")}` : "";
    filters.replaceChildren(...[["active", "In progress"], ["done", "Complete"], ["all", "All"]].map(([k, label]) =>
      h(`button.rar-filter${filter === k ? ".on" : ""}`, { "aria-pressed": String(filter === k), onclick: () => { filter = k; render(); } }, label, h("span", lists[k].length))));
    const list = [...lists[filter]].sort(SORTS[sort][1]);
    if (!list.some((c) => c.code === picked)) picked = list[0]?.code ?? null;
    const cells = new Map();
    const pick = (c) => {
      cells.get(picked)?.classList.remove("on");
      picked = c.code;
      cells.get(picked)?.classList.add("on");
      paintDetail(c);
    };
    grid.replaceChildren(...list.map((c) => {
      const next = nextRarity(c.p);
      const cell = h(`button.rar-cell${c.code === picked ? ".on" : ""}`, { title: getCard(c.code).name, onclick: () => pick(c) },
        applyRarity(cardFace(c.code), rarityFor(c.p)?.id), progressBar(c.p), h("small", next ? `${c.p}/${next.points}` : "MAX"));
      cells.set(c.code, cell);
      return cell;
    }));
    if (!list.length) {
      const [title, text] = !deck ? ["No Decks", "Create a Deck in the Deck Editor."]
        : !all.length ? ["No challenges yet", "Play a Duel with this Deck, online or against the CPU: the cards you use appear here."]
        : filter === "done" ? ["No complete cards", "A card is complete when it reaches the highest rarity."]
        : ["Every challenge is complete", "Use other cards of this Deck to get new ones."];
      grid.append(h("div.replay-empty", icon("swords"), h("b", title), h("span.muted.small", text)));
    }
    paintDetail(list.find((c) => c.code === picked));
  };

  const deckSelect = h("select.select", { "aria-label": "Deck", onchange: (e) => { deck = decks.find((d) => d.id === e.target.value); render(); } },
    decks.map((d) => h("option", { value: d.id, selected: d.id === deck?.id }, d.name)));
  const sortSelect = h("select.select", { "aria-label": "Sort", onchange: (e) => { sort = e.target.value; render(); } },
    Object.entries(SORTS).map(([k, [label]]) => h("option", { value: k }, label)));
  root.append(h("div.page.challenges",
    h("div.page-head", h("button.btn.ghost.round.page-back", { title: "Menu (right-click)", onclick: () => app.home() }, icon("chevron_left")), h("h1", "Challenges"), stats, h("div.page-tools", deckSelect)),
    h("div.rar-body", h("section.rar-main", h("div.rar-bar-top", filters, sortSelect), grid), detail)));
  render();
}
