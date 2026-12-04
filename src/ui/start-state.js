// Mano e board di partenza in Vs CPU e Test Duel: le carte si scelgono nella schermata del deck builder
// (openCardCollector, come lo stato di partenza del Combo Trainer) e si passano al motore con cfg.top, cfg.handSize
// e cfg.place (vedi DuelEngine.start). L'ultima scelta resta in settings.localStart.
import { h, icon, scrollText } from "./dom.js";
import { miniCards } from "./card.js";
import { openCardCollector } from "./editor.js";
import { alertModal } from "./modal.js";
import { settings } from "../data/settings.js";
import { getCard, cardName, isExtraDeckCard } from "../data/db.js";
import { LOC, POS } from "../core/constants.js";
import { ZONES, POSITIONS, isXyz, fieldFrom, cleanField, placeField } from "./board-setup.js";

const SIDES = ["me", "opp"];
// banishedDown: le carte bandite coperte (nel deck builder stanno nella stessa parte delle bandite scoperte).
const KEYS = ["hand", "field", "gy", "banished", "banishedDown"];
const emptySide = () => ({ hand: [], field: [], gy: [], banished: [], banishedDown: [] });
const empty = () => ({ me: emptySide(), opp: emptySide() });

const codes = (v) => (Array.isArray(v) ? v.filter((c) => Number.isInteger(c) && c > 0) : []);
// field: [{ code, zone, pos, mats? }] (vedi board-setup.js); le scelte salvate prima erano solo i codici.
function clean(s) {
  const out = empty();
  for (const side of SIDES) for (const k of KEYS) out[side][k] = k === "field" ? cleanField(s?.[side]?.[k]) : codes(s?.[side]?.[k]);
  return out;
}
const count = (s) => SIDES.reduce((n, side) => n + KEYS.reduce((m, k) => m + s[side][k].length, 0), 0);

const noExtra = (card) => card && !isExtraDeckCard(card);

/**
 * Riquadro del setup: pulsante che apre la scelta, riepilogo con le carte e "Clear".
 * labels: { me, opp } (es. "You" / "CPU"). read(): lo stato scelto, o null se è vuoto.
 */
