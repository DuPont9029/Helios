// Deck Editor: ricerca carte, costruzione del mazzo, banlist, import/export.
import { h, clear, download, pickFile, icon, rect, scrollText, dragAutoScroll } from "./dom.js";
import { cardFace, regionBadge } from "./card.js";
import { createDetailPanel } from "./detail.js";
import { isMobile, onLongPress, openCardSheet, mobileTabs } from "./mobile.js";
import { banlistSelect } from "./banlists.js";
import { showCustomCards } from "./custom-cards.js";
import { openModal, toast, confirmModal, promptModal, alertModal } from "./modal.js";
import { db, getCard, isExtraDeckCard, statLine } from "../data/db.js";
import { settings, artUrl } from "../data/settings.js";
import { BASE_READY, BASE_DECKS_READY, baseDecks, hideBaseDeck, restoreBaseDecks, hiddenBaseDecks } from "../data/base-content.js";
import { ATTRIBUTES, RACES, TYPE } from "../core/constants.js";
import {
  loadDecks, saveDecks, storeDeck, removeDecks, storedDeck, emptyDeck, parseDeckText, toYdk, toYdke, toOmega, toRecipe, banlistByName, cardLimit, validateDeck, sortDeckPart, OT, cardPoints, deckPoints, bannedType, artBase, artVariants, deckCover,
} from "../deck/deck.js";
import { DEFAULT_DECKS } from "../data/default-decks.js";
import { CARD_TOOLS } from "../data/features.js";

const MAX = { main: 60, extra: 15, side: 15 };

// Importa un mazzo: "clipboard" (appunti), "paste" (testo incollato a mano) o "file" (.ydk).
// Formati riconosciuti da soli: .ydk, ydke://, codice di YGO Omega, lista "3 Nome carta". Restituisce il mazzo o null.
async function importDeck(mode) {
  let text;
  let name = "Imported Deck";
  if (mode === "file") {
    const f = await pickFile(".ydk,.txt,text/plain");
    if (!f) return null;
    text = await f.text();
    name = f.name.replace(/\.(ydk|txt)$/i, "");
  } else if (mode === "clipboard") {
    try {
      text = await navigator.clipboard.readText();
    } catch {
      text = null; // permesso negato o browser senza accesso agli appunti: si incolla a mano
    }
    if (!text?.trim()) return importDeck("paste");
  } else {
    text = await pasteModal();
    if (text == null) return null;
  }
  try {
    const { deck, format, missing } = await parseDeckText(text, name);
    if (format === "omega") deck.name = "Imported Deck (Omega)";
    const total = deck.main.length + deck.extra.length + deck.side.length;
    if (!total) throw new Error("The deck is empty: no card codes found.");
    if (missing.length) alertModal("Some cards were not found", `${missing.length} card name(s) are not in the database and were skipped:\n${missing.slice(0, 15).join("\n")}`);
    toast(`Deck imported (${{ ydk: "YDK", ydke: "ydke://", omega: "Omega code", recipe: "card list" }[format]}, ${total} cards)`);
    return deck;
  } catch (e) {
    alertModal("Import failed", e.message);
    return null;
  }
}

/** Finestra con un'area di testo multiriga (un campo su una riga sola perderebbe gli a capo dei .ydk). */
function pasteModal() {
  const area = h("textarea.input.paste-area", { rows: 10, placeholder: "Paste here: Omega deck code, .ydk text, ydke:// link or a card list (e.g. \"3 Ash Blossom & Joyous Spring\")" });
  const m = openModal({
    title: "Import deck",
    className: "wide",
    body: [area, h("p.muted.small", "From YGO Omega: Deck Manager → Export → \"Clipboard code\" or \"Clipboard YDK\", then paste here.")],
    actions: [{ label: "Cancel", value: null }, { label: "Import", primary: true, onClick: (close) => close(area.value) }],
  });
  setTimeout(() => area.focus(), 30);
  return m.result.then((v) => (v == null ? null : String(v)));
}

// Colori proposti per le scatole dei mazzi (deck.boxColor); senza scelta un colore che dipende dall'id del mazzo.
const BOX_COLORS = ["#b8323c", "#d2691e", "#c9a227", "#2e8b57", "#1d8f74", "#1f5fc8", "#4b3fb8", "#6a2a9a", "#c2185b", "#26262b", "#d8d8de"];
const HEX = /^#[0-9a-f]{6}$/i;
// Base decks (e le loro copie fatte prima dei colori): il colore del Base deck con lo stesso nome
const boxColor = (deck) => (HEX.test(deck.boxColor ?? "") ? deck.boxColor : DEFAULT_DECKS.find((d) => d.name === deck.name)?.boxColor ?? `hsl(${[...String(deck.id ?? deck.name ?? "")].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) % 360, 0)} 62% 44%)`);

// Scatola del mazzo disegnata in CSS (fronte, cima e fianco allineati), con l'artwork della copertina sul fronte.
export function deckBox(deck) {
  const lead = deckCover(deck);
  const art = lead && h("img", { src: artUrl(lead), alt: "", loading: "lazy", draggable: false, onerror: (e) => e.target.remove() });
  return h("div.deck-box", { style: { "--box": boxColor(deck) } }, h("div.deck-box-top"), h("div.deck-box-side"), h("div.deck-box-front", h("div.deck-box-art", art)));
}

/** Copertina e colore della scatola del mazzo. Restituisce { cover, boxColor } o null se annullato. */
export async function customizeDeckBox(deck) {
  const draft = { ...deck, cover: deckCover(deck), boxColor: deck.boxColor ?? null };
  const preview = h("div.box-preview");
  const coverBtn = h("button.btn.cover-pick");
  const swatches = h("div.box-swatches");
  // colore libero: mentre si trascina si aggiorna solo l'anteprima (ridisegnare il selettore lo chiuderebbe)
  const custom = h("input.box-custom", { type: "color", title: "Any color", oninput: (e) => {
    draft.boxColor = e.target.value;
    preview.replaceChildren(deckBox(draft));
    swatches.querySelectorAll(".box-swatch.on").forEach((b) => b.classList.remove("on"));
  } });
  const paint = () => {
    preview.replaceChildren(deckBox(draft));
    coverBtn.replaceChildren(draft.cover ? cardFace(draft.cover) : icon("image"), h("span", draft.cover ? getCard(draft.cover)?.name ?? "" : "Choose a card"), icon("swap_horiz"));
    swatches.replaceChildren(
      h(`button.box-swatch.auto${draft.boxColor ? "" : ".on"}`, { title: "Automatic", onclick: () => { draft.boxColor = null; paint(); } }, icon("auto_awesome")),
      ...BOX_COLORS.map((c) => h(`button.box-swatch${draft.boxColor?.toLowerCase() === c ? ".on" : ""}`, { style: { background: c }, title: c, onclick: () => { draft.boxColor = c; paint(); } })),
      custom
    );
    if (HEX.test(draft.boxColor ?? "")) custom.value = draft.boxColor;
  };
  coverBtn.onclick = async () => {
    const code = await openCardChooser({ main: deck.main, extra: deck.extra, side: deck.side, title: `${deck.name}: cover`, subtitle: "Click the card to show on the deck box" });
    if (code) {
      draft.cover = code;
      paint();
    }
  };
  paint();
  const ok = await openModal({
    title: "Deck box",
    className: "box-modal",
    body: [preview, h("div.box-options", h("label.field", h("span", "Cover card"), coverBtn), h("div.field", h("span", "Color"), swatches))],
    actions: [{ label: "Cancel", value: false }, { label: "Save", primary: true, value: true }],
  }).result;
  return ok ? { cover: draft.cover, boxColor: draft.boxColor } : null;
}

/** I mazzi del giocatore; la prima volta si salvano quelli di partenza (se no avrebbero un id nuovo a ogni lettura). */
function ownDecks() {
  const list = loadDecks();
  if (list.length && !storedDeck(list[0].id)) saveDecks(list);
  return list;
}

// ------------------------------------------------------------ elenco mazzi (schermata "DECK" di MDPro3)
export function showDeckList(app) {
  const root = clear(app.root);
  let decks = ownDecks();
  let selecting = false;
  const chosen = new Set();
  const grid = h("div.decks-grid");
  const count = h("span.decks-count");
  const filter = h("input.input", { type: "search", placeholder: "Search decks", oninput: () => render() });
  const delSel = h("button.btn.danger", { hidden: true, onclick: () => remove([...chosen]) });
  const selBtn = h("button.btn", { title: "Select multiple decks to delete", onclick: () => { selecting = !selecting; chosen.clear(); render(); } });

  const open = (d) => { settings.lastDeck = d.id; showEditor(app); };

  async function remove(ids) {
    if (!ids.length) return;
    const names = decks.filter((d) => ids.includes(d.id)).map((d) => d.name);
    const ok = ids.length === 1
      ? await confirmModal("Delete deck?", `"${names[0]}" will be permanently deleted.`, "Delete", "Cancel", { danger: true })
      : await confirmModal(`Delete ${ids.length} decks?`, names.map((n) => `• ${n}`).join("\n"), "Delete", "Cancel", { danger: true });
    if (!ok || !removeDecks(ids)) return;
    decks = decks.filter((d) => !ids.includes(d.id));
    if (ids.includes(settings.lastDeck)) settings.lastDeck = decks[0]?.id ?? null;
    selecting = false;
    chosen.clear();
    toast(ids.length === 1 ? "Deck deleted" : `${ids.length} decks deleted`);
    render();
  }

  const add = (d) => {
    if (d && storeDeck(d)) open(d);
  };

  // mazzi arrivati dal backup sul profilo o cambiati in un'altra scheda mentre l'elenco è aperto
  const onSynced = () => {
    if (!grid.isConnected) return window.removeEventListener("helios-store-synced", onSynced);
    decks = ownDecks();
    render();
  };
  window.addEventListener("helios-store-synced", onSynced);

  function render() {
    const text = filter.value.trim().toLowerCase();
    count.textContent = decks.length;
    selBtn.replaceChildren(icon(selecting ? "close" : "delete_sweep"), selecting ? " Cancel" : " Delete multiple");
    selBtn.classList.toggle("toggle", selecting);
    selBtn.classList.toggle("on", selecting);
    delSel.hidden = !selecting;
    delSel.disabled = chosen.size === 0;
    delSel.replaceChildren(icon("delete"), ` Delete (${chosen.size})`);
    const tiles = decks
      .filter((d) => !text || d.name.toLowerCase().includes(text))
      .map((d) => {
        const tile = h(
          `div.deck-tile.scroll-host${d.id === settings.lastDeck ? ".active" : ""}${chosen.has(d.id) ? ".chosen" : ""}`,
          { tabIndex: 0, title: `${d.main.length} main · ${d.extra.length} extra · ${d.side.length} side` },
          deckBox(d),
          h("div.deck-tile-name", scrollText(d.name)),
          h("div.deck-tile-meta", `${d.main.length} · ${d.extra.length} · ${d.side.length}`),
          selecting
            ? h("span.deck-tile-check", icon(chosen.has(d.id) ? "check_box" : "check_box_outline_blank"))
            : h("button.deck-tile-del", { title: "Delete deck", onclick: (e) => { e.stopPropagation(); remove([d.id]); } }, icon("delete")),
          selecting
            ? null
            : h("button.deck-tile-box", {
              title: "Deck box: cover card and color",
              onclick: async (e) => {
                e.stopPropagation();
                const v = await customizeDeckBox(d);
                if (!v) return;
                const now = { ...(storedDeck(d.id) ?? d), ...v }; // le carte possono essere cambiate in un'altra scheda
                if (!now.boxColor) delete now.boxColor;
                if (!storeDeck(now)) return;
                decks = ownDecks();
                render();
              },
            }, icon("palette"))
        );
        const act = () => {
          if (!selecting) return open(d);
          chosen.has(d.id) ? chosen.delete(d.id) : chosen.add(d.id);
          render();
        };
        tile.addEventListener("click", act);
        tile.addEventListener("keydown", (e) => e.key === "Enter" && act());
        return tile;
      });
    // Mazzi base del gioco (livello base): sempre qui, anche dopo aver cancellato le proprie copie.
    // Clic = si guardano nel deck builder; "+" = una copia tra i propri mazzi, da modificare.
    const base = baseDecks()
      .filter((d) => !text || d.name.toLowerCase().includes(text))
      .map((d) => {
        const copy = (e) => {
          e.stopPropagation();
          add({ ...emptyDeck(d.name), main: [...d.main], extra: [...d.extra], side: [...d.side], boxColor: d.boxColor });
        };
        const view = () => openDeckViewer({ main: d.main, extra: d.extra, side: d.side, title: d.name, subtitle: `Base deck · ${d.level} level`, legend: BASE_READY ? "A Base deck of the game. Add a copy to your Decks to change it; the Trainer has a combo for it (Training → Trainer → Base combos)." : "A Base deck of the game. Add a copy to your Decks to change it." });
        const tile = h(
          "div.deck-tile.base.scroll-host",
          { tabIndex: 0, title: `${d.level} level · ${d.main.length} main · ${d.extra.length} extra — click to look at it` },
          deckBox(d),
          h("div.deck-tile-name", scrollText(d.name)),
          h("div.deck-tile-meta", h("span.deck-level", d.level), ` ${d.main.length} · ${d.extra.length} · ${d.side.length}`),
          h("button.deck-tile-add", { title: "Add a copy to your Decks", onclick: copy }, icon("add")),
          h("button.deck-tile-del", {
            title: BASE_READY ? "Delete this Base deck (and its Base combos)" : "Delete this Base deck",
            onclick: async (e) => {
              e.stopPropagation();
              if (!(await confirmModal("Delete Base deck?", `"${d.name}"${BASE_READY ? " and its Base combos in the Trainer" : ""} will be removed. Your copies of it stay. You can bring the Base decks back from this screen.`, "Delete", "Cancel", { danger: true }))) return;
              hideBaseDeck(d.name);
              toast("Base deck deleted");
              render();
            },
          }, icon("delete"))
        );
        tile.addEventListener("click", view);
        tile.addEventListener("keydown", (e) => e.key === "Enter" && view());
        return tile;
      });
    clear(grid).append(
      h("button.deck-tile.new", { title: "New Deck", onclick: async () => { const n = await promptModal("New Deck", "Name", "New Deck"); if (n) add(emptyDeck(n)); } }, h("span.plus", icon("add")), h("div.deck-tile-name", "New Deck")),
      ...tiles,
      // Mazzi base non ancora pronti: solo l'avviso.
      ...(!selecting && !BASE_DECKS_READY ? [h("div.decks-section", h("b", "Base decks"), h("span.muted.small", "Ready-made Decks of the game, Basic level.")), h("div.coming-soon", icon("schedule"), h("b", "Coming soon"), h("span.muted.small", "Base decks with their combos for the Trainer are on the way."))] : []),
      ...(!selecting && BASE_DECKS_READY && (base.length || hiddenBaseDecks())
        ? [
            h(
              "div.decks-section",
              h("b", "Base decks"),
              h("span.muted.small", "Ready-made Decks of the game, Basic level: look at them or add a copy to your Decks."),
              hiddenBaseDecks() ? h("button.btn.small.ghost", { title: BASE_READY ? "Bring back the deleted Base decks and their Base combos" : "Bring back the deleted Base decks", onclick: () => { restoreBaseDecks(); toast("Base decks restored"); render(); } }, icon("restore"), ` Restore deleted (${hiddenBaseDecks()})`) : null
            ),
            ...base,
          ]
        : [])
    );
  }

  root.append(
    h(
      "div.page.decks",
      h(
        "header.decks-head",
        h("button.btn.ghost.round.page-back", { title: "Menu (right-click)", onclick: () => app.home() }, icon("chevron_left")),
        h("h1", "Deck"),
        h("span.decks-num", icon("inventory_2"), count),
        h("div.spacer"),
        // Carte personalizzate (ui/custom-cards.js): si usano nei mazzi come le altre.
        h("button.btn", { title: "Make your own cards, with artwork, text and Lua script", onclick: () => showCustomCards(app) }, icon("draw"), " Custom cards"),
        h("button.btn.primary", { title: "Omega code, .ydk text, ydke:// or card list from the clipboard", onclick: async () => add(await importDeck("clipboard")) }, icon("content_paste"), " Import from clipboard"),
        h("button.btn", { onclick: async () => add(await importDeck("paste")) }, icon("edit_note"), " Paste text"),
        h("button.btn", { onclick: async () => add(await importDeck("file")) }, icon("upload_file"), " .ydk file"),
        selBtn,
        delSel
      ),
      grid,
      h("footer.decks-foot", h("span.tag.solid", "Local decks"), filter)
    )
  );
  render();
}

