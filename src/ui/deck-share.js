// Condivisione di una decklist: a un amico (messaggio cifrato sui relay Nostr, net/social.js: se è offline gli arriva
// quando si riconnette, entro due giorni) o con un link (https://…/#d/<main>!<extra>!<side>!<nome>, i codici come in
// ydke:// ma in base64 per URL). Chi riceve il mazzo lo guarda nel deck viewer e lo salva tra i suoi.
import { h, icon } from "./dom.js";
import { openModal, toast } from "./modal.js";
import { cardFace } from "./card.js";
import { openDeckViewer } from "./editor.js";
import { avatarEl } from "./profile-card.js";
import { loadDecks, saveDecks, emptyDeck, toYdke, parseYdke } from "../deck/deck.js";
import { socialState, presenceOf, sendDeck, onDeckShare } from "../net/social.js";
import { cachedProfile } from "../net/public-profile.js";
import { namesActive, displayName } from "../net/names.js";
import { copyText } from "../net/clipboard.js";

const SITE = "https://ygoweb.eu/";

/** Link che apre il mazzo in Helios. */
export function deckLink(deck) {
  const [main, extra, side] = toYdke(deck).slice("ydke://".length).split("!");
  const url = (b) => b.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const name = encodeURIComponent(deck.name || "Deck").replace(/!/g, "%21");
  return `${SITE}#d/${url(main)}!${url(extra)}!${url(side)}!${name}`;
}

/** Mazzo da un hash "#d/…" (o null). */
export function parseDeckLink(hash) {
  const m = String(hash ?? "").match(/^#d\/([\w-]*)!([\w-]*)!([\w-]*)!?(.*)$/);
  if (!m) return null;
  const b64 = (s) => s.replace(/-/g, "+").replace(/_/g, "/");
  let name = "Shared Deck";
  try {
    name = decodeURIComponent(m[4]).trim().slice(0, 60) || name;
  } catch { /* nome rovinato */ }
  try {
    const d = parseYdke(`ydke://${b64(m[1])}!${b64(m[2])}!${b64(m[3])}!`, name);
    return d.main.length + d.extra.length + d.side.length ? d : null;
  } catch {
    return null;
  }
}

/** Salva una copia del mazzo tra i propri (nome unico); restituisce il nome usato (null se non si riesce a salvarlo). */
export function saveSharedDeck(deck, suffix = "") {
  const own = loadDecks();
  const base = suffix ? `${deck.name} (${suffix})` : deck.name;
  let name = base;
  for (let i = 2; own.some((x) => x.name === name); i++) name = `${base} ${i}`;
  if (!saveDecks([...own, { ...emptyDeck(name), main: [...deck.main], extra: [...(deck.extra ?? [])], side: [...(deck.side ?? [])] }])) return null;
  toast(`"${name}" added to your decks`, { kind: "ok" });
  return name;
}

/** Mazzo ricevuto (da un amico o da un link) nel deck viewer, con "Save to my decks". */
export function viewSharedDeck(deck, { from = "" } = {}) {
  let saved = false;
  return openDeckViewer({
    main: deck.main, extra: deck.extra, side: deck.side, title: deck.name,
    subtitle: from ? `Shared by ${from}` : "Shared decklist",
    actions: [{ label: "Save to my decks", icon: "download", title: "Save a copy of this decklist among your decks", onClick: () => {
      if (saved) return toast("Already saved in your decks");
      saved = !!saveSharedDeck(deck, from);
    } }],
  });
}

const coverOf = (deck) => deck.cover ?? deck.main[0] ?? deck.extra?.[0] ?? deck.side?.[0];
const countText = (deck) => `${deck.main.length} Main · ${deck.extra?.length ?? 0} Extra · ${deck.side?.length ?? 0} Side`;

/** Finestra "Share": link da copiare e amici a cui mandarlo. */
export function shareDeck(deck) {
  const nameOf = (f) => (namesActive() ? displayName(f.pk, f.name) : f.name);
  const friends = socialState().friends.filter((f) => f.status === "friend");
  const rank = (f) => ({ online: 0, duel: 1 }[presenceOf(f).status] ?? 2);
  friends.sort((a, b) => rank(a) - rank(b) || nameOf(a).localeCompare(nameOf(b)));
  const row = (f) => {
    const st = presenceOf(f).status;
    const online = st === "online" || st === "duel";
    const btn = h("button.btn.small.primary", { onclick: async () => {
      btn.disabled = true;
      const n = await sendDeck(f.pk, deck).catch(() => 0);
      if (!n) {
        btn.disabled = false;
        return toast("Could not reach the relays: try again", { kind: "error" });
      }
      btn.textContent = "Sent";
      toast(online ? `Deck sent to ${nameOf(f)}` : `Deck sent: ${nameOf(f)} will see it when they come online (within 2 days)`, { kind: "ok", ms: 4000 });
    } }, icon("send"), " Send");
    return h("li.friend-row",
      h(`span.presence-dot.${online ? (st === "duel" ? "duel" : "online") : "offline"}`, { title: online ? "Online" : "Offline" }),
      avatarEl(f.pk, cachedProfile(f.pk), f.name, 32),
      h("div.friend-info", h("b", nameOf(f)), h("span.muted.small", online ? " Online" : " Offline: they get it when they come back")),
      btn);
  };
  const link = deckLink(deck);
  openModal({
    title: "Share deck",
    className: "deck-share",
    body: [
      h("div.deck-share-head", h("div.deck-share-cover", cardFace(coverOf(deck))), h("div", h("b", deck.name), h("p.muted.small", countText(deck)))),
      h("h3.deck-share-sec", icon("link"), " Link"),
      h("div.deck-share-link",
        h("input.input", { value: link, readonly: true, onfocus: (e) => e.target.select() }),
        h("button.btn", { onclick: () => copyText(link).then((ok) => toast(ok ? "Deck link copied" : "Could not copy the link: select it and copy it", { kind: ok ? "info" : "error" })) }, icon("content_copy"), " Copy")),
      h("h3.deck-share-sec", icon("group"), " Friends"),
      friends.length
        ? h("ul.friend-list", friends.map(row))
        : h("p.muted.small", "No friends yet: add them in Online Duel → Friends & Ranking."),
    ],
    actions: [{ label: "Close", value: null }],
  });
}

/** Mazzi in arrivo dagli amici (anche quelli mandati mentre eravamo offline): una finestra per ognuno. */
export function initDeckShare() {
  onDeckShare(({ name, deck }) => {
    openModal({
      title: "Deck from a friend",
      className: "deck-share",
      body: [
        h("div.deck-share-head", h("div.deck-share-cover", cardFace(coverOf(deck))),
          h("div", h("p", h("b", name), " shared a deck with you:"), h("b", deck.name), h("p.muted.small", countText(deck)))),
      ],
      actions: [
        { label: "Ignore", value: null },
        { label: "View", onClick: (close) => { close(); viewSharedDeck(deck, { from: name }); } },
        { label: "Save to my decks", primary: true, onClick: (close) => saveSharedDeck(deck, name) && close() },
      ],
    });
  });
}

/** Link "#d/…" aperto: il mazzo nel deck viewer. Restituisce true se era un link a un mazzo. */
export function openDeckLink() {
  const deck = parseDeckLink(location.hash);
  if (!deck) return false;
  history.replaceState(null, "", location.pathname + location.search);
  viewSharedDeck(deck);
  return true;
}