export function startStateBox({ labels = { me: "You", opp: "Opponent" } } = {}) {
  let state = clean(settings.localStart);
  const summary = h("div.start-state-sum");
  const box = h("div.field.start-state", h("span", "Starting hand and board"), summary);
  const paint = () => {
    const n = count(state);
    const row = (side) => {
      const s = state[side];
      const parts = [["Hand", s.hand], ["GY", s.gy]].filter(([, l]) => l.length);
      const banished = s.banished.length + s.banishedDown.length;
      return parts.length || banished || s.field.length ? h("div.start-state-row", h("b", labels[side]),
        parts.map(([l, list]) => h("span.start-state-part", h("span.muted.small", `${l} ${list.length}`), miniCards(list))),
        banished ? h("span.start-state-part", h("span.muted.small", `Banished ${banished}`), banishedList(s)) : null,
        s.field.length ? h("div.start-state-field", h("span.muted.small", `Field ${s.field.length}: zone, position and Xyz Materials`), fieldList(s.field)) : null) : null;
    };
    summary.replaceChildren(
      ...[n ? null : h("span.muted.small", "Normal start: shuffled Decks and a random hand. Choose cards to start with a precise hand, or with cards already on the field, in the GY or banished."),
        row("me"), row("opp"),
        h("div.row",
          h("button.btn.small", { type: "button", onclick: edit }, icon("style"), n ? " Edit in the Deck Builder" : " Choose in the Deck Builder"),
          n ? h("button.btn.small.ghost", { type: "button", onclick: () => { state = empty(); settings.localStart = null; paint(); } }, "Clear") : null),
      ].filter(Boolean));
  };
  const save = () => { settings.localStart = count(state) ? state : null; paint(); };
  /** Carte sul campo: zona, posizione (Attacco, Difesa, coperta) e, per gli Xyz, i materiali sotto. */
  function fieldList(list) {
    return h("div.setup-field", list.map((x, i) => {
      const zone = h("select.select", { title: "Zone" }, ZONES.map(([z, l]) => h("option", { value: z, disabled: z !== x.zone && list.some((y) => y.zone === z) }, l)));
      zone.value = x.zone;
      zone.addEventListener("change", () => { x.zone = zone.value; if (x.zone[0] !== "m") delete x.mats; save(); });
      const pos = h("select.select", { title: "Position" }, POSITIONS.map(([p, l]) => h("option", { value: p }, l)));
      pos.value = x.pos;
      pos.addEventListener("change", () => { x.pos = pos.value; save(); });
      const mats = isXyz(x.code) && x.zone[0] === "m"
        ? h("button.btn.small.ghost.setup-mats", { type: "button", title: "Xyz Materials under this monster (in the Deck Builder)", onclick: () => editMats(x) },
          icon("layers"), x.mats?.length ? [miniCards(x.mats), ` ${x.mats.length} material${x.mats.length > 1 ? "s" : ""}`] : " Materials")
        : null;
      return h("div.setup-field-row",
        h("span.setup-field-name", { title: cardName(x.code) }, miniCards([x.code]), scrollText(cardName(x.code))),
        zone, pos,
        h("button.btn.small.ghost", { type: "button", title: "Remove", onclick: () => { list.splice(i, 1); save(); } }, icon("close")),
        mats);
    }));
  }
  async function editMats(x) {
    const v = await openCardCollector({ title: cardName(x.code), subtitle: "Xyz Materials", parts: [{ key: "mats", label: "Materials", cards: x.mats ?? [], max: 10, hint: "the cards under this Xyz Monster at the start" }], active: "mats" });
    if (!v) return;
    const mats = codes(v.mats);
    if (mats.length) x.mats = mats;
    else delete x.mats;
    save();
  }
  /** Carte bandite: l'occhio le gira (scoperta / coperta), × le toglie. */
  function banishedList(s) {
    const chip = (code, i, down) =>
      h(`span.chip.banished-chip${down ? ".down" : ""}`, miniCards([code]), cardName(code),
        h("button.chip-btn", {
          type: "button",
          title: down ? "Face-down: click to banish it face-up" : "Face-up: click to banish it face-down",
          onclick: () => { (down ? s.banishedDown : s.banished).splice(i, 1); (down ? s.banished : s.banishedDown).push(code); save(); },
        }, icon(down ? "visibility_off" : "visibility")),
        h("button.chip-btn", { type: "button", title: "Remove", onclick: () => { (down ? s.banishedDown : s.banished).splice(i, 1); save(); } }, "×"));
    return h("div.setup-list", s.banished.map((code, i) => chip(code, i, false)), s.banishedDown.map((code, i) => chip(code, i, true)));
  }
  async function edit() {
    const part = (side, k, label, extra = {}) => ({ key: `${side}_${k}`, label: `${labels[side]}: ${label}`, cards: state[side][k], ...extra });
    const banishedPart = (side) => part(side, "banished", "banished", { cards: [...state[side].banished, ...state[side].banishedDown], hint: "face-up; the eye in the summary turns a card face-down" });
    const parts = SIDES.flatMap((side) => [
      part(side, "hand", "starting hand", { filter: noExtra, max: 20, hint: "always in the opening hand; the rest of the hand is drawn as usual" }),
      part(side, "field", "field", { cards: state[side].field.map((x) => x.code), max: 13, hint: "zone, position (Attack, Defense or face-down) and Xyz Materials: in the summary after closing" }),
      part(side, "gy", "GY"),
      banishedPart(side),
    ]);
    const v = await openCardCollector({ title: "Starting hand and board", subtitle: "The cards come from the Decks when they have them, otherwise they are added", parts, active: "me_hand", sortable: true });
    if (!v) return;
    const next = empty();
    for (const side of SIDES) {
      for (const k of ["hand", "gy"]) next[side][k] = codes(v[`${side}_${k}`]);
      // il campo tiene zona, posizione e materiali delle carte che c'erano già
      const { field, dropped } = fieldFrom(state[side].field, codes(v[`${side}_field`]));
      next[side].field = field;
      if (dropped) alertModal("Field", `${dropped} card${dropped > 1 ? "s" : ""} not placed: all zones are already used.`);
      // restano coperte tante copie quante lo erano prima
      const down = [...state[side].banishedDown];
      for (const code of codes(v[`${side}_banished`])) {
        const i = down.indexOf(code);
        if (i >= 0) next[side].banishedDown.push(...down.splice(i, 1));
        else next[side].banished.push(code);
      }
    }
    state = next;
    settings.localStart = count(state) ? state : null;
    paint();
  }
  paint();
  return { el: box, read: () => (count(state) ? clean(state) : null) };
}

/**
 * Configurazione del duello con lo stato di partenza. decks: i mazzi in ordine di turno; me: l'indice del giocatore
 * "me" (giocatore 1 nel Test Duel); hand: le carte della mano di partenza normali.
 * Le carte già in gioco si tolgono dal mazzo (una copia, se c'è), quelle della mano vanno in cima.
 */
export function startDuelConfig(state, { decks, me, hand }) {
  const out = { decks: decks.map((d) => ({ main: [...d.main], extra: [...d.extra] })), top: [null, null], handSize: [hand, hand], place: [] };
  for (const side of SIDES) {
    const p = side === "me" ? me : 1 - me;
    const s = state[side];
    const d = out.decks[p];
    const drop = (code) => {
      const list = isExtraDeckCard(getCard(code)) ? d.extra : d.main;
      const i = list.indexOf(code);
      if (i >= 0) list.splice(i, 1);
    };
    const placed = [...placeField(p, s.field),
      ...s.gy.map((code) => ({ player: p, code, location: LOC.GRAVE, sequence: 0, position: POS.FACEUP_ATTACK })),
      ...s.banished.map((code) => ({ player: p, code, location: LOC.REMOVED, sequence: 0, position: POS.FACEUP_ATTACK })),
      ...s.banishedDown.map((code) => ({ player: p, code, location: LOC.REMOVED, sequence: 0, position: POS.FACEDOWN }))];
    // i materiali Xyz (OVERLAY) escono anche loro dal mazzo
    for (const c of placed) drop(c.code);
    out.place.push(...placed);
    if (s.hand.length) {
      out.top[p] = [...s.hand];
      out.handSize[p] = Math.max(hand, s.hand.length);
    }
  }
  return out;
}
