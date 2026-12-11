// Card Tools: pezzi comuni alle schermate (pagina, scelta dei mazzi, meta della settimana, righe con le carte).
import { h, clear, icon } from "../dom.js";
import { cardFace } from "../card.js";
import { openModal, alertModal, toast } from "../modal.js";
import { openDeckBoxChooser, openDeckViewer } from "../editor.js";
import { db, getCard } from "../../data/db.js";
import { settings } from "../../data/settings.js";
import { loadDecks, parseDeckText, deckCover, banlistByName } from "../../deck/deck.js";
import { buildIndex } from "../../data/card-text.js";
import { usePrecomputed } from "../../data/deck-restrictions.js";
import { currentMeta, reloadMeta } from "../../data/meta.js";

let index = null;
/** Indice di nomi e archetipi del database (una volta sola). */
export function toolIndex() {
  if (!index || index.list !== db.list) {
    index = buildIndex(db.list, db.strings.setname);
    usePrecomputed(db.restrictions);
  }
  return index;
}

/** Pagina di uno strumento: intestazione con il ritorno al menu Card Tools. */
export function toolPage(app, title, sub, ...body) {
  const root = clear(app.root);
  const page = h(
    "div.page.hdpc.tools",
    h("div.page-head", h("button.btn.ghost.round.page-back", { title: "Back (right-click)", onclick: () => app.home("tools") }, icon("chevron_left")), h("h1", title, h("small.page-sub", sub))),
    ...body
  );
  root.append(page);
  return page;
}

export const pct = (p) => `${Math.round(p * 100)}%`;

/** Riga di una carta: immagine, nome e quello che segue (testo, etichette). */
export function cardRow(code, ...rest) {
  const c = getCard(code);
  return h("div.tool-card-row", h("div.tool-card-img", cardFace(code)), h("div.tool-card-info", h("b", c?.name ?? `#${code}`), ...rest));
}

/** Banlist del formato del meta (TCG/OCG): la più recente con quel nome. */
export function formatBanlist(format = settings.metaFormat || "TCG") {
  return db.banlists.find((b) => new RegExp(`\\b${format}\\b`, "i").test(b.name) && !/traditional|genesys|speed|rush/i.test(b.name)) ?? null;
}
export { banlistByName };

/** Mazzi del meta come deck box: { name, main, extra, side, note, meta }. */
export function metaDecks(format = settings.metaFormat || "TCG") {
  const m = currentMeta(format);
  return (m?.decks ?? []).map((d) => ({
    name: d.name,
    main: d.main,
    extra: d.extra,
    side: d.side,
    note: `${pct(d.share)} of the meta${d.placement ? ` · place ${d.placement}` : ""}${d.missing?.length ? " · incomplete" : ""}`,
    meta: d,
  }));
}

/** Barra del meta: formato, data, ricarica attraverso il proxy delle impostazioni. onChange: il meta è cambiato. */
export function metaBar(onChange) {
  const el = h("div.tool-meta");
  const paint = () => {
    const format = settings.metaFormat || "TCG";
    const m = currentMeta(format);
    const missing = (m?.decks ?? []).filter((d) => d.missing?.length).length;
    clear(el).append(
      h("span.tool-meta-label", icon("trending_up"), " Meta of the week"),
      h("div.tool-seg", ["TCG", "OCG"].map((f) => h(`button.btn.small${f === format ? ".primary" : ".ghost"}`, { onclick: () => { settings.metaFormat = f; paint(); onChange?.(); } }, f))),
      h("span.muted.small", m ? `${m.decks.length} decks from ${m.source} · ${new Date(m.built).toLocaleDateString()}${missing ? ` · ${missing} incomplete (cards not in the database yet)` : ""}` : "Not downloaded yet"),
      h("button.btn.small.ghost", {
        title: "Download the meta again from yugiohmeta.com through the CORS proxy of Settings → Card Tools",
        onclick: async (e) => {
          const b = e.currentTarget;
          b.disabled = true;
          try {
            await reloadMeta(format, (msg) => (b.textContent = msg));
            toast("Meta updated");
            paint();
            onChange?.();
          } catch (err) {
            alertModal("Reload the meta", err.message);
            paint();
          }
        },
      }, icon("refresh"), " Reload")
    );
  };
  paint();
  return el;
}