// Copia di lavoro di un mazzo (la bozza modificata nell'editor).
// Copia di un mazzo: tutte le parti (Main, Extra, Side e quelle delle modalità del Trainer).
const cloneDeck = (d) => ({ ...d, ...Object.fromEntries(Object.entries(d).filter(([, v]) => Array.isArray(v)).map(([k, v]) => [k, [...v]])) });
const isEmptyDeck = (d) => !d.main.length && !d.extra.length && !d.side.length;
const LONG_PRESS = 450;

/**
 * Side Deck tra i duelli di una partita al meglio di N: lo stesso deck editor in modalità limitata
 * (si spostano solo carte tra Main/Extra e Side, al massimo 15), aperto sopra il duello.
 * Restituisce il mazzo da usare nel duello successivo (il mazzo salvato non cambia), oppure
 * { surrendered: true } se il giocatore abbandona la partita da qui.
 * La promessa ha .close(value): chiude la schermata dall'esterno (es. l'avversario si è arreso).
 */
export function openSideEditor(deck, { banlist = null, allowUnofficial = false, pointCap, noLimits = false, game = 2, who = "", canSurrender = true, check = null } = {}) {
  let finish;
  const promise = new Promise((resolve) => {
    const layer = h("div.side-editor-layer");
    document.body.append(layer);
    const host = { root: layer, home() {}, onLeave: null };
    let done = false;
    finish = (v) => {
      if (done) return;
      done = true;
      host.onLeave?.();
      layer.remove();
      resolve(v);
    };
    showEditor(host, { side: { deck, banlist, allowUnofficial, pointCap, noLimits, game, who, canSurrender, check, onDone: finish } });
  });
  promise.close = (v) => finish?.(v);
  return promise;
}

/**
 * Decklist di una combo del Trainer: lo stesso deck editor, completo, su una copia della lista (Main, Extra
 * e Side), aperto sopra la pagina. I mazzi salvati non cambiano. Restituisce { main, extra, side } o null (annullato).
 */
export function openDecklistEditor(list, { title = "Decklist" } = {}) {
  return new Promise((resolve) => {
    const layer = h("div.side-editor-layer");
    document.body.append(layer);
    const host = { root: layer, home() {}, onLeave: null };
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      host.onLeave?.();
      layer.remove();
      resolve(v ? { main: [...v.main], extra: [...v.extra], side: [...v.side] } : null);
    };
    showEditor(host, { embed: { deck: { id: "combo-decklist", name: title, main: list.main ?? [], extra: list.extra ?? [], side: list.side ?? [] }, title, onDone: finish } });
  });
}

/**
 * Scelta di carte da una decklist del Trainer (mano iniziale, cima del Deck): la stessa schermata del
 * Side Deck tra i duelli. Sopra la scelta (label), sotto Main, Extra e Side Deck: un clic sposta la carta
 * nella scelta (solo carte che possono stare in mano: niente Extra Deck) e la rimette al suo posto,
 * trascinando si riordina. main/extra/side: le carte disponibili; picked: quelle già scelte.
 * block: si vedono tutte le copie ma una carta si sposta sempre insieme alle sue copie e le parti restano
 * nell'ordine del deck builder (es. i gruppi dell'HDPC, dove conta la carta e non la singola copia).
 * allowExtra: si possono scegliere anche le carte dell'Extra Deck (es. i mostri da prendere con Super Polymerization).
 * Restituisce le carte scelte (in ordine) o null (annullato).
 */
export function openDeckPicker({ main, extra = [], side = [], picked = [], title, label, max = 10, hint = "", block = false, allowExtra = false }) {
  return new Promise((resolve) => {
    const layer = h("div.side-editor-layer");
    document.body.append(layer);
    const host = { root: layer, home() {}, onLeave: null };
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      host.onLeave?.();
      layer.remove();
      resolve(v ? [...v.hand] : null);
    };
    // Le carte scelte non sono più tra quelle disponibili: si tolgono dal Main Deck (o dal Side).
    const rest = [...main];
    const restSide = [...side];
    const restExtra = [...extra];
    for (const code of picked) {
      const i = rest.indexOf(code);
      if (i >= 0) rest.splice(i, 1);
      else if (allowExtra && restExtra.indexOf(code) >= 0) restExtra.splice(restExtra.indexOf(code), 1);
      else if (restSide.indexOf(code) >= 0) restSide.splice(restSide.indexOf(code), 1);
    }
    const deck = { id: "combo-pick", name: title, main: sortDeckPart(rest), extra: sortDeckPart(restExtra), side: sortDeckPart(restSide), hand: block ? sortDeckPart(picked) : [...picked] };
    showEditor(host, { embed: { deck, title, onDone: finish, pick: { label, max, hint, block, allowExtra, side: [...side] } } });
  });
}

/**
 * Scelta di UNA carta da una decklist (es. una carta della board finale nel Combo Editor): la schermata del deck
 * builder in sola lettura, un clic su una carta la sceglie. filter(card): le carte che non vanno bene restano
 * grigie e non si possono scegliere. Restituisce il codice o null.
 */
export function openCardChooser({ main = [], extra = [], side = [], title, subtitle = "Click a card to choose it", filter = null }) {
  let finish = null;
  const promise = new Promise((resolve) => {
    const layer = h("div.side-editor-layer");
    document.body.append(layer);
    const host = { root: layer, home() {}, onLeave: null };
    let done = false;
    finish = (code) => {
      if (done) return;
      done = true;
      host.onLeave?.();
      layer.remove();
      resolve(code ?? null);
    };
    const deck = { id: "choose", name: title, main: sortDeckPart(main), extra: sortDeckPart(extra), side: sortDeckPart(side) };
    showEditor(host, { embed: { deck, title, onDone: finish, view: { subtitle, choose: { filter, onPick: finish } } } });
  });
  // .close() chiude la scelta dall'esterno senza carta (es. il tempo del turno è finito).
  promise.close = () => finish?.(null);
  return promise;
}

/**
 * Una decklist da guardare (es. le carte che servono a uno spreadsheet): la schermata del deck builder in
 * sola lettura. marks: Map codice -> { kind: "used" | "short", count } (count copie evidenziate, le prime);
 * legend: testo del pannello a destra. tags: Map codice -> [{ text, kind, type }] etichette sotto la carta (es. "Imposes ·
 * Summon lock" delle restrizioni); highlight: [{ key, label }] bottoni che evidenziano le carte con etichette di quel type.
 */
export function openDeckViewer({ main = [], extra = [], side = [], title, subtitle = "", marks = null, legend = "", actions = [], tags = null, highlight = [] }) {
  return new Promise((resolve) => {
    const layer = h("div.side-editor-layer");
    document.body.append(layer);
    const host = { root: layer, home() {}, onLeave: null };
    const finish = () => {
      host.onLeave?.();
      layer.remove();
      resolve();
    };
    showEditor(host, { embed: { deck: { id: "view", name: title, main, extra, side }, title, onDone: finish, view: { subtitle, marks, legend, actions, tags, highlight } } });
  });
}

/**
 * Scelta di mazzi interi (es. i mazzi della scheda giocatore) dalla schermata delle deck box (come "Deck"): un clic su
 * una scatola la sceglie o la toglie (al massimo max), l'occhio apre la lista in sola lettura. decks: [{ name, main,
 * extra, side?, cover?, boxColor?, note? }]; picked: indici già scelti. Restituisce gli indici scelti (nell'ordine di
 * scelta) o null (annullato).
 */
export function openDeckBoxChooser({ decks, picked = [], max = 3, title, subtitle = "", label = "Chosen" }) {
  return new Promise((resolve) => {
    const layer = h("div.side-editor-layer");
    document.body.append(layer);
    const chosen = [...picked];
    const finish = (v) => {
      document.removeEventListener("keydown", onKey);
      layer.remove();
      resolve(v);
    };
    const onKey = (e) => e.key === "Escape" && !document.querySelector(".modal-backdrop") && finish(null);
    document.addEventListener("keydown", onKey);
    const grid = h("div.decks-grid");
    const count = h("span.decks-num", icon("inventory_2"));
    const filter = h("input.input", { type: "search", placeholder: "Search decks", oninput: () => render() });
    const done = h("button.btn.primary", { onclick: () => finish([...chosen]) }, icon("check"), " Done");
    function render() {
      const text = filter.value.trim().toLowerCase();
      count.replaceChildren(icon("inventory_2"), `${chosen.length}/${max}`);
      clear(grid).append(...decks.map((d, i) => ({ d, i })).filter(({ d }) => !text || d.name.toLowerCase().includes(text)).map(({ d, i }) => {
        const on = chosen.includes(i);
        const full = !on && chosen.length >= max;
        const tile = h(`div.deck-tile.scroll-host.pick${on ? ".picked" : ""}${full ? ".full" : ""}`,
          { tabIndex: 0, title: full ? `You can choose up to ${max} decks: remove one first` : on ? "Click to remove it" : "Click to choose it" },
          deckBox(d),
          h("div.deck-tile-name", scrollText(d.name)),
          h("div.deck-tile-meta", `${d.main.length} · ${(d.extra ?? []).length} · ${(d.side ?? []).length}${d.note ? ` · ${d.note}` : ""}`),
          h("span.deck-tile-check", on ? h("b", chosen.indexOf(i) + 1) : icon("check_box_outline_blank")),
          h("button.deck-tile-view", {
            title: "See the decklist",
            onclick: (e) => { e.stopPropagation(); openDeckViewer({ main: d.main, extra: d.extra ?? [], side: d.side ?? [], title: d.name, subtitle: d.note ?? "" }); },
          }, icon("visibility")));
        const act = () => {
          if (on) chosen.splice(chosen.indexOf(i), 1);
          else if (!full) chosen.push(i);
          else return toast(`You can choose up to ${max} decks: remove one first`);
          render();
        };
        tile.addEventListener("click", act);
        tile.addEventListener("keydown", (e) => e.key === "Enter" && act());
        return tile;
      }));
      if (!decks.length) grid.append(h("p.muted", "No decks yet: build one in the Deck editor."));
    }
    layer.append(h("div.page.decks.deck-box-chooser",
      h("header.decks-head",
        h("button.btn.ghost.round.page-back", { title: "Cancel", onclick: () => finish(null) }, icon("chevron_left")),
        h("h1", title),
        count,
        h("span.muted.small", subtitle ? `${subtitle} · ` : "", `${label}: click a deck box to choose it, the eye shows its list`),
        h("div.spacer"),
        h("button.btn", { onclick: () => finish(null) }, "Cancel"),
        done),
      grid,
      h("footer.decks-foot", h("span.tag.solid", `Up to ${max}`), filter)));
    render();
  });
}

/**
 * Carte da cercare nell'intero database (es. lo stato di partenza di una combo, le hand trap): la schermata
 * del deck builder con la sua ricerca, ma con le parti indicate al posto di Main/Extra/Side.
 * parts: [{ key, label, cards, max?, filter?(card), hint? }]; active: la parte in cui vanno le carte cliccate
 * nella ricerca (si cambia cliccando l'intestazione di una parte). Restituisce { key: cards } o null (annullato).
 */
/**
 * Carte dal database in parti con un nome. noBanlist: nessuna banlist (niente limiti né filtro di stato, es. il pool di
 * un draft); contextNext: il tasto destro su una carta la sposta nella parte successiva (es. alla rarità dopo).
 */
/**
 * together: le copie della stessa carta stanno sempre nella stessa parte (es. le rarità delle carte singole di un
 * cube: due copie non possono avere rarità diverse), e si spostano insieme. sortable: bottone "Sort" che ordina
 * le carte dentro ogni parte (come il deck builder).
 */
export function openCardCollector({ title, subtitle = "", parts, active = null, noBanlist = false, contextNext = false, together = false, sortable = false }) {
  return new Promise((resolve) => {
    const layer = h("div.side-editor-layer");
    document.body.append(layer);
    const host = { root: layer, home() {}, onLeave: null };
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      host.onLeave?.();
      layer.remove();
      resolve(v ? Object.fromEntries(parts.map((p) => [p.key, [...v[p.key]]])) : null);
    };
    const deck = { id: "collect", name: title, main: [], extra: [], side: [], ...Object.fromEntries(parts.map((p) => [p.key, [...(p.cards ?? [])]])) };
    showEditor(host, { embed: { deck, title, onDone: finish, collect: { parts, active: active ?? parts[0].key, subtitle, noBanlist, contextNext, together, sortable } } });
  });
}

/**
 * Deck builder su una collezione (pool di un draft): la ricerca mostra solo le carte del pool ancora libere, con
 * quante copie restano; si costruiscono Main ed Extra Deck, il resto è il sideboard. Niente banlist né limiti di copie
 * oltre a quelle del pool. validate(deck) → errori; lock { main, extra }: side tra i duelli a dimensioni fisse.
 * Risolve con { main, extra, side } (side = il resto del pool), null (annullato) o { surrendered: true }.
 */
