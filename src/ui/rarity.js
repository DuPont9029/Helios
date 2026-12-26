// Rarità delle carte (data/challenges.js): effetti foil disegnati in CSS sopra l'immagine (styles/rarity.css) e
// riepilogo dei progressi a fine duello.
import { h } from "./dom.js";
import { cardFace } from "./card.js";
import { getCard } from "../data/db.js";
import { TYPE } from "../core/constants.js";
import { RARITIES, rarityFor, nextRarity } from "../data/challenges.js";
import "../styles/rarity.css";

// Strati di ogni rarità (rarity.css): solo quelli che usa, il campo ridisegna le carte a ogni mossa.
const LAYERS = {
  super: ["art"], starfoil: ["all"], parallel: ["all"], ultra: ["art"], gold: ["art", "box"], millennium: ["all"], pharaoh: ["art", "all"],
  secret: ["art"], prismatic: ["art"], ultimate: ["art", "box"], collector: ["art", "all"], ghost: ["art", "all"], starlight: ["all"], qcsr: ["all"],
};
// Rarità con il nome in foil (colori in rarity.css: --n-*).
const NAMED = new Set(["rare", "ultra", "gold", "pharaoh", "secret", "prismatic", "ultimate", "ghost", "starlight", "qcsr"]);
// Cornici con il nome bianco (le altre l'hanno nero).
const LIGHT_NAME = ["frame-spell", "frame-trap", "frame-xyz", "frame-link"];

/**
 * Nome in foil: la stessa immagine della carta ritagliata sul nome; un filtro lascia solo le lettere e i colori vanno
 * lì, non sulla barra (rarity.css). Senza immagine si colora il nome della cornice disegnata.
 */
function foilName(el) {
  const img = el.querySelector("img");
  if (!img) return null;
  const light = LIGHT_NAME.some((c) => el.classList.contains(c));
  const copies = [h("img", { alt: "", draggable: false, hidden: true }), light ? null : h("img", { alt: "", draggable: false, hidden: true })]; // la seconda è il bordo scuro
  const show = () => copies.forEach((c) => c && ((c.src = img.currentSrc || img.src), (c.hidden = false)));
  if (img.complete && img.naturalWidth) show();
  else img.addEventListener("load", show);
  return [copies[1] && h("i.f-shade", copies[1]), h(`i.f-name${light ? ".light" : ""}`, copies[0])];
}

/** Mette sulla carta (elemento di cardFace, scoperta) l'effetto della rarità; id null = niente. Restituisce l'elemento. */
export function applyRarity(el, id) {
  if (!id || el.classList.contains("back") || !RARITIES.some((r) => r.id === id)) return el;
  el.classList.add("rarity", `r-${id}`);
  const pend = !!(getCard(+el.dataset.code)?.type & TYPE.PENDULUM); // altra cornice: riquadri in altre posizioni
  if (pend) el.classList.add("pend");
  el.append(h("span.foil", { "aria-hidden": "true" }, (LAYERS[id] ?? []).map((l) => h(`i.f-${l}`)), pend && LAYERS[id]?.includes("box") ? h("i.f-pbox") : null, NAMED.has(id) ? foilName(el) : null, id === "qcsr" ? h("div.f-25", h("span", "25")) : null));
  return el;
}

/** Rarità mostrata da una carta già disegnata, o null. */
export const shownRarity = (el) => RARITIES.find((r) => el.classList.contains(`r-${r.id}`))?.id ?? null;

export const rarityChip = (r) => h(`span.rar-chip${r ? `.c-${r.id}` : ""}`, r?.name ?? "Common");

/** Barra verso la rarità successiva. */
export function progressBar(points) {
  const next = nextRarity(points);
  const pct = next ? (points / next.points) * 100 : 100;
  return h("div.rar-bar", { title: next ? `${points} of ${next.points} points` : "Highest rarity" }, h("i", { style: { width: `${pct}%` } }));
}

/** Pannello nella schermata del risultato: le carte avanzate con questa vittoria, prima quelle con una rarità nuova. */
export function progressPanel({ cards }) {
  const gained = (c) => rarityFor(c.after) !== rarityFor(c.before);
  const max = document.documentElement.classList.contains("mobile") ? 6 : 14;
  const sorted = [...cards].sort((a, b) => gained(b) - gained(a) || b.after - a.after);
  const more = sorted.length - max;
  return h("div.rar-result",
    h("div.rar-result-head", "Deck challenges"),
    h("div.rar-result-cards", sorted.slice(0, max).map(({ code, before, after }) => {
      const r = rarityFor(after);
      const next = nextRarity(after);
      const isNew = gained({ before, after });
      return h(`div.rar-result-card${isNew ? ".new" : ""}`, { title: getCard(code)?.name ?? "" },
        applyRarity(cardFace(code), r?.id),
        h("b", isNew ? `${r.name}!` : `+${after - before}`),
        progressBar(after),
        h("small", next ? `${after}/${next.points}` : "Complete"));
    })),
    more > 0 ? h("small.muted", `+${more} more card${more === 1 ? "" : "s"}: see Challenges on the home page`) : null);
}