/** Decklist incollata: ydke://, .ydk, codice Omega o lista per nome. */
export async function pasteDeck() {
  const area = h("textarea.input.combo-code", { rows: 6, placeholder: "ydke://…, a .ydk, an Omega code or a card list" });
  const text = await openModal({
    title: "Paste a Deck",
    body: [area],
    actions: [{ label: "Cancel", value: null }, { label: "Use", primary: true, onClick: (close) => close(area.value) }],
  }).result;
  if (!text) return null;
  try {
    const { deck, missing } = await parseDeckText(text, "Pasted Deck");
    if (!deck.main.length && !deck.extra.length) throw new Error("The deck is empty: no card codes found.");
    if (missing.length) toast(`Unknown cards: ${missing.slice(0, 5).join(", ")}${missing.length > 5 ? "…" : ""}`, { kind: "error", ms: 5000 });
    return deck;
  } catch (e) {
    alertModal("Paste a Deck", e.message);
    return null;
  }
}

/**
 * Elenco dei mazzi scelti (avversari o il proprio), con i bottoni per aggiungerne: i tuoi mazzi, il meta, una lista
 * incollata. decks: array condiviso col chiamante; max; onChange dopo ogni modifica.
 */
export function deckList({ decks, max, onChange, meta = true, title = "Decks" }) {
  const el = h("section.card-box.tool-decks");
  const add = (list) => {
    for (const d of list) if (decks.length < max) decks.push({ name: d.name, main: [...d.main], extra: [...(d.extra ?? [])], side: [...(d.side ?? [])], note: d.note ?? "", meta: d.meta ?? null });
    paint();
    onChange();
  };
  const pick = async (source) => {
    const free = max - decks.length;
    if (free <= 0 && max > 1) return toast(`Up to ${max} decks: remove one first`);
    if (max === 1) decks.length = 0;
    const all = source === "meta" ? metaDecks() : loadDecks();
    if (!all.length) return toast(source === "meta" ? "No meta decks: reload the meta first" : "No decks yet: build one in the Deck editor");
    const picked = await openDeckBoxChooser({ decks: all, max: Math.max(1, max === 1 ? 1 : free), title: source === "meta" ? "Meta decks" : "Your decks", subtitle: source === "meta" ? `Meta of the week · ${settings.metaFormat || "TCG"}` : "", label: title });
    if (picked?.length) add(picked.map((i) => all[i]));
  };
  const paint = () => {
    clear(el).append(
      h("div.tool-decks-head", h("h3", title), h("span.muted.small", max > 1 ? `${decks.length}/${max}` : ""), h("div.spacer"),
        h("button.btn.small", { onclick: () => pick("mine") }, icon("inventory_2"), " My decks"),
        meta ? h("button.btn.small", { onclick: () => pick("meta") }, icon("trending_up"), " Meta") : null,
        h("button.btn.small", { onclick: async () => { const d = await pasteDeck(); if (d) { if (max === 1) decks.length = 0; add([d]); } } }, icon("content_paste"), " Paste"),
        max > 1 && decks.length ? h("button.btn.small.ghost", { title: "Remove all", onclick: () => { decks.length = 0; paint(); onChange(); } }, icon("delete")) : null),
      decks.length
        ? h("div.tool-deck-chips", decks.map((d, i) => h("div.tool-deck-chip",
            h("div.tool-deck-cover", cardFace(deckCover(d))),
            h("div.tool-deck-name", h("b", d.name), h("small.muted", `${d.main.length} · ${d.extra.length}${d.note ? ` · ${d.note}` : ""}`)),
            h("button.btn.ghost.round.small", { title: "See the decklist", onclick: () => openDeckViewer({ main: d.main, extra: d.extra, side: d.side, title: d.name, subtitle: d.note }) }, icon("visibility")),
            h("button.btn.ghost.round.small", { title: "Remove", onclick: () => { decks.splice(i, 1); paint(); onChange(); } }, icon("close")))))
        : h("p.muted.small", max > 1 ? "No decks: add the meta decks, yours, or paste a list." : "Choose one of your decks, a meta deck, or paste a list.")
    );
  };
  paint();
  return { el, paint };
}

/** Il mazzo attivo dell'utente (quello dei duelli), come punto di partenza. */
export function activeDeck() {
  const all = loadDecks();
  const d = all.find((x) => x.id === settings.lastDeck) ?? all[0];
  return d ? { name: d.name, main: [...d.main], extra: [...d.extra], side: [...d.side], note: "" } : null;
}

/** Conteggio delle copie di un mazzo. */
export const copies = (list, code) => list.filter((x) => x === code).length;

/** Marchi per openDeckViewer: le carte indicate evidenziate in tutte le copie. */
export function marksOf(codes, kind, deck) {
  const m = new Map();
  for (const code of codes) m.set(code, { kind, count: copies([...deck.main, ...deck.extra, ...(deck.side ?? [])], code) });
  return m;
}