export function openPoolEditor({ title, subtitle = "", pool, deck, validate, lock = null, game = null, help = "", binder = null }) {
  let finish;
  const promise = new Promise((resolve) => {
    const layer = h("div.side-editor-layer");
    document.body.append(layer);
    const host = { root: layer, home() {}, onLeave: null };
    let done = false;
    finish = (v) => {
      if (done) return;
      done = true;
      host.onLeave?.();
      layer.remove();
      resolve(v);
    };
    const d = { id: "pool", name: title, main: [...deck.main], extra: [...deck.extra], side: [] };
    showEditor(host, { embed: { deck: d, title, onDone: finish, pool: { cards: pool, subtitle, validate, lock, game, help, binder, start: { main: [...deck.main], extra: [...deck.extra] } } } });
  });
  // Come openSideEditor: .close(value) chiude la schermata dall'esterno (es. l'avversario si è arreso).
  promise.close = (v) => finish?.(v);
  return promise;
}

export function showEditor(app, { side = null, embed = null } = {}) {
  const root = clear(app.root);
  // decks contiene solo le versioni salvate; deck è la bozza su cui si lavora.
  // Side Deck e decklist di una combo (embed): un solo mazzo, una copia (non si salva nulla).
  const single = side ?? embed;
  // Scelta di carte (mano iniziale, cima del Deck): come il Side Deck, la parte "side" è la scelta.
  const pick = embed?.pick ?? null;
  // Sola lettura: niente modifiche, ricerca o scorciatoie.
  const view = embed?.view ?? null;
  // Carte dal database in parti con un nome (stato di partenza, hand trap): la ricerca riempie la parte attiva.
  const collect = embed?.collect ?? null;
  // Collezione (pool di un draft): vedi openPoolEditor.
  const pool = embed?.pool ?? null;
  // Collezione del draft: le copie si contano per carta base (un artwork alternativo è la stessa carta).
  const poolCount = new Map();
  for (const c of pool?.cards ?? []) poolCount.set(artBase(c), (poolCount.get(artBase(c)) ?? 0) + 1);
  const poolLeft = (code) => {
    const b = artBase(code);
    return (poolCount.get(b) ?? 0) - deck.main.filter((x) => artBase(x) === b).length - deck.extra.filter((x) => artBase(x) === b).length;
  };
  const collectPart = (key) => collect?.parts.find((p) => p.key === key);
  let activePart = collect?.active ?? null;
  // Parti del mazzo (in ordine di visualizzazione).
  const PARTS = collect ? collect.parts.map((p) => p.key) : pick ? ["hand", "main", "extra", "side"] : pool ? ["main", "extra"] : ["main", "extra", "side"];
  let decks = single ? [cloneDeck({ ...single.deck, side: single.deck.side ?? [] })] : ownDecks();
  if (!decks.length) decks = [emptyDeck()];
  let deck;
  let baseline = "";
  // Il mazzo aperto com'era salvato quando è stato aperto: se poi è diverso, l'ha cambiato un'altra scheda del browser.
  let opened = null;
  const deckText = (d) => (d ? JSON.stringify([d.name, d.cover ?? null, d.boxColor ?? null, d.main, d.extra, d.side]) : null);
  let undoStack = [];
  let redoStack = [];
  let banlist = side ? banlistByName(side.banlist) : collect?.noBanlist || pool ? null : banlistByName(settings.lastBanlist ?? db.banlists[0]?.name);
  // ------------------------------------------------------------ preferiti (bookmark)
  const isBookmarked = (code) => settings.bookmarks?.includes(code);
  function toggleBookmark(code) {
    const list = (settings.bookmarks ?? []).filter((c) => c !== code);
    if (!isBookmarked(code)) list.unshift(code);
    settings.bookmarks = list;
    // Aggiorna tutte le stelle di questa carta (risultati, pannello dettagli) e la scheda.
    document.querySelectorAll(`[data-bm="${code}"]`).forEach((b) => paintBookmark(b, code));
    refreshTabs?.();
    if (tab === "bookmarks") runSearch();
  }
  function paintBookmark(btn, code) {
    const on = isBookmarked(code);
    btn.classList.toggle("on", on);
    btn.title = on ? "Remove from bookmarks" : "Bookmark this card";
    clear(btn).append(icon(on ? "bookmark_added" : "bookmark_add"));
  }
  function bookmarkButton(code, cls = "bm") {
    const btn = h(`button.${cls}`, {
      dataset: { bm: code },
      onclick: (e) => { e.stopPropagation(); toggleBookmark(code); },
      oncontextmenu: (e) => e.stopPropagation(),
    });
    paintBookmark(btn, code);
    return btn;
  }
  let tab = "all"; // scheda della ricerca: "all" (tutte le carte), "bookmarks" o "history"
  // Cronologia: le ultime carte con cui si è interagito (aggiunte, tolte, spostate), la più recente prima.
  const HISTORY_MAX = 60;
  const remember = (code) => {
    if (!code || side || pick || view || collect || pool) return;
    settings.editorHistory = [code, ...(settings.editorHistory ?? []).filter((c) => c !== code)].slice(0, HISTORY_MAX);
    refreshTabs?.();
    if (tab === "history") runSearch();
  };
  let refreshTabs = null;

  const detail = createDetailPanel({ related: true });

  // ------------------------------------------------------------ bozza, salvataggio, annulla/ripeti
  const snap = () => JSON.stringify({ name: deck.name, cover: deck.cover ?? null, boxColor: deck.boxColor ?? null, main: deck.main, extra: deck.extra, side: deck.side, ...Object.fromEntries(PARTS.map((p) => [p, deck[p]])) });
  const isDirty = () => snap() !== baseline;

  function openDeck(d) {
    deck = cloneDeck(d);
    baseline = snap();
    if (!single) opened = deckText(storedDeck(deck.id));
    undoStack = [];
    redoStack = [];
    if (!single) settings.lastDeck = deck.id;
    // Banlist ricordata per ogni mazzo: quella scelta l'ultima volta in questo mazzo, altrimenti la predefinita
    // (non quella cambiata in un altro mazzo).
    let newList = false;
    if (!single && !side && !pool && !collect) {
      // ("" = "No banlist" scelto per questo mazzo: resta senza)
      const chosen = settings.deckBanlists?.[deck.id];
      const next = chosen === "" ? null : banlistByName(chosen) ?? banlistByName(db.banlists[0]?.name);
      newList = next !== banlist;
      banlist = next;
      banSel.value = banlist?.name ?? "";
    }
    refreshDeckSel();
    renderDeck();
    if (newList && !pick && !view && search.isConnected) runSearch();
  }

  // Applica una modifica alla bozza registrandola nella cronologia (fn può non cambiare nulla).
  function change(fn) {
    const before = snap();
    fn();
    if (snap() === before) return false;
    undoStack.push(before);
    if (undoStack.length > 300) undoStack.shift();
    redoStack = [];
    renderDeck();
    return true;
  }

  function restore(state) {
    const s = JSON.parse(state);
    Object.assign(deck, s);
    refreshDeckSel();
    renderDeck();
  }
  function undo() {
    if (!undoStack.length) return;
    redoStack.push(snap());
    restore(undoStack.pop());
  }
  function redo() {
    if (!redoStack.length) return;
    undoStack.push(snap());
    restore(redoStack.pop());
  }

  /** Salva la bozza. false se non si riesce (l'avviso è già sullo schermo): la bozza resta da salvare. */
  function save() {
    // Cambiato intanto in un'altra scheda: si tiene anche quella versione, come mazzo a parte.
    const other = storedDeck(deck.id);
    const clash = !!other && opened != null && deckText(other) !== opened && deckText(other) !== deckText(deck);
    if (clash && !storeDeck({ ...cloneDeck(other), id: crypto.randomUUID(), name: `${other.name} (other tab)` })) return false;
    if (!storeDeck(cloneDeck(deck))) return false;
    opened = deckText(deck);
    decks = loadDecks();
    settings.lastDeck = deck.id;
    baseline = snap();
    refreshDeckSel();
    renderDeck();
    if (clash) toast(`Deck saved. It was changed in another tab too: that version is kept as "${other.name} (other tab)"`, { ms: 7000 });
    else toast("Deck saved");
    return true;
  }

  // Mazzi arrivati dal backup sul profilo o cambiati in un'altra scheda. Il mazzo aperto si aggiorna se non ha modifiche
  // (se ne ha, ci pensa save); se è stato cancellato resta aperto, da salvare di nuovo se lo si vuole tenere.
  const onSynced = () => {
    if (!page.isConnected) return unmount();
    const now = storedDeck(deck.id);
    decks = ownDecks();
    if (now && deckText(now) !== opened && !isDirty()) return openDeck(now);
    if (!now && opened != null) baseline = "";
    refreshDeckSel();
    refreshState();
  };

  // Prima di lasciare la bozza: Salva / Scarta / Annulla. true = si può procedere.
  async function confirmLeave() {
    if (!isDirty()) return true;
    const v = await openModal({
      title: "Unsaved changes",
      body: [h("p", `"${deck.name}" has unsaved changes.`)],
      actions: [{ label: "Cancel", value: null }, { label: "Discard", danger: true, value: "discard" }, { label: "Save", primary: true, value: "save" }],
    }).result;
    if (v === "save") return save();
    if (v === "discard") openDeck(decks.find((d) => d.id === deck.id) ?? deck);
    return v === "discard";
  }
  // Inviti e link aperti da fuori (main.js): prima di lasciare la pagina si chiede per la bozza.
  const askLeave = () => !page.isConnected || confirmLeave();

  // Uscita dall'editor: chiede per le modifiche non salvate e stacca i listener globali.
  async function leave(go) {
    if (!(await confirmLeave())) return;
    unmount();
    go();
  }

  const onBeforeUnload = (e) => {
    if (single || !isDirty()) return;
    e.preventDefault();
    e.returnValue = "";
  };
  /** C'è una finestra o un'altra schermata del deck builder sopra questa? (quelle sotto non contano) */
  const covered = () => {
    const mine = page.closest(".side-editor-layer");
    return [...document.querySelectorAll(".side-editor-layer, .modal-backdrop:not(.closing)")].some(
      (el) => el !== mine && (!mine || mine.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)
    );
  };
  const onKey = (e) => {
    if (!page.isConnected) return unmount();
    if (view) return;
    if (collect && !["z", "y"].includes(e.key.toLowerCase())) return;
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    if (covered()) return;
    const k = e.key.toLowerCase();
    // Side Deck: solo annulla/ripeti.
    if ((side || pick) && !["z", "y"].includes(k)) return;
    if (k === "s" && embed) {
      e.preventDefault();
      return;
    }
    if (k === "s") {
      e.preventDefault();
      save();
      return;
    }
    const t = e.target;
    if (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (k === "z" && !e.shiftKey) { e.preventDefault(); undo(); }
    else if ((k === "z" && e.shiftKey) || k === "y") { e.preventDefault(); redo(); }
    else if (k === "c" && !e.shiftKey) {
      if (window.getSelection()?.toString()) return; // copia del testo selezionato
      e.preventDefault();
      copyDeck();
    } else if (k === "v" && !e.shiftKey) {
      e.preventDefault();
      pasteDeck();
    }
  };
  function unmount() {
    document.removeEventListener("keydown", onKey);
    window.removeEventListener("beforeunload", onBeforeUnload);
    window.removeEventListener("helios-store-synced", onSynced);
    if (app.onLeave === unmount) app.onLeave = null;
    if (app.confirmLeave === askLeave) app.confirmLeave = null;
  }
  document.addEventListener("keydown", onKey);
  window.addEventListener("beforeunload", onBeforeUnload);
  if (!single) {
    window.addEventListener("helios-store-synced", onSynced);
    app.confirmLeave = askLeave;
  }
  app.onLeave = unmount;

  // ------------------------------------------------------------ copia/incolla e import
  function copyDeck() {
    if (!navigator.clipboard?.writeText) return toast("Clipboard not available", { kind: "error" });
    navigator.clipboard.writeText(toYdk(deck)).then(
      () => toast(`"${deck.name}" copied as YDK`),
      () => toast("Could not write to the clipboard", { kind: "error" })
    );
  }

  async function copyOmega(list) {
    try {
      await navigator.clipboard?.writeText(await toOmega(list));
      toast("Omega deck code copied");
    } catch (e) {
      toast(`Omega code not copied: ${e.message}`, { kind: "error" });
    }
  }

  async function pasteDeck() {
    let text = null;
    try {
      text = await navigator.clipboard.readText();
    } catch {
      /* permesso negato */
    }
    if (!text?.trim()) return toast("The clipboard is empty or not accessible", { kind: "error" });
    try {
      const { deck: d, format, missing } = await parseDeckText(text, "Imported Deck");
      if (format === "omega") d.name = "Imported Deck (Omega)";
      if (isEmptyDeck(d)) throw new Error("no card codes found");
      if (missing.length) toast(`${missing.length} card name(s) not found and skipped`, { kind: "error" });
      importHere(d);
    } catch (e) {
      toast(`Nothing to paste: ${e.message}`, { kind: "error" });
    }
  }

  // Mazzo importato: dentro il mazzo aperto se è vuoto, altrimenti in un mazzo nuovo.
  async function importHere(d) {
    if (!d) return;
    // Collezione di un draft: solo carte del pool; tra i duelli il mazzo si cambia una carta alla volta.
    if (pool) return pool.lock ? toast("You cannot paste a deck between Duels", { kind: "error" }) : poolImport(d);
    // Decklist di una combo: la lista importata sostituisce quella attuale.
    if (embed) {
      if (!isEmptyDeck(deck) && !(await confirmModal("Replace the decklist?", `The current list is replaced by "${d.name}".`, "Replace", "Cancel"))) return;
      change(() => {
        deck.main = [...d.main];
        deck.extra = [...d.extra];
        deck.side = [];
      });
      return;
    }
    if (isEmptyDeck(deck)) {
      change(() => {
        if (deck.name === "New Deck") deck.name = d.name;
        deck.main = [...d.main];
        deck.extra = [...d.extra];
        deck.side = [...d.side];
      });
      refreshDeckSel();
      toast(`Imported into "${deck.name}" (not saved yet)`);
      return;
    }
    if (!(await confirmLeave())) return;
    if (addDeck(d)) toast(`Imported as new deck "${d.name}"`);
  }

  // ------------------------------------------------------------ barra superiore
  const deckSel = h("select.select");
  function refreshDeckSel() {
    clear(deckSel).append(...decks.map((d) => h("option", { value: d.id }, d.id === deck.id ? deck.name : d.name)));
    if (!decks.some((d) => d.id === deck.id)) deckSel.append(h("option", { value: deck.id }, deck.name));
    deckSel.value = deck.id;
  }
  deckSel.addEventListener("change", async () => {
    const target = decks.find((d) => d.id === deckSel.value);
    deckSel.value = deck.id;
    if (!target || !(await confirmLeave())) return;
    openDeck(target);
  });
  // Con "Custom banlists…" per crearne e modificarne (ui/banlists.js).
  const banSel = banlistSelect("select");
  banSel.value = banlist?.name ?? "";
  banSel.addEventListener("change", () => {
    banlist = banlistByName(banSel.value);
    settings.lastBanlist = banSel.value;
    if (!single && !side && !pool && !collect) settings.deckBanlists = { ...settings.deckBanlists, [deck.id]: banSel.value };
    renderDeck();
    runSearch();
  });
  const validity = h("button.validity", { onclick: () => {
    const errs = pool ? pool.validate(deck) : validateDeck(deck, banlist, { allowUnofficial: side?.allowUnofficial, pointCap: side?.pointCap, noLimits: side?.noLimits });
    alertModal(errs.length ? "Deck issues" : "Valid deck", errs.length ? errs.join("\n") : "The deck follows the rules and the selected banlist.");
  } });
  const saveBtn = h("button.btn.primary.save-btn", { title: "Save the deck (Ctrl+S)", onclick: () => save() });
  const undoBtn = h("button.btn.ghost.round", { title: "Undo (Ctrl+Z)", onclick: undo }, icon("undo"));
  const redoBtn = h("button.btn.ghost.round", { title: "Redo (Ctrl+Shift+Z / Ctrl+Y)", onclick: redo }, icon("redo"));
  function refreshState() {
    const dirty = isDirty();
    saveBtn.classList.toggle("dirty", dirty);
    saveBtn.replaceChildren(icon("save"), dirty ? " Save" : " Saved", ...(dirty ? [h("span.unsaved-dot", { title: "Unsaved changes" })] : []));
    undoBtn.disabled = !undoStack.length;
    redoBtn.disabled = !redoStack.length;
  }

  const menu = (label, items) => {
    const btn = h("button.btn", label);
    btn.addEventListener("click", () => {
      const r = rect(btn);
      const m = h("div.dropdown", items.map(([text, fn]) => h("button.dropdown-item", { onclick: () => { m.remove(); fn(); } }, text)));
      Object.assign(m.style, { left: r.left + "px", top: r.bottom + 4 + "px" });
      document.body.append(m);
      setTimeout(() => document.addEventListener("mousedown", function off(e) {
        if (!m.contains(e.target)) { m.remove(); document.removeEventListener("mousedown", off); }
      }), 0);
    });
    return btn;
  };

  // Nuovo mazzo (creazione = salvataggio immediato) e apertura come bozza.
  const addDeck = (d) => {
    if (!storeDeck(cloneDeck(d))) return false;
    decks = loadDecks();
    openDeck(d);
    return true;
  };

  // Elimina i mazzi indicati; ne resta sempre almeno uno (vuoto) da modificare.
  const deleteDecks = (ids) => {
    if (!removeDecks(ids)) return;
    decks = decks.filter((d) => !ids.includes(d.id));
    if (!decks.length) {
      decks.push(emptyDeck());
      storeDeck(decks[0]);
    }
    if (ids.includes(deck.id)) openDeck(decks[0]); // la bozza del mazzo eliminato si perde
    else refreshDeckSel();
    toast(ids.length === 1 ? "Deck deleted" : `${ids.length} decks deleted`);
  };

  const deleteCurrent = async () => {
    if (!(await confirmModal("Delete deck?", `"${deck.name}" will be permanently deleted.`, "Delete", "Cancel", { danger: true }))) return;
    deleteDecks([deck.id]);
  };

  const manageDecks = () => {
    const chosen = new Set();
    let delBtn;
    const update = () => {
      delBtn.disabled = chosen.size === 0;
      delBtn.textContent = chosen.size ? `Delete selected (${chosen.size})` : "Delete selected";
    };
    const rows = decks.map((d) =>
      h(
        "label.deck-row",
        h("input", { type: "checkbox", onchange: (e) => { e.target.checked ? chosen.add(d.id) : chosen.delete(d.id); update(); } }),
        h("span.deck-row-name", d.name),
        h("span.muted.small", `${d.main.length} main · ${d.extra.length} extra · ${d.side.length} side`),
        h("button.btn.small.danger", {
          onclick: async (e) => {
            e.preventDefault();
            m.close();
            if (await confirmModal("Delete deck?", `"${d.name}" will be permanently deleted.`, "Delete", "Cancel", { danger: true })) deleteDecks([d.id]);
            else manageDecks();
          },
        }, "Delete")
      )
    );
    const m = openModal({
      title: `Your decks (${decks.length})`,
      className: "wide",
      body: [h("div.deck-list", rows)],
      actions: [
        { label: "Close", value: null },
        {
          label: "Delete selected",
          danger: true,
          onClick: async (close) => {
            const ids = [...chosen];
            close();
            const names = decks.filter((d) => ids.includes(d.id)).map((d) => `• ${d.name}`).join("\n");
            if (await confirmModal(`Delete ${ids.length} decks?`, names, "Delete", "Cancel", { danger: true })) deleteDecks(ids);
            else manageDecks();
          },
        },
      ],
    });
    delBtn = m.buttons[1];
    update();
  };

  const toolbar = h(
    "div.editor-toolbar",
    h("button.btn.ghost.round", { title: "Decks", onclick: () => leave(() => showDeckList(app)) }, icon("chevron_left")),
    deckSel,
    saveBtn,
    undoBtn,
    redoBtn,
    h("button.btn.danger", { title: "Delete the selected deck", onclick: deleteCurrent }, icon("delete"), " Delete"),
    menu("Deck ▾", [
      ["New Deck", async () => {
        if (!(await confirmLeave())) return;
        const n = await promptModal("New Deck", "Name", "New Deck");
        if (n) addDeck(emptyDeck(n));
      }],
      ["Rename", async () => { const n = await promptModal("Rename", "Name", deck.name); if (n) { change(() => (deck.name = n)); refreshDeckSel(); } }],
      ["Duplicate", async () => {
        if (!(await confirmLeave())) return;
        addDeck({ ...cloneDeck(deck), id: crypto.randomUUID(), name: deck.name + " (copy)" });
      }],
      ["Sort", () => change(() => { for (const p of ["main", "extra", "side"]) deck[p] = sortDeckPart(deck[p]); })],
      // Scatola del mazzo (elenco dei mazzi, mazzo attivo nella home): copertina (senza scelta la prima carta) e colore.
      ["Deck box (cover, color)…", async () => {
        const v = await customizeDeckBox(deck);
        if (v) change(() => {
          deck.cover = v.cover;
          if (v.boxColor) deck.boxColor = v.boxColor;
          else delete deck.boxColor;
        });
      }],
      ["Clear", async () => { if (await confirmModal("Clear the deck?", deck.name, "Clear", "Cancel", { danger: true })) change(() => { deck.main = []; deck.extra = []; deck.side = []; }); }],
      ["Manage decks…", manageDecks],
      // Card Tools: le restrizioni delle carte del mazzo e le carte che bloccano (ui/card-tools/restrictions.js)
      ...(CARD_TOOLS ? [["Restrictions…", async () => {
        const { restrictionsView } = await import("./card-tools/restrictions.js");
        openModal({ title: `Restrictions · ${deck.name}`, className: "tool-modal", body: [restrictionsView(cloneDeck(deck))], actions: [{ label: "Close", primary: true, value: true }] });
      }]] : []),
    ]),
    menu("Import ▾", [
      ["From clipboard (Omega, YDK, ydke://)", async () => importHere(await importDeck("clipboard"))],
      ["Paste text…", async () => importHere(await importDeck("paste"))],
      ["File .ydk…", async () => importHere(await importDeck("file"))],
    ]),
    menu("Export ▾", [
      // a un amico (gli arriva anche se è offline) o con un link (ui/deck-share.js)
      ["Share (friend or link)…", async () => (await import("./deck-share.js")).shareDeck(deck)],
      ["Download .ydk", () => download(`${deck.name}.ydk`, toYdk(deck))],
      ["Copy ydke://", () => navigator.clipboard?.writeText(toYdke(deck)).then(() => toast("ydke:// link copied"))],
      ["Copy Omega code", () => copyOmega(deck)],
      ["Clipboard (Recipe)", () => navigator.clipboard?.writeText(toRecipe(deck)).then(() => toast("Card list copied (Omega Recipe format)"))],
      ["Copy YDK text (Ctrl+C)", copyDeck],
      ["Image (.png)", async () => {
        toast("Preparing the image…");
        const { exportDeckImage } = await import("./deck-image.js");
        await exportDeckImage(deck);
      }],
    ]),
    h("div.spacer"),
    banSel,
    validity
  );

  // Side Deck: barra ridotta (scambi, annulla/ripeti, ripristina, validità, pronto).
  const swapsEl = h("span.side-swaps");
  const sideToolbar = side && h(
    "div.editor-toolbar.side-toolbar",
    h("div.side-title", h("b", `Side Deck${side.who ? ` — ${side.who}` : ""}`), h("span.muted", `Game ${side.game}`)),
    swapsEl,
    undoBtn,
    redoBtn,
    h("button.btn", { title: "Back to the Deck of the previous Duel", onclick: () => change(() => { const d = cloneDeck(side.deck); deck.main = d.main; deck.extra = d.extra; deck.side = d.side ?? []; }) }, icon("restart_alt"), " Reset"),
    h("button.btn", { title: "Sort the Main, Extra and Side Deck", onclick: () => change(() => { for (const p of ["main", "extra", "side"]) deck[p] = sortDeckPart(deck[p]); }) }, icon("sort"), " Sort"),
    h("div.spacer"),
    side.canSurrender && h("button.btn.danger", {
      title: "Give up the whole match",
      onclick: async () => {
        if (await confirmModal("Surrender the match?", "You lose the match: no more Duels are played.", "Surrender", "Cancel", { danger: true, top: true })) side.onDone({ surrendered: true });
      },
    }, icon("flag"), " Surrender"),
    validity,
    h("button.btn.primary", {
      onclick: () => {
        const errs = validateDeck(deck, banlist, { allowUnofficial: side.allowUnofficial, pointCap: side.pointCap, noLimits: side.noLimits });
        // Torneo: divisione valida rispetto alla decklist registrata (net/tcg-tour.js: sideErrors).
        errs.push(...(side.check?.(deck) ?? []));
        // Durante gli scambi una parte può andare oltre il massimo (moveCard): qui deve essere tornata nei limiti.
        if (!errs.length) {
          for (const p of ["main", "extra", "side"]) {
            const max = Math.max(MAX[p], side.deck[p]?.length ?? 0);
            if (deck[p].length > max) errs.push(`${PART_NAME[p]} Deck: ${deck[p].length} cards, at most ${max}.`);
          }
        }
        if (errs.length) return alertModal("Invalid Deck", errs.slice(0, 8).join("\n"));
        side.onDone(cloneDeck(deck));
      },
    }, icon("check"), " Ready")
  );

  // Decklist di una combo: titolo, annulla/ripeti, import, ordina, svuota, Cancel / Done.
  const embedToolbar = embed && h(
    "div.editor-toolbar.side-toolbar",
    h("div.side-title", h("b", embed.title), h("span.muted", "Decklist of the combo")),
    undoBtn,
    redoBtn,
    menu("Import ▾", [
      ["From a saved Deck…", async () => {
        const saved = loadDecks();
        if (!saved.length) return alertModal("Decks", "You have no saved Decks.");
        const sel = h("select.select", saved.map((d) => h("option", { value: d.id }, `${d.name} (${d.main.length}/${d.extra.length})`)));
        const id = await openModal({ title: "Copy a saved Deck", body: [h("label.field", h("span", "Deck"), sel)], actions: [{ label: "Cancel", value: null }, { label: "Copy", primary: true, onClick: (close) => close(sel.value) }] }).result;
        const d = id && saved.find((x) => x.id === id);
        if (d) importHere(cloneDeck(d));
      }],
      ["From clipboard (Omega, YDK, ydke://)", async () => importHere(await importDeck("clipboard"))],
      ["Paste text…", async () => importHere(await importDeck("paste"))],
      ["File .ydk…", async () => importHere(await importDeck("file"))],
    ]),
    h("button.btn", { onclick: () => change(() => { deck.main = sortDeckPart(deck.main); deck.extra = sortDeckPart(deck.extra); }) }, icon("sort"), " Sort"),
    h("button.btn.danger", { onclick: async () => { if (await confirmModal("Clear the decklist?", "", "Clear", "Cancel", { danger: true })) change(() => { deck.main = []; deck.extra = []; deck.side = []; }); } }, icon("delete"), " Clear"),
    h("div.spacer"),
    banSel,
    h("button.btn", {
      onclick: async () => {
        if (isDirty() && !(await confirmModal("Discard the changes?", "The decklist of the combo stays as it was.", "Discard", "Keep editing", { danger: true }))) return;
        unmount();
        embed.onDone(null);
      },
    }, "Cancel"),
    h("button.btn.primary", { onclick: () => { unmount(); embed.onDone(cloneDeck(deck)); } }, icon("check"), " Done")
  );

  const viewToolbar = view && h(
    "div.editor-toolbar.side-toolbar",
    h("div.side-title", h("b", embed.title), view.subtitle ? h("span.muted", view.subtitle) : null, view.legend ? h("span.muted.small", view.legend) : null),
    // Evidenzia le carte con le etichette di un tipo (openDeckViewer highlight); un secondo clic toglie
    view?.highlight?.length ? h("div.view-highlight", view.highlight.map((x) => h("button.btn.small.ghost", {
      dataset: { key: x.key },
      onclick: (e) => {
        const btn = e.currentTarget;
        const on = !btn.classList.contains("primary");
        const root = btn.closest(".side-editor-layer") ?? document;
        for (const b of root.querySelectorAll(".view-highlight .btn")) b.classList.toggle("primary", on && b === btn);
        for (const el of root.querySelectorAll(".deck-card")) {
          const kinds = (el.dataset.tagKinds ?? "").split(" ");
          el.classList.toggle("dim", on && !kinds.some((k) => k.startsWith(`${x.key}:`)));
          el.classList.toggle("hl-imposes", on && kinds.includes(`${x.key}:imposes`));
          el.classList.toggle("hl-locked", on && kinds.includes(`${x.key}:locked`));
        }
      },
    }, x.label))) : null,
    h("div.spacer"),
    // Azioni in più del chiamante (es. "Copy to my decks" dalla scheda di un giocatore): { label, icon, title, onClick }
    ...(view?.actions ?? []).map((a) => h("button.btn", { title: a.title ?? "", onclick: () => a.onClick() }, a.icon ? icon(a.icon) : null, a.icon ? " " : null, a.label)),
    view?.choose
      ? h("button.btn", { onclick: () => { unmount(); embed.onDone(null); } }, "Cancel")
      : h("button.btn.primary", { onclick: () => { unmount(); embed.onDone(); } }, "Close")
  );
  // Sola lettura: niente colonna a destra (non c'è niente da cercare né da spostare), la legenda va sotto il titolo.
  const collectToolbar = collect && h(
    "div.editor-toolbar.side-toolbar",
    h("div.side-title", h("b", embed.title), h("span.muted", `${collect.subtitle ? `${collect.subtitle} · ` : ""}click a part to choose it, then click the cards found on the right`)),
    undoBtn,
    redoBtn,
    collect.sortable ? h("button.btn", { title: "Sort the cards inside each part, as in the Deck Builder", onclick: () => change(() => { for (const k of PARTS) deck[k] = sortDeckPart(deck[k]); }) }, icon("sort"), " Sort") : null,
    h("div.spacer"),
    h("button.btn", { onclick: () => { unmount(); embed.onDone(null); } }, "Cancel"),
    h("button.btn.primary", { onclick: () => { unmount(); embed.onDone(cloneDeck(deck)); } }, icon("check"), " Done")
  );
  const pickCount = h("span.side-swaps");
  const pickToolbar = pick && h(
    "div.editor-toolbar.side-toolbar",
    h("div.side-title", h("b", embed.title), h("span.muted", pick.label)),
    pickCount,
    undoBtn,
    redoBtn,
    h("button.btn", { title: "Back to the cards chosen before", onclick: () => change(() => Object.assign(deck, cloneDeck(embed.deck))) }, icon("restart_alt"), " Reset"),
    h("div.spacer"),
    h("button.btn", { onclick: () => { unmount(); embed.onDone(null); } }, "Cancel"),
    h("button.btn.primary", { onclick: () => { unmount(); embed.onDone(cloneDeck(deck)); } }, icon("check"), " Done")
  );
  const pickHelp = pick && h(
    "aside.search-panel.side-help",
    h("h3", pick.label),
    h("p", `Click a card to put it in the ${pick.label.toLowerCase()} (at most ${pick.max}); click it there to put it back.${pick.allowExtra ? "" : " Extra Deck cards cannot be in the hand."}`),
    pick.block ? h("p.muted.small", "All the copies of a card move together; the cards stay in the Deck Builder order.") : null,
    pick.hint ? h("p.muted.small", pick.hint) : null,
    h("p.muted.small", `${pick.block ? "" : "Drag the cards to reorder them. "}Ctrl+Z undo, Reset goes back to the cards chosen before.`)
  );

  // Collezione (draft): mazzo dal pool; con lock il side tra i duelli (dimensioni fisse).
  const poolDone = h("button.btn.primary", { onclick: () => { unmount(); embed.onDone(poolResult()); } }, icon("check"), pool?.lock ? ` Start Game ${pool.game}` : " Done");
  const poolLeftEl = h("span.side-swaps");
  const poolResult = () => {
    const rest = [...pool.cards];
    for (const c of [...deck.main, ...deck.extra]) {
      const i = rest.findIndex((x) => artBase(x) === artBase(c));
      if (i >= 0) rest.splice(i, 1);
    }
    return { main: [...deck.main], extra: [...deck.extra], side: rest };
  };
  // Artwork di una carta del mazzo (collezione del draft): le altre stampe della stessa carta; si cambia per tutte
  // le copie nel mazzo.
  async function chooseArt(code) {
    const variants = artVariants(code);
    if (variants.length < 2) return toast(`${getCard(code)?.name}: no other artwork`);
    const b = artBase(code);
    const m = openModal({
      title: `Artwork · ${getCard(code)?.name ?? ""}`,
      className: "wide art-choice",
      body: [
        h("p.muted.small", "The same card with another artwork: it changes all the copies in your deck."),
        h("div.art-variants", variants.map((c) => h(`button.art-variant${c === code ? ".on" : ""}`, { title: `#${c}`, onclick: () => m.close(c) }, cardFace(c)))),
      ],
      actions: [{ label: "Cancel", value: null }],
    });
    const pickArt = await m.result;
    if (!pickArt || pickArt === code) return;
    change(() => {
      for (const p of ["main", "extra"]) deck[p] = deck[p].map((x) => (artBase(x) === b ? pickArt : x));
    });
  }
  const poolPartBad = (p) => (pool.lock ? deck[p].length !== pool.lock[p] : p === "main" ? deck.main.length < 30 : deck.extra.length > 15);
  const poolPartTitle = (p) => (pool.lock ? `Must stay at ${pool.lock[p]} cards` : p === "main" ? "At least 30 cards" : "At most 15 cards");
  // Import nel mazzo del draft: entrano solo le carte della collezione, nel numero di copie che ci sono.
  async function poolImport(d) {
    if (!d) return;
    const left = new Map(poolCount);
    const main = [];
    const extra = [];
    let skipped = 0;
    for (const c of [...d.main, ...d.extra]) {
      if (!(left.get(artBase(c)) > 0)) {
        skipped++;
        continue;
      }
      left.set(artBase(c), left.get(artBase(c)) - 1);
      (isExtraDeckCard(getCard(c)) ? extra : main).push(c);
    }
    if (!main.length && !extra.length) return toast("None of those cards is in your collection", { kind: "error" });
    change(() => {
      deck.main = main;
      deck.extra = extra;
    });
    toast(skipped ? `Imported: ${skipped} card(s) not in your collection (or more copies than you drafted) were skipped` : "Imported");
  }
  // Export: Main ed Extra Deck, il resto della collezione come Side.
  const poolExport = () => ({ ...cloneDeck(deck), side: poolResult().side });
  const poolToolbar = pool && h(
    "div.editor-toolbar.side-toolbar",
    h("div.side-title", h("b", embed.title), h("span.muted", pool.subtitle)),
    poolLeftEl,
    undoBtn,
    redoBtn,
    h("button.btn", { title: pool.lock ? "Back to the Deck of the previous Duel" : "Back to the Deck you opened", onclick: () => change(() => { deck.main = [...pool.start.main]; deck.extra = [...pool.start.extra]; }) }, icon("restart_alt"), " Reset"),
    pool.lock ? null : h("button.btn", { title: "Every Main Deck card of the pool in the deck, and up to 15 Extra Deck monsters", onclick: () => change(() => {
      deck.main = pool.cards.filter((c) => !isExtraDeckCard(getCard(c)));
      deck.extra = pool.cards.filter((c) => isExtraDeckCard(getCard(c))).slice(0, 15);
    }) }, icon("auto_awesome"), " Everything in"),
    pool.lock ? null : h("button.btn.danger", { onclick: () => change(() => { deck.main = []; deck.extra = []; }) }, icon("clear_all"), " Clear"),
    h("button.btn", { title: "Sort the deck like the Deck Editor", onclick: () => change(() => { deck.main = sortDeckPart(deck.main); deck.extra = sortDeckPart(deck.extra); }) }, icon("sort"), " Sort"),
    pool.lock
      ? null
      : menu("Import ▾", [
          ["From clipboard (Omega, YDK, ydke://)", async () => poolImport(await importDeck("clipboard"))],
          ["Paste text…", async () => poolImport(await importDeck("paste"))],
          ["File .ydk…", async () => poolImport(await importDeck("file"))],
        ]),
    menu("Export ▾", [
      ["Download .ydk", () => download(`${embed.title}.ydk`, toYdk({ ...poolExport(), name: embed.title }))],
      ["Copy ydke://", () => navigator.clipboard?.writeText(toYdke(poolExport())).then(() => toast("ydke:// link copied"))],
      ["Copy Omega code", () => copyOmega(poolExport())],
      ["Clipboard (Recipe)", () => navigator.clipboard?.writeText(toRecipe(poolExport())).then(() => toast("Card list copied (Omega Recipe format)"))],
      ["Copy YDK text", () => navigator.clipboard?.writeText(toYdk({ ...poolExport(), name: embed.title })).then(() => toast("Copied as YDK"))],
    ]),
    h("div.spacer"),
    pool.lock
      ? h("button.btn.danger", { title: "Give up the whole match", onclick: async () => { if (await confirmModal("Surrender the match?", "You lose the match: no more Duels are played.", "Surrender", "Cancel", { danger: true, top: true })) { unmount(); embed.onDone({ surrendered: true }); } } }, icon("flag"), " Surrender")
      : h("button.btn", { onclick: () => { unmount(); embed.onDone(null); } }, "Cancel"),
    poolDone
  );

  // ------------------------------------------------------------ area mazzo
  const PART_NAME = { main: "Main", extra: "Extra", side: "Side" };
  // Dati del trascinamento: { code } dai risultati, { code, from, index } da una carta del mazzo.
  const dragData = (e) => {
    try {
      return JSON.parse(e.dataTransfer.getData("text/plain") || "{}");
    } catch {
      return {};
    }
  };
  // Rilascio su una parte del mazzo (at = indice della carta davanti a cui inserire, null = in fondo).
  function dropInto(data, p, at = null) {
    if (!data.code || view) return;
    if (collect) return data.from ? collectMove(data.from, data.index, p, at) : addCard(data.code, p, at);
    if (data.from && pick) pickMove(data.from, data.index, p, at);
    else if (data.from) moveCard(data.from, data.index, p, at);
    else if (!side && !pick) addCard(data.code, p, at);
  }
  const parts = {};
  for (const p of PARTS) {
    // Classe "pick" per la scelta: "hand" è già la mano del duello (duel.css). Parti con un nome: "collect-N".
    const cls = collect ? `collect-part.collect-${PARTS.indexOf(p)}` : p === "hand" ? "pick" : p;
    const grid = h(`div.deck-grid.${cls}`);
    const head = h("div.deck-head");
    grid.addEventListener("dragover", (e) => e.preventDefault());
    grid.addEventListener("drop", (e) => {
      e.preventDefault();
      dropInto(dragData(e), p);
    });
    parts[p] = { grid, head, el: h(`section.deck-part.${cls}`, head, grid) };
    // Parti con un nome: cliccando l'intestazione (o dentro la parte) diventa quella in cui va la ricerca.
    if (collect) parts[p].el.addEventListener("click", (e) => {
      if (e.target.closest(".deck-card")) return;
      activePart = p;
      renderDeck();
    });
  }

  const limitBadge = (code) => {
    // Genesys: Link e Pendulum vietati, i punti della carta in un'etichetta.
    const banned = bannedType(banlist, getCard(code));
    if (banned) return h("div.limit.l0", { title: `${banned} Monsters are not allowed in ${banlist.name}` }, "✕");
    const pts = cardPoints(banlist, code);
    if (pts) return h("div.limit.points", { title: `${pts} points in ${banlist.name}` }, pts);
    const l = cardLimit(banlist, code);
    return l < 3 ? h(`div.limit.l${l}`, l === 0 ? "✕" : l) : null;
  };

  const countCopies = (code) => {
    const c = getCard(code);
    const base = c?.alias && Math.abs(c.alias - code) < 20 ? c.alias : code;
    return [...deck.main, ...deck.extra, ...deck.side].filter((x) => {
      const cx = getCard(x);
      return (cx?.alias && Math.abs(cx.alias - x) < 20 ? cx.alias : x) === base;
    }).length;
  };

  // Main ed Extra si scelgono dal tipo della carta; il Side accetta tutto.
  // Decklist di una combo: niente Side Deck, il destro aggiunge al Main/Extra.
  const routePart = (c, target) => (target === "side" ? "side" : isExtraDeckCard(c) ? "extra" : "main");

  /** Parti con un nome: sposta una carta tra le parti (o riordina), rispettando filtri e limiti. */
  function collectMove(from, index, target, at = null) {
    const code = deck[from][index];
    if (code == null) return;
    if (target === from) {
      const dest = at ?? deck[from].length - 1;
      if (dest === index) return;
      return change(() => {
        deck[from].splice(index, 1);
        deck[from].splice(dest, 0, code);
      });
    }
    const part = collectPart(target);
    if (part.filter && !part.filter(getCard(code))) return toast(`${getCard(code)?.name} cannot go in "${part.label}"`, { kind: "error" });
    // Copie insieme: si spostano tutte.
    const n = collect.together ? deck[from].filter((x) => x === code).length : 1;
    if (part.max && deck[target].length + n > part.max) return toast(`"${part.label}" is full (${part.max})`, { kind: "error" });
    if (n > 1) return change(() => {
      deck[from] = deck[from].filter((x) => x !== code);
      const i = at ?? deck[target].length;
      deck[target].splice(i, 0, ...Array(n).fill(code));
    });
    change(() => {
      deck[from].splice(index, 1);
      deck[target].splice(at ?? deck[target].length, 0, code);
    });
  }

  /** Scelta di carte: dove torna una carta tolta dalla scelta (nel Side se è da lì che veniva). */
  const pickHome = (code) => {
    const n = (list) => list.filter((x) => x === code).length;
    return n(deck.side) < n(pick.side) ? "side" : isExtraDeckCard(getCard(code)) ? "extra" : "main";
  };
  /** Scelta di carte: sposta la carta (nella scelta, fuori, o riordina); at = posizione nella parte di arrivo. */
  function pickMove(from, index, target, at = null) {
    const code = deck[from][index];
    if (code == null) return;
    const to = from === "hand" ? (target === "hand" ? "hand" : pickHome(code)) : target === "hand" ? "hand" : from;
    if (to === from) {
      const dest = at ?? deck[to].length - 1;
      if (dest === index || pick.block) return; // in blocco l'ordine è sempre quello del deck builder
      return change(() => {
        deck[to].splice(index, 1);
        deck[to].splice(dest, 0, code);
      });
    }
    if (to === "hand") {
      if (!pick.allowExtra && isExtraDeckCard(getCard(code))) return toast("Extra Deck cards cannot be in the hand", { kind: "error" });
      const adding = pick.block ? deck[from].filter((x) => x === code).length : 1;
      if (deck.hand.length + adding > pick.max) return toast(`At most ${pick.max} cards`, { kind: "error" });
    }
    // In blocco: tutte le copie della parte di partenza, ognuna torna nella sua parte; poi si riordina.
    if (pick.block) return change(() => {
      const n = deck[from].filter((x) => x === code).length;
      deck[from] = deck[from].filter((x) => x !== code);
      for (let i = 0; i < n; i++) deck[from === "hand" ? pickHome(code) : "hand"].push(code);
      for (const k of PARTS) deck[k] = sortDeckPart(deck[k]);
    });
    change(() => {
      deck[from].splice(index, 1);
      deck[to].splice(to === "hand" && at != null ? at : deck[to].length, 0, code);
    });
  }

  function addCard(code, target, at = null) {
    const c = getCard(code);
    if (!c || c.type & TYPE.TOKEN || c.tokenLook) return;
    if (collect) {
      let key = PARTS.includes(target) ? target : activePart;
      let part = collectPart(key);
      // Una carta che la parte attiva non accetta va nella prima parte che l'accetta (es. un bundle: i mostri
      // dell'Extra Deck finiscono da soli nell'Extra Deck), se la ricerca non ha puntato una parte precisa.
      if (part.filter && !part.filter(c) && !PARTS.includes(target)) {
        const other = collect.parts.find((p) => p.filter?.(c));
        if (other) [key, part] = [other.key, other];
      }
      // Copie insieme: una copia in più va dove sono già le altre (accanto a loro).
      if (collect.together) {
        const home = PARTS.find((k) => deck[k].includes(code));
        if (home && home !== key) {
          toast(`${c.name} is already in "${collectPart(home).label}": the copies stay together`);
          [key, part] = [home, collectPart(home)];
        }
        if (home && at == null) at = deck[key].lastIndexOf(code) + 1;
      }
      if (part.filter && !part.filter(c)) return toast(`${c.name} cannot go in "${part.label}"`, { kind: "error" });
      if (part.max && deck[key].length >= part.max) return toast(`"${part.label}" is full (${part.max})`, { kind: "error" });
      return change(() => deck[key].splice(at ?? deck[key].length, 0, code));
    }
    if (pool) {
      if (poolLeft(code) <= 0) return toast(`No more copies of ${c.name} in your pool`, { kind: "error" });
      const p = isExtraDeckCard(c) ? "extra" : "main";
      return change(() => deck[p].splice(at ?? deck[p].length, 0, code));
    }
    const part = routePart(c, target ?? "main");
    // Oltre il massimo si può andare (es. per provare una lista): l'editor lo segnala come errore e il mazzo
    // non si può usare nei duelli con le regole. Solo il Side Deck tra i duelli resta nei limiti.
    if (side && deck[part].length >= MAX[part]) return toast(`${PART_NAME[part]} Deck is full`, { kind: "error" });
    const limit = Math.min(3, cardLimit(banlist, code));
    if (limit === 0) return toast(`${c.name} is forbidden in the selected banlist`, { kind: "error" });
    const banned = bannedType(banlist, c);
    if (banned) return toast(`${banned} Monsters are not allowed in ${banlist.name}`, { kind: "error" });
    if (countCopies(code) >= limit) return toast(`Maximum ${limit} copies of ${c.name}`, { kind: "error" });
    remember(code);
    change(() => deck[part].splice(at ?? deck[part].length, 0, code));
  }

  function removeAt(part, index) {
    remember(deck[part][index]);
    change(() => deck[part].splice(index, 1));
  }

  // Sposta una carta (tra parti o nella stessa parte per riordinare): il numero di copie non cambia.
  function moveCard(from, index, target, at = null) {
    const code = deck[from][index];
    const c = getCard(code);
    if (code == null || !c) return;
    const part = routePart(c, target);
    if (part !== from) remember(code);
    if (part === from) {
      // La carta prende il posto di quella su cui cade (davanti se va indietro, dopo se va avanti).
      const to = at ?? deck[part].length - 1;
      if (to === index) return;
      change(() => {
        deck[part].splice(index, 1);
        deck[part].splice(to, 0, code);
      });
      return;
    }
    // Side tra i duelli: con il mazzo pieno uno scambio passa per una parte oltre il massimo, si controlla su Ready.
    if (side && part === "side" && swapped() >= SIDE_SWAPS) return toast(`You can swap at most ${SIDE_SWAPS} cards`, { kind: "error" });
    // Main↔Extra non cambia per tipo: l'indice di destinazione vale solo se la parte è quella richiesta
    change(() => {
      deck[from].splice(index, 1);
      deck[part].splice(part === target && at != null ? at : deck[part].length, 0, code);
    });
  }

  /** Side Deck: carte del Main/Extra di partenza ora nel Side (= carte scambiate). */
  const SIDE_SWAPS = 15;
  const startSide = side ? [...(side.deck.side ?? [])] : [];
  const swapped = () => {
    const left = [...startSide];
    let n = 0;
    for (const c of deck.side) {
      const i = left.indexOf(c);
      if (i >= 0) left.splice(i, 1);
      else n++;
    }
    return n;
  };

  // Pressione lunga: il rilascio non deve contare come clic (che rimuove la carta).
  let longPressed = false;
  let pointerKind = "mouse";

  /** Telefono: scheda di una carta del mazzo, con le azioni che sul desktop sono su clic, tasto destro e pressione lunga. */
  function deckCardSheet(code, p, index) {
    const acts = [];
    if (pick) acts.push({ label: p === "hand" ? "Out of the hand" : "To the hand", primary: true, run: () => pickMove(p, index, p === "hand" ? null : "hand") });
    else if (side) acts.push({ label: p === "side" ? "Move to Deck" : "Move to Side", primary: true, run: () => moveCard(p, index, p === "side" ? "main" : "side") });
    else {
      acts.push({ label: "Remove", danger: true, run: () => removeAt(p, index) });
      if (pool) acts.push({ label: "Artwork", run: () => chooseArt(code) });
      else if (collect?.contextNext) acts.push({ label: "Next part", run: () => collectMove(p, index, PARTS[(PARTS.indexOf(p) + 1) % PARTS.length]) });
      else if (!collect) acts.push({ label: p === "side" ? "To Deck" : "To Side", run: () => moveCard(p, index, p === "side" ? "main" : "side") });
      acts.push({ label: "+1 copy", primary: true, run: () => addCard(code, p, index + 1) });
    }
    openCardSheet(code, acts);
  }

  function deckCard(code, p, index) {
    if (view) {
      // Si evidenziano solo tante copie quante indicate (es. una delle tre copie nel mazzo).
      const mark = view.marks?.get(code);
      const left = markLeft.get(code) ?? 0;
      if (left > 0) markLeft.set(code, left - 1);
      const el = h(`div.deck-card${mark && left > 0 ? `.mark-${mark.kind}` : ""}`, cardFace(code), regionBadge(code));
      // Etichette (openDeckViewer tags): sotto la prima copia; tutte le copie sanno di che tipo sono, per evidenziarle.
      const tags = view.tags?.get(code);
      if (tags?.length) {
        el.dataset.tagTypes = [...new Set(tags.map((t) => t.type))].join(" ");
        el.dataset.tagKinds = [...new Set(tags.map((t) => `${t.type}:${t.kind}`))].join(" ");
        if (!tagSeen.has(code)) {
          tagSeen.add(code);
          el.append(h("div.deck-card-tags", tags.map((t) => h(`span.deck-tag.${t.kind}`, { title: t.text }, t.text))));
        }
      }
      el.addEventListener("mouseenter", () => detail.show(code));
      // Telefono: niente pannello dei dettagli, la pressione lunga apre la scheda della carta.
      onLongPress(el, () => openCardSheet(code));
      // Scelta di una carta (openCardChooser): un clic la sceglie; quelle che non vanno bene restano grigie.
      if (view.choose) {
        const ok = !view.choose.filter || view.choose.filter(getCard(code));
        el.classList.add(ok ? "choosable" : "not-choosable");
        if (ok) el.addEventListener("click", () => { unmount(); view.choose.onPick(code); });
      }
      return el;
    }
    const el = h("div.deck-card", { draggable: true, dataset: { part: p, index } }, cardFace(code), limitBadge(code), regionBadge(code));
    let timer = null;
    let start = null;
    const cancel = () => {
      clearTimeout(timer);
      timer = null;
    };
    el.addEventListener("mouseenter", () => detail.show(code));
    el.addEventListener("pointerdown", (e) => {
      pointerKind = e.pointerType;
      longPressed = false;
      detail.show(code);
      if (e.button !== 0) return;
      start = [e.clientX, e.clientY];
      cancel();
      // Telefono: la pressione lunga apre la scheda della carta con le azioni del tasto destro.
      const sheet = e.pointerType === "touch" && isMobile();
      if (!sheet && (side || pick)) return; // Side Deck e scelta di carte: niente copie aggiunte con la pressione lunga
      timer = setTimeout(() => {
        timer = null;
        longPressed = true;
        if (sheet) deckCardSheet(code, p, index);
        else addCard(code, p, index + 1); // un'altra copia accanto, con i limiti di addCard
      }, LONG_PRESS);
    });
    el.addEventListener("pointermove", (e) => {
      if (timer && start && Math.hypot(e.clientX - start[0], e.clientY - start[1]) > 6) cancel();
    });
    for (const ev of ["pointerup", "pointercancel", "pointerleave", "dragstart"]) el.addEventListener(ev, cancel);
    // Clic: rimuove (Side Deck: sposta tra Deck e Side). Tasto destro: Main/Extra → Side, Side → Main/Extra.
    el.addEventListener("click", () => {
      if (longPressed) return void (longPressed = false);
      if (pick) return pickMove(p, index, p === "hand" ? null : "hand");
      if (side) return moveCard(p, index, p === "side" ? "main" : "side");
      if (collect) return removeAt(p, index);
      removeAt(p, index);
    });
    el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      if (pointerKind === "touch" || longPressed) return; // su touch il menu arriva dalla pressione lunga
      if (pick) return pickMove(p, index, p === "hand" ? null : "hand");
      if (collect?.contextNext) return collectMove(p, index, PARTS[(PARTS.indexOf(p) + 1) % PARTS.length]);
      // Collezione del draft: il tasto destro sceglie l'artwork (le altre stampe della stessa carta).
      if (pool) return chooseArt(code);
      if (collect) return;
      moveCard(p, index, p === "side" ? "main" : "side");
    });
    el.addEventListener("dragstart", (e) => {
      e.dataTransfer.setData("text/plain", JSON.stringify({ code, from: p, index }));
      e.dataTransfer.effectAllowed = "move";
    });
    // Rilascio su una carta: si inserisce davanti (riordino nella stessa parte).
    el.addEventListener("dragover", (e) => {
      e.preventDefault();
      el.classList.add("drop-before");
    });
    el.addEventListener("dragleave", () => el.classList.remove("drop-before"));
    el.addEventListener("drop", (e) => {
      e.preventDefault();
      e.stopPropagation();
      el.classList.remove("drop-before");
      dropInto(dragData(e), p, index);
    });
    return el;
  }

  // Sola lettura: copie ancora da evidenziare per ogni carta (si riparte a ogni disegno).
  let markLeft = new Map();
  let tagSeen = new Set();
  function renderDeck() {
    markLeft = new Map([...(view?.marks ?? [])].map(([code, m]) => [code, m.count]));
    tagSeen = new Set();
    for (const p of PARTS) {
      const { grid, head } = parts[p];
      const codes = deck[p];
      const count = (t) => codes.filter((c) => getCard(c)?.type & t).length;
      const pill = (cls, n, title) => h(`span.type-count.${cls}`, { title }, n);
      const counts = p === "extra"
        ? [pill("fusion", count(TYPE.FUSION), "Fusion"), pill("synchro", count(TYPE.SYNCHRO), "Synchro"), pill("xyz", count(TYPE.XYZ), "Xyz"), pill("link", count(TYPE.LINK), "Link")]
        : [pill("monster", count(TYPE.MONSTER), "Monsters"), pill("spell", count(TYPE.SPELL), "Spells"), pill("trap", count(TYPE.TRAP), "Traps")];
      const cp = collectPart(p);
      parts[p].el.classList.toggle("active", !!collect && activePart === p);
      clear(head).append(
        h("b", cp ? cp.label : p === "hand" ? pick.label : `${PART_NAME[p]} Deck`),
        ...(cp?.hint ? [h("span.muted.small.collect-part-hint", cp.hint)] : []),
        pool
          ? h(`span.count${poolPartBad(p) ? ".over" : ""}`, { title: poolPartTitle(p) }, `${codes.length}${pool.lock ? ` / ${pool.lock[p]}` : ""}`)
          : h(`span.count${MAX[p] && codes.length > MAX[p] ? ".over" : ""}`, { title: MAX[p] ? `${codes.length} / ${MAX[p]} cards maximum` : null }, `${codes.length}`),
        h("span.spacer"),
        ...counts
      );
      clear(grid).append(...codes.map((code, index) => deckCard(code, p, index)));
    }
    const errs = pool ? pool.validate(deck) : validateDeck(deck, banlist, { allowUnofficial: side?.allowUnofficial, pointCap: side?.pointCap, noLimits: side?.noLimits });
    if (pool) {
      poolDone.disabled = !!errs.length;
      poolDone.title = errs.join("\n");
      poolLeftEl.textContent = `${pool.cards.length - deck.main.length - deck.extra.length} cards in the sideboard`;
      if (results.isConnected) runSearch(true);
    }
    if (side) swapsEl.textContent = `Swapped ${swapped()} / ${SIDE_SWAPS}`;
    if (pick) pickCount.textContent = `${deck.hand.length} / ${pick.max}`;
    // Banlist a punti (Genesys): totale del mazzo e tetto accanto alla validità.
    const pts = deckPoints(deck, banlist);
    const cap = side?.pointCap ?? banlist?.cap;
    validity.textContent = (errs.length ? `⚠ ${errs.length} issues` : "✓ Valid") + (pts != null ? ` · ${pts}/${cap} pts` : "");
    validity.title = errs.length ? `${errs.slice(0, 12).join("\n")}${pool ? "" : "\n\nThis Deck cannot be used in Duels with rules until it is fixed."}` : pool ? "The deck follows the rules of the draft" : "The deck follows the rules and the selected banlist";
    validity.className = `validity ${errs.length ? "bad" : "ok"}`;
    refreshState();
  }

  // ------------------------------------------------------------ ricerca
  const q = h("input.input", { placeholder: "Card name or text…", type: "search" });
  const fType = h("select.select", h("option", { value: "" }, "All types"), h("option", { value: "monster" }, "Monsters"), h("option", { value: "spell" }, "Spells"), h("option", { value: "trap" }, "Traps"), h("option", { value: "extra" }, "Extra Deck"));
  const SUBTYPES = [["", "Any subtype"], [TYPE.NORMAL, "Normal"], [TYPE.EFFECT, "Effect"], [TYPE.RITUAL, "Ritual"], [TYPE.FUSION, "Fusion"], [TYPE.SYNCHRO, "Synchro"], [TYPE.XYZ, "Xyz"], [TYPE.LINK, "Link"], [TYPE.PENDULUM, "Pendulum"], [TYPE.TUNER, "Tuner"], [TYPE.FLIP, "Flip"], [TYPE.QUICKPLAY, "Quick-Play"], [TYPE.CONTINUOUS, "Continuous"], [TYPE.EQUIP, "Equip"], [TYPE.FIELD, "Field"], [TYPE.COUNTER, "Counter"]];
  const fSub = h("select.select", SUBTYPES.map(([v, l]) => h("option", { value: v }, l)));
  const fAttr = h("select.select", h("option", { value: "" }, "Attribute"), ATTRIBUTES.map(([v, l]) => h("option", { value: v }, l)));
  const fRace = h("select.select", h("option", { value: "" }, "Type"), RACES.map(([v, l]) => h("option", { value: v }, l)));
  // Intervalli (come il database Konami): Livello / Rank / valore Link, ATK e DEF da… a….
  const fLevel = h("input.input", { placeholder: "from", title: "Level, Rank or Link rating: from", type: "number", min: 0, max: 13 });
  const fLevelMax = h("input.input", { placeholder: "to", title: "Level, Rank or Link rating: to", type: "number", min: 0, max: 13 });
  const fAtk = h("input.input", { placeholder: "ATK ≥", type: "number", min: 0, step: 100 });
  const fAtkMax = h("input.input", { placeholder: "ATK ≤", type: "number", min: 0, step: 100 });
  const fDef = h("input.input", { placeholder: "DEF ≥", type: "number", min: 0, step: 100 });
  const fDefMax = h("input.input", { placeholder: "DEF ≤", type: "number", min: 0, step: 100 });
  const fScale = h("input.input", { placeholder: "from", title: "Pendulum Scale: from", type: "number", min: 0, max: 13 });
  const fScaleMax = h("input.input", { placeholder: "to", title: "Pendulum Scale: to", type: "number", min: 0, max: 13 });
  // Dove cercare il testo: nome e testo, solo nome, solo testo.
  const fScope = h("select.select", { title: "Where to look for the search text" }, h("option", { value: "" }, "Name and text"), h("option", { value: "name" }, "Name only"), h("option", { value: "text" }, "Card text only"));
  // Tipi di carta (più d'uno, tutti o almeno uno) e frecce Link: valori in campi nascosti (si salvano con gli altri filtri).
  const fSubs = h("input", { type: "hidden" });
  const fSubMode = h("input", { type: "hidden" });
  const fArrows = h("input", { type: "hidden" });
  const fLimit = h("select.select", h("option", { value: "" }, "Any status"), h("option", { value: "0" }, "Forbidden"), h("option", { value: "1" }, "Limited"), h("option", { value: "2" }, "Semi-Limited"), h("option", { value: "3" }, "Unlimited"), h("option", { value: "legal" }, "Legal only"), h("option", { value: "points" }, "With points (Genesys)"));
  const fFormat = h("select.select.format-filter", h("option", { value: "" }, "Any format"), h("option", { value: "TCG" }, "TCG legal"), h("option", { value: "OCG" }, "OCG legal"));
  const fUnoff = h("input", { type: "checkbox" });
  // Pulsanti colorati per tipo e attributo (pilotano i select nascosti fType e fAttr).
  const chipRow = (select, items, cls) => {
    const row = h(`div.chips.${cls}`);
    const draw = () => clear(row).append(
      ...items.map(([v, label, c]) =>
        h(`button.chip${c ? "." + c : ""}${select.value === String(v) ? ".on" : ""}`, {
          onclick: () => { select.value = select.value === String(v) ? "" : String(v); draw(); runSearch(); },
        }, label)
      )
    );
    draw();
    row.draw = draw;
    return row;
  };
  const typeChips = chipRow(fType, [["monster", "Monsters", "monster"], ["spell", "Spells", "spell"], ["trap", "Traps", "trap"], ["extra", "Extra", "extra"]], "types");
  const ATTR_CLS = { 0x01: "earth", 0x02: "water", 0x04: "fire", 0x08: "wind", 0x10: "light", 0x20: "dark", 0x40: "divine" };
  const attrChips = chipRow(fAttr, ATTRIBUTES.map(([v, l]) => [v, l, ATTR_CLS[v]]), "attrs");
  // Tipi di carta come nel database Konami: "m:<bit>" mostri, "s:<bit>" magie, "t:<bit>" trappole (0 = Normale).
  const SUB_GROUPS = [
    ["Monster", [[TYPE.NORMAL, "Normal"], [TYPE.EFFECT, "Effect"], [TYPE.RITUAL, "Ritual"], [TYPE.FUSION, "Fusion"], [TYPE.SYNCHRO, "Synchro"], [TYPE.XYZ, "Xyz"], [TYPE.PENDULUM, "Pendulum"], [TYPE.LINK, "Link"], [TYPE.TUNER, "Tuner"], [TYPE.FLIP, "Flip"], [TYPE.TOON, "Toon"], [TYPE.SPIRIT, "Spirit"], [TYPE.UNION, "Union"], [TYPE.GEMINI, "Gemini"], [TYPE.SPSUMMON, "Special Summon"]].map(([b, l]) => [`m:${b}`, l])],
    ["Spell", [[0, "Normal"], [TYPE.QUICKPLAY, "Quick-Play"], [TYPE.CONTINUOUS, "Continuous"], [TYPE.EQUIP, "Equip"], [TYPE.FIELD, "Field"], [TYPE.RITUAL, "Ritual"]].map(([b, l]) => [`s:${b}`, l])],
    ["Trap", [[0, "Normal"], [TYPE.CONTINUOUS, "Continuous"], [TYPE.COUNTER, "Counter"]].map(([b, l]) => [`t:${b}`, l])],
  ];
  const subsSet = () => new Set(fSubs.value ? fSubs.value.split(",") : []);
  const subChips = h("div.adv-subs");
  const drawSubs = () => {
    const on = subsSet();
    clear(subChips).append(
      ...SUB_GROUPS.map(([label, items]) => h("div.adv-sub-row", h("span.muted.small.adv-label", label), h("div.chips.subs", items.map(([k, l]) => h(`button.chip${on.has(k) ? ".on" : ""}`, {
        onclick: () => {
          const set = subsSet();
          set.has(k) ? set.delete(k) : set.add(k);
          fSubs.value = [...set].join(",");
          drawSubs();
          runSearch();
          setFilters(settings.editorFilters);
        },
      }, l))))),
      h("div.adv-sub-row", h("span.muted.small.adv-label", "Match"), h("div.chips", [["", "Any of them"], ["and", "All of them"]].map(([v, l]) => h(`button.chip${fSubMode.value === v ? ".on" : ""}`, { onclick: () => { fSubMode.value = v; drawSubs(); runSearch(); } }, l))))
    );
  };
  drawSubs();
  const ARROWS = [[0x40, "↖"], [0x80, "↑"], [0x100, "↗"], [0x8, "←"], [0, ""], [0x20, "→"], [0x1, "↙"], [0x2, "↓"], [0x4, "↘"]];
  const arrowGrid = h("div.adv-arrows", { title: "Link Arrows: the cards with all the chosen arrows" });
  const drawArrows = () => {
    const mask = +fArrows.value || 0;
    clear(arrowGrid).append(...ARROWS.map(([b, l]) => (b ? h(`button.adv-arrow${mask & b ? ".on" : ""}`, { onclick: () => { fArrows.value = String(mask ^ b || ""); drawArrows(); runSearch(); setFilters(settings.editorFilters); } }, l) : h("span.adv-arrow-mid", "LINK"))));
  };
  drawArrows();
  /** Filtri avanzati: tipi di carta, intervalli, scala Pendulum, frecce Link. */
  const advOk = (c) => {
    const subs = subsSet();
    if (subs.size) {
      const t = c.type;
      const test = (k) => {
        const [kind, bits] = k.split(":");
        const b = +bits;
        if (kind === "m") return !!(t & TYPE.MONSTER) && !!(t & b);
        const base = kind === "s" ? TYPE.SPELL : TYPE.TRAP;
        if (!(t & base)) return false;
        if (b) return !!(t & b);
        return !(t & (TYPE.QUICKPLAY | TYPE.CONTINUOUS | TYPE.EQUIP | TYPE.FIELD | TYPE.RITUAL | TYPE.COUNTER));
      };
      if (fSubMode.value === "and" ? ![...subs].every(test) : ![...subs].some(test)) return false;
    }
    const num = (el) => (el.value === "" ? null : +el.value);
    const isMon = !!(c.type & TYPE.MONSTER);
    const [lo, hi] = [num(fLevel), num(fLevelMax)];
    if ((lo != null || hi != null) && (!isMon || (lo != null && c.level < lo) || (hi != null && c.level > hi))) return false;
    const [aLo, aHi] = [num(fAtk), num(fAtkMax)];
    if ((aLo != null || aHi != null) && (!isMon || (aLo != null && !(c.atk >= aLo)) || (aHi != null && !(c.atk >= 0 && c.atk <= aHi)))) return false;
    const [dLo, dHi] = [num(fDef), num(fDefMax)];
    if ((dLo != null || dHi != null) && (!isMon || c.type & TYPE.LINK || (dLo != null && !(c.def >= dLo)) || (dHi != null && !(c.def >= 0 && c.def <= dHi)))) return false;
    const [sLo, sHi] = [num(fScale), num(fScaleMax)];
    if ((sLo != null || sHi != null) && (!(c.type & TYPE.PENDULUM) || (sLo != null && c.lscale < sLo) || (sHi != null && c.lscale > sHi))) return false;
    const arrows = +fArrows.value || 0;
    if (arrows && (!(c.type & TYPE.LINK) || (c.linkMarker & arrows) !== arrows)) return false;
    return true;
  };
  /** Testo cercato nel nome, nel testo o in entrambi. */
  const textOk = (c, text) => !text || (fScope.value === "name" ? c.name.toLowerCase().includes(text) : fScope.value === "text" ? (c.desc ?? "").toLowerCase().includes(text) : c.search.includes(text));
  const results = h("div.results");
  const resultInfo = h("div.muted.small");
  // Collezione del draft: le carte rimaste raggruppate per bundle d'origine (le carte singole del round 2 a parte).
  const poolGroupToggle = pool?.binder?.some((x) => x.round === 1)
    ? h("label.check.pool-grouping", h("input", { type: "checkbox", checked: !!settings.poolGrouped, onchange: (e) => { settings.poolGrouped = e.target.checked; renderResults(); } }), "By bundle")
    : null;
  // Ordine dei risultati: per nome o per popolarità su YGOPRODeck (di sempre o dell'ultima settimana), e solo le
  // staple (carte usate in molti mazzi). Non nel pool di un draft, che ha il suo ordine per rarità.
  const hasPop = db.list.some((c) => c.pop);
  const fSort = !pool && hasPop
    ? h(
        "select.select.small.result-sort",
        { title: "Sort the results", onchange: () => { settings.editorSort = fSort.value; runSearch(); } },
        [["name", "Name"], ["popular", "Most popular"], ["trending", "Trending this week"]].map(([v, l]) => h("option", { value: v, selected: (settings.editorSort ?? "name") === v }, l))
      )
    : null;
  const fStaple = !pool && hasPop
    ? h("label.check.result-staples", { title: "Only staples: cards played in many decks (YGOPRODeck)" }, h("input", { type: "checkbox", checked: !!settings.editorStaples, onchange: (e) => { settings.editorStaples = e.target.checked; runSearch(); } }), "Staples")
    : null;
  // Vista dei risultati: griglia di carte o lista (ricordata nelle impostazioni).
  const viewToggle = h("div.view-toggle", ["grid", "list"].map((v) =>
    h(`button.view-btn${v === (settings.editorView === "list" ? "list" : "grid") ? ".on" : ""}`, {
      dataset: { view: v },
      title: v === "grid" ? "Show as cards" : "Show as a list",
      onclick: () => {
        settings.editorView = v;
        viewToggle.querySelectorAll(".view-btn").forEach((b) => b.classList.toggle("on", b.dataset.view === v));
        renderResults();
      },
    }, icon(v === "grid" ? "grid_view" : "view_list"))
  ));
  let shown = 120;
  let found = [];

  // keep: dopo un cambio del mazzo (collezione) la lista si aggiorna senza tornare in cima.
  function runSearch(keep = false) {
    const text = q.value.trim().toLowerCase();
    const type = fType.value;
    const sub = +fSub.value || 0;
    const attr = +fAttr.value || 0;
    const race = +fRace.value || 0;
    const lim = collect?.noBanlist ? "" : fLimit.value; // pool di un draft: niente banlist, niente filtro di stato
    const fmt = fFormat.value ? OT[fFormat.value] : 0;
    // Preferiti e cronologia: solo quelle carte, nel loro ordine.
    const own = tab === "bookmarks" ? settings.bookmarks : tab === "history" ? settings.editorHistory : null;
    const marks = own ? new Map((own ?? []).map((c, i) => [c, i])) : null;
    const base = pool ? [...poolCount.keys()].filter((c) => poolLeft(c) > 0).map(getCard).filter(Boolean) : marks ? [...marks.keys()].map(getCard).filter(Boolean) : db.list;
    found = base.filter((c) => {
      if (pool) return (!type || (type === "monster" ? c.type & TYPE.MONSTER : type === "spell" ? c.type & TYPE.SPELL : type === "trap" ? c.type & TYPE.TRAP : isExtraDeckCard(c))) && (!sub || c.type & sub) && (!attr || c.attribute & attr) && (!race || c.race & race) && advOk(c) && textOk(c, text);
      if (!marks && (c.type & TYPE.TOKEN || c.tokenLook || c.type & TYPE.SKILL)) return false;
      if (!marks && !fUnoff.checked && c.source === 1) return false;
      if (!marks && c.alias && Math.abs(c.alias - c.code) < 20 && getCard(c.alias)) return false; // arte alternativa
      if (fmt && !(c.ot & fmt)) return false;
      if (type === "monster" && !(c.type & TYPE.MONSTER)) return false;
      if (type === "spell" && !(c.type & TYPE.SPELL)) return false;
      if (type === "trap" && !(c.type & TYPE.TRAP)) return false;
      if (type === "extra" && !isExtraDeckCard(c)) return false;
      if (sub && !(c.type & sub)) return false;
      if (attr && !(c.attribute & attr)) return false;
      if (race && !(c.race & race)) return false;
      if (!advOk(c)) return false;
      if (lim) {
        const l = bannedType(banlist, c) ? 0 : cardLimit(banlist, c.code);
        if (lim === "points") {
          if (!cardPoints(banlist, c.code)) return false;
        } else if (lim === "legal" ? l === 0 : Math.min(3, l) !== +lim) return false;
      }
      if (fStaple && settings.editorStaples && !marks && !c.staple) return false;
      if (!textOk(c, text)) return false;
      return true;
    });
    if (pool) found = sortDeckPart(found.map((c) => c.code)).map(getCard);
    // Popolarità (non per preferiti e cronologia, che hanno il loro ordine).
    const sortBy = fSort && !marks ? fSort.value : "name";
    if (sortBy !== "name") {
      const key = sortBy === "trending" ? "popWeek" : "pop";
      found.sort((a, b) => (b[key] ?? 0) - (a[key] ?? 0) || a.name.localeCompare(b.name));
    }
    if (text) {
      // Prima le carte il cui nome contiene il testo (l'ordine scelto resta dentro i due gruppi).
      if (fScope.value !== "text") found.sort((a, b) => (b.name.toLowerCase().includes(text) ? 1 : 0) - (a.name.toLowerCase().includes(text) ? 1 : 0));
    }
    if (!keep) shown = 120;
    const top = results.scrollTop;
    renderResults();
    if (keep) results.scrollTop = top;
    setFilters(settings.editorFilters); // contatore dei filtri e "Reset filters" (anche per il testo e le chip)
  }

  // Risultati come carte in griglia (come nel mazzo) o come lista con nome e statistiche.
  function renderResults() {
    resultInfo.textContent =
      tab === "bookmarks" && !(settings.bookmarks ?? []).length ? "No bookmarks yet: use the bookmark icon on a card"
      : tab === "history" && !(settings.editorHistory ?? []).length ? "No history yet: the cards you add, remove or move appear here"
      : `${found.length} cards`;
    const list = settings.editorView === "list";
    results.classList.toggle("as-list", list);
    if (poolGroupToggle && settings.poolGrouped) return renderPoolGroups(list);
    clear(results).append(
      ...found.slice(0, shown).map((c) => {
        const tile = list
          ? h(
              "div.result-row",
              { draggable: true },
              cardFace(c.code),
              h("div.result-text", h("div.result-name", c.name, regionBadge(c.code)), h("div.muted.small", statLine(c) || (c.type & TYPE.SPELL ? "Spell" : "Trap"))),
              pool ? h("b.pool-left", `×${poolLeft(c.code)}`) : limitBadge(c.code),
              pool ? null : bookmarkButton(c.code)
            )
          : h("div.result-card", { draggable: true, title: c.name }, cardFace(c.code), pool ? h("b.pool-left", `×${poolLeft(c.code)}`) : limitBadge(c.code), regionBadge(c.code), pool ? null : bookmarkButton(c.code));
        tile.addEventListener("mouseenter", () => detail.show(c.code));
        tile.addEventListener("click", () => addCard(c.code));
        onLongPress(tile, () => openCardSheet(c.code, [
          ...(pool || collect ? [] : [{ label: "Add to Side", run: () => addCard(c.code, "side") }]),
          { label: "Add", primary: true, run: () => addCard(c.code) },
        ]));
        tile.addEventListener("contextmenu", (e) => {
          e.preventDefault();
          addCard(c.code, pool ? null : "side");
        });
        tile.addEventListener("dragstart", (e) => e.dataTransfer.setData("text/plain", JSON.stringify({ code: c.code })));
        return tile;
      }),
      ...(found.length > shown ? [h("button.btn.ghost.more", { onclick: () => { shown += 200; renderResults(); } }, `Show more (${found.length - shown})`)] : [])
    );
  }

  /** Collezione del draft per bundle: per ogni bundle preso le sue carte ancora libere (che passano i filtri). */
  function renderPoolGroups(list) {
    const ok = new Set(found.map((c) => artBase(c.code)));
    const tile = (code) => {
      const c = getCard(code);
      const el = list
        ? h("div.result-row", { draggable: true }, cardFace(code), h("div.result-text", h("div.result-name", c.name), h("div.muted.small", statLine(c) || (c.type & TYPE.SPELL ? "Spell" : "Trap"))), h("b.pool-left", `×${poolLeft(code)}`))
        : h("div.result-card", { draggable: true, title: c.name }, cardFace(code), h("b.pool-left", `×${poolLeft(code)}`));
      el.addEventListener("mouseenter", () => detail.show(code));
      el.addEventListener("click", () => addCard(code));
      onLongPress(el, () => openCardSheet(code, [{ label: "Add", primary: true, run: () => addCard(code) }]));
      el.addEventListener("dragstart", (e) => e.dataTransfer.setData("text/plain", JSON.stringify({ code })));
      return el;
    };
    const groups = [];
    for (const item of pool.binder.filter((x) => x.round === 1)) {
      const codes = sortDeckPart([...new Set([...item.main, ...item.extra])]).filter((code) => getCard(code) && ok.has(artBase(code)) && poolLeft(code) > 0);
      if (codes.length) groups.push({ label: item.label, codes });
    }
    const singles = sortDeckPart([...new Set(pool.binder.filter((x) => x.round !== 1).flatMap((x) => [...x.main, ...x.extra]))]).filter((code) => getCard(code) && ok.has(artBase(code)) && poolLeft(code) > 0);
    if (singles.length) groups.push({ label: "Single cards", codes: singles });
    clear(results).append(
      ...(groups.length ? groups : [{ label: "Nothing left", codes: [] }]).map((g) =>
        h("div.result-group", h("div.result-group-head", icon(g.label === "Single cards" ? "style" : "inventory_2"), h("b", g.label), h("span.muted.small", `${g.codes.length}`)), h("div.result-group-cards", g.codes.map(tile)))
      )
    );
  }

  let timer;
  const debounced = () => {
    clearTimeout(timer);
    timer = setTimeout(runSearch, 150);
  };
  const RANGE_ELS = [fLevel, fLevelMax, fAtk, fAtkMax, fDef, fDefMax, fScale, fScaleMax];
  for (const el of [q, ...RANGE_ELS]) el.addEventListener("input", debounced);
  for (const el of [fType, fSub, fAttr, fRace, fLimit, fFormat, fUnoff, fScope]) el.addEventListener("change", runSearch);

  // Filtri richiudibili: ridotti lasciano tutto lo spazio alla lista dei risultati.
  // Filtri di ogni scheda (Cards, Bookmarks, History): cambiando scheda si salvano e si riprendono quelli
  // dell'altra (all'inizio vuoti); "Reset filters" li azzera nella scheda aperta.
  if (collect?.noBanlist || pool) fLimit.style.display = "none";
  if (pool) fFormat.style.display = "none";
  const FILTER_ELS = { fType, fSub, fAttr, fRace, fLevel, fLevelMax, fAtk, fAtkMax, fDef, fDefMax, fScale, fScaleMax, fScope, fSubs, fSubMode, fArrows, fLimit, fFormat };
  const filterStates = {};
  const readFilters = () => ({ q: q.value, unoff: fUnoff.checked, ...Object.fromEntries(Object.entries(FILTER_ELS).map(([k, el]) => [k, el.value])) });
  const writeFilters = (st = {}) => {
    q.value = st.q ?? "";
    fUnoff.checked = !!st.unoff;
    for (const [k, el] of Object.entries(FILTER_ELS)) el.value = st[k] ?? "";
    typeChips.draw();
    attrChips.draw();
    drawSubs();
    drawArrows();
    setFilters(settings.editorFilters);
  };
  const resetBtn = h("button.btn.small.ghost.filter-reset", { title: "Clear all the filters and the search of this tab", onclick: () => { writeFilters({}); runSearch(); } }, icon("filter_alt_off"), " Reset filters");
  const filters = h(
    "div.search-filters",
    resetBtn,
    typeChips,
    attrChips,
    h("div.filter-grid", fSub, fRace, fLimit, fFormat),
    // Altri filtri (come il database Konami, senza la data di uscita che non abbiamo).
    h(
      `details.adv-filters${settings.editorAdvanced ? "" : ""}`,
      { open: !!settings.editorAdvanced, ontoggle: (e) => (settings.editorAdvanced = e.target.open) },
      h("summary", "More filters"),
      h("div.adv-grid", h("span.muted.small.adv-label", "Search in"), fScope),
      h("div.adv-grid", h("span.muted.small.adv-label", "Lv./Rank/Link"), fLevel, fLevelMax),
      h("div.adv-grid", h("span.muted.small.adv-label", "ATK"), fAtk, fAtkMax),
      h("div.adv-grid", h("span.muted.small.adv-label", "DEF"), fDef, fDefMax),
      h("div.adv-grid", h("span.muted.small.adv-label", "Pendulum Scale"), fScale, fScaleMax),
      subChips,
      h("div.adv-sub-row", h("span.muted.small.adv-label", "Link Arrows"), arrowGrid)
    ),
    h("label.check.small", fUnoff, "Include unofficial cards")
  );
  const activeFilters = () =>
    [fType, fSub, fAttr, fRace, ...RANGE_ELS, fScope, fSubs, fArrows, fLimit, fFormat].filter((el) => el.value !== "").length + (fUnoff.checked ? 1 : 0);
  const filterCount = h("b.filter-count");
  const filterToggle = h("button.search-tab.filter-toggle", { title: "Show or hide the filters", onclick: () => setFilters(!settings.editorFilters) });
  function setFilters(open) {
    settings.editorFilters = open;
    filters.hidden = !open;
    const n = activeFilters();
    filterCount.textContent = n ? String(n) : "";
    resetBtn.disabled = !n && !q.value;
    // Filters non è una scheda ma apre/chiude i filtri: solo icona (con il contatore e la freccia).
    clear(filterToggle).append(icon("tune"), filterCount, icon(open ? "expand_less" : "expand_more"));
  }
  for (const el of [fType, fSub, fAttr, fRace, ...RANGE_ELS, fScope, fLimit, fFormat, fUnoff]) el.addEventListener("change", () => setFilters(settings.editorFilters));
  for (const el of RANGE_ELS) el.addEventListener("input", () => setFilters(settings.editorFilters));
  setFilters(settings.editorFilters !== false);

  const tabAll = h("button.search-tab", { title: "Cards", onclick: () => setTab("all") }, icon("view_module"), h("span.tab-label", "Cards"));
  const tabMarks = h("button.search-tab", { title: "Bookmarks", onclick: () => setTab("bookmarks") });
  const tabHistory = h("button.search-tab", { title: "History: the last cards you added, removed or moved", onclick: () => setTab("history") }, icon("history"), h("span.tab-label", "History"));
  refreshTabs = () => {
    tabAll.classList.toggle("on", tab === "all");
    tabMarks.classList.toggle("on", tab === "bookmarks");
    tabHistory.classList.toggle("on", tab === "history");
    const n = (settings.bookmarks ?? []).length;
    clear(tabMarks).append(icon("bookmarks"), h("span.tab-label", "Bookmarks"), h("b.filter-count", n ? String(n) : ""));
  };
  // Trascinare una carta (dal mazzo o dai risultati) sulla scheda Bookmarks, o sui risultati quando
  // la scheda è aperta, la salva tra i preferiti; il mazzo non cambia.
  const dropBookmark = (target, active = () => true) => {
    target.addEventListener("dragover", (e) => {
      if (!active()) return;
      e.preventDefault();
      // L'effetto deve essere tra quelli permessi da chi trascina: le carte del mazzo permettono solo
      // "move" (con "copy" il browser rifiuterebbe il rilascio), quelle dei risultati anche "copy".
      const allowed = e.dataTransfer.effectAllowed;
      e.dataTransfer.dropEffect = /copy|all|uninitialized/i.test(allowed) ? "copy" : "move";
      target.classList.add("bm-drop");
    });
    target.addEventListener("dragleave", (e) => !target.contains(e.relatedTarget) && target.classList.remove("bm-drop"));
    target.addEventListener("drop", (e) => {
      target.classList.remove("bm-drop");
      if (!active()) return;
      e.preventDefault();
      e.stopPropagation();
      let code = 0;
      try {
        code = JSON.parse(e.dataTransfer.getData("text/plain") || "{}").code;
      } catch {
        return;
      }
      if (!code) return;
      if (isBookmarked(code)) return toast(`${getCard(code)?.name ?? "Card"} is already in your Bookmarks`);
      toggleBookmark(code);
      toast(`${getCard(code)?.name ?? "Card"} added to Bookmarks`);
    });
  };
  dropBookmark(tabMarks);
  dropBookmark(results, () => tab === "bookmarks");

  function setTab(t) {
    if (t === tab) return;
    filterStates[tab] = readFilters();
    tab = t;
    writeFilters(filterStates[t]);
    refreshTabs();
    runSearch();
    results.scrollTop = 0;
  }
  refreshTabs();
  if (pool) {
    tabMarks.hidden = tabHistory.hidden = true;
    fUnoff.closest?.("label")?.remove();
    clear(tabAll).append(icon("inventory_2"), h("span.tab-label", "Your collection"));
  }

  const search = h(
    "aside.search-panel",
    h("div.search-tabs", tabAll, tabMarks, tabHistory, filterToggle),
    q,
    filters,
    h("div.results-head", resultInfo, poolGroupToggle, fStaple, fSort, viewToggle),
    results,
    h(
      "p.muted.small.hint",
      pool
        ? pool.help || "Your collection: click a card to put it in the deck (Main or Extra by its type), click a card of the deck to put it back, right-click it to choose its artwork. Only the cards you drafted, as many copies as you have. Ctrl+Z undo."
        : collect
        ? `Search: click adds to the chosen part, the bookmark icon saves a card in Bookmarks. Parts: click a card to remove it${collect.contextNext ? ", right-click moves it to the next part" : ""}, drag onto a card to reorder or onto another part to move it. Ctrl+Z undo.`
        : "Search: click adds, right-click adds to Side, the bookmark icon (or dragging a card onto Bookmarks) saves it in Bookmarks. Deck: click removes, right-click moves to/from Side, hold adds a copy, drag onto a card to reorder. Ctrl+C / Ctrl+V copy & paste the deck, Ctrl+Z undo, Ctrl+S save."
    )
  );

  const sideHelp = side && h(
    "aside.search-panel.side-help",
    h("h3", "Side Deck"),
    h("p", "Swap up to 15 cards between your Deck and your Side Deck for the next Duel."),
    h("p.muted.small", "Click a card of the Main or Extra Deck to move it to the Side Deck, click a Side Deck card to put it back in the Deck (or drag the cards). Ctrl+Z undo, Reset goes back to the Deck of the previous Duel."),
    h("p.muted.small", "Changes are only for this match: your saved Deck does not change.")
  );
  // Scelta di carte: la scelta sopra, poi Main, Extra e Side.
  const area = PARTS.map((p) => parts[p].el);
  // Sola lettura: le parti vuote non si mostrano.
  if (view) for (const p of PARTS) parts[p].el.hidden = !single.deck[p]?.length;
  const page = h(
    `div.page.editor${side || pick || view ? ".side-mode" : ""}${view ? ".view-mode" : ""}${collect ? ".collect-mode" : ""}${pool ? ".pool-mode" : ""}`,
    side ? sideToolbar : view ? viewToolbar : collect ? collectToolbar : pick ? pickToolbar : pool ? poolToolbar : embed ? embedToolbar : toolbar,
    h("div.editor-body", detail.el, dragAutoScroll(h("div.deck-area", area)), ...(view ? [] : [side ? sideHelp : pick ? pickHelp : search]))
  );
  // Telefono: un pannello alla volta, Deck o ricerca (o le istruzioni del Side Deck e della scelta), con le schede in basso.
  if (!view) mobileTabs(page, [{ id: "deck", label: "Deck", icon: "style" }, side || pick ? { id: "help", label: "Help", icon: "help" } : { id: "search", label: "Search", icon: "search" }]);
  root.append(page);
  openDeck(single ? decks[0] : decks.find((d) => d.id === settings.lastDeck) ?? decks[0]);
  if (!side && !pick && !view) runSearch();
}
