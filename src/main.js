import "./styles/main.css";
import "./styles/duel.css";
import "./styles/duel-loading.css";
import "./styles/field-crypt.css";
import "./styles/field-3d.css";
import "./styles/draft.css";
import "./styles/tournaments.css";
import "./styles/holidays.css";
import "./styles/whats-new.css";
import { prizeUnlocked } from "./prize/unlock.js";
import { h, clear, icon, measureRectScale } from "./ui/dom.js";
import { loadDatabase, db, getCard } from "./data/db.js";
import { settings } from "./data/settings.js";
import { showEditor, showDeckList } from "./ui/editor.js";
import { showLocalSetup, showOnline } from "./ui/play.js";
import { showSettings } from "./ui/settings-page.js";
import { loadDecks, deckCover } from "./deck/deck.js";
import { cardFace } from "./ui/card.js";
import { fullscreenButton } from "./ui/fullscreen.js";
import { seedBookmarks, pruneForbiddenBookmarks } from "./data/bookmarks.js";
import { updateBanlists } from "./data/banlist-update.js";
import { syncCustomBanlists } from "./data/custom-banlists.js";
import { loadCustomCards } from "./data/custom-cards.js";
import { syncCustomCards } from "./net/custom-cards-sync.js";
import { syncProfileStore } from "./net/profile-sync.js";
import { toast, openModal } from "./ui/modal.js";
import { startSocial, onInvite, onInviteCancel, onFriendRequest, replyInvite, statusChanged, goingOffline, onlineCount, onSocialChange } from "./net/social.js";
import { showComboTrainer } from "./ui/combos.js";
import { showReplays } from "./ui/replay.js";
import { showChallenges } from "./ui/challenges.js";
import { applyLite } from "./ui/lite.js";
import { holiday } from "./data/holidays.js";
import { listReplays } from "./data/replays.js";
import { STANDALONE } from "./data/bundle.js";
import { maybeWhatsNew, whatsNewSettled } from "./ui/whats-new.js";
import { startUpdates, updateBar } from "./ui/update-bar.js";
import { preloadEngine } from "./duel/engine-client.js";
import { showCardAccess } from "./ui/card-tools/access.js";
import { showSuperPoly } from "./ui/card-tools/super-poly.js";
import { showRestrictions } from "./ui/card-tools/restrictions.js";
import { showHandTraps } from "./ui/card-tools/hand-traps.js";
import { CARD_TOOLS } from "./data/features.js";
import { showHdpc } from "./ui/hdpc.js";
import { showDraft } from "./ui/draft-editor.js";
import { loadFormats } from "./draft/format.js";
import { initCoaching } from "./ui/coaching.js";
import { version } from "../package.json";
import { initMobile, isMobile } from "./ui/mobile.js";
import { avatarEl } from "./ui/profile-card.js";
import { identity, identitySaved } from "./net/identity.js";
import { cachedLeaderboard } from "./net/elo.js";
import { titleOf } from "./data/titles.js";
import { namesActive, provisionalName, OG_LIMIT } from "./net/names.js";
// Ultimo: le regole del telefono vincono su quelle dei fogli importati dai moduli qui sopra (es. play.css).
import "./styles/mobile.css";

// PWA: Helios si può installare come app sul desktop (manifest + service worker in public/).
let installPrompt = null;
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  installPrompt = e;
  document.querySelectorAll(".install-app").forEach((b) => (b.hidden = false));
});
window.addEventListener("appinstalled", () => {
  installPrompt = null;
  document.querySelectorAll(".install-app").forEach((b) => (b.hidden = true));
});
// Nel file singolo (npm run standalone) niente service worker: la pagina non ha file da mettere in cache.
if ("serviceWorker" in navigator && import.meta.env.PROD && import.meta.env.MODE !== "standalone") {
  window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js").catch((e) => console.warn("Service worker:", e)));
}

const app = {
  root: document.getElementById("app"),
  current: null,
  onLeave: null,
  home,
};

// Nei menu (Settings, lista dei mazzi, Online) il tasto destro torna indietro come la freccia in alto.
// Non vale nell'editor di un mazzo (lì il destro sposta le carte al Side) né nei duelli; con una finestra
// aperta o nei campi di testo resta il comportamento normale.
// Su Android il tocco lungo genera anche un "tasto destro": col dito non si torna indietro (c'è la freccia).
let lastTouch = -1e9;
document.addEventListener("pointerdown", (e) => e.pointerType === "touch" && (lastTouch = performance.now()), true);
document.addEventListener("contextmenu", (e) => {
  if (performance.now() - lastTouch < 2000) return;
  // Una pagina che usa il tasto destro per sé (es. il binder del draft) chiama preventDefault: niente "indietro".
  if (e.defaultPrevented) return;
  if (document.querySelector(".modal-backdrop:not(.closing)")) return;
  if (e.target.closest?.("input, textarea, select, [contenteditable]")) return;
  // Deck editor aperto sopra la pagina (Side Deck, decklist di una combo): il destro è suo.
  if (document.querySelector(".side-editor-layer")) return;
  const back = app.root.querySelector(".page-back");
  if (!back) return;
  e.preventDefault();
  back.click();
});

/** La pagina aperta ha modifiche non salvate (deck builder, editor dei formati)? Si chiede: false = si resta. */
const okToLeave = async () => !app.confirmLeave || (await app.confirmLeave());

function leaveCurrent() {
  app.confirmLeave = null;
  app.onLeave?.();
  app.onLeave = null;
  if (app.current) {
    app.current.destroy?.();
    app.current = null;
  }
}

/** Pulsante "Install app" (compare solo se il browser permette di installare la PWA). */
function installButton() {
  return h("button.btn.ghost.install-app", {
    hidden: !installPrompt,
    title: "Install Helios as an app on this computer",
    onclick: async () => {
      if (!installPrompt) return;
      installPrompt.prompt();
      await installPrompt.userChoice.catch(() => null);
      installPrompt = null;
      document.querySelectorAll(".install-app").forEach((b) => (b.hidden = true));
    },
  }, icon("install_desktop"), " Install app");
}

/**
 * Profilo nella home: foto con l'anello del grado (nel colore del titolo, pieno quanto manca al titolo successivo),
 * username (verificato on-chain, se c'è), tag OG, titolo, rating ELO e amici online. La classifica arriva dopo (Nostr).
 */
function homeProfile(go) {
  const me = identity().pk;
  // Sviluppo: ?mock-profile mostra un giocatore OG verificato con rating e amici online (per provare l'aspetto).
  const mock = !!import.meta.env?.DEV && new URLSearchParams(location.search).has("mock-profile");
  const verified = mock || (namesActive() && !!settings.username);
  const name = mock ? "DuPont9029" : verified ? settings.username : namesActive() ? provisionalName(me) : settings.name;
  const og = mock || (verified && settings.usernameNumber > 0 && settings.usernameNumber <= OG_LIMIT);
  const openFriends = go(() => showOnline(app, { tab: "social" }));
  const openCard = () => import("./ui/profile-card.js").then((pc) => pc.openProfileCard(me, { name }));
  const el = h("div.hp");
  let rank = null; // { p, t } dalla classifica

  const paint = () => {
    const p = rank?.p ?? null;
    const t = rank?.t ?? null;
    const n = mock ? 3 : onlineCount();
    const from = t && Number.isFinite(t.min) ? t.min : 1400;
    const pct = p && t?.next ? Math.max(0.04, Math.min(1, (p.rating - from) / (t.next.min - from))) : p ? 1 : 0;
    el.replaceChildren(
      settings.rarities ? h("button.btn.ghost.round.hp-challenges", { title: "Challenges: unlock rarities for your cards", "aria-label": "Challenges", onclick: go(() => showChallenges(app)) }, icon("trophy")) : "",
      h("div.hp-txt",
        h("div.hp-name",
          h("b", { title: name }, name),
          verified ? h("span.icon.hp-verified", { title: `Username registered on Ethereum${settings.usernameNumber ? ` (#${settings.usernameNumber})` : ""}` }, "verified") : null,
          og ? h("span.og-tag", { title: `One of the first ${OG_LIMIT} Helios usernames` }, "OG") : null),
        h("div.hp-meta",
          ...(p
            ? [h("span.hp-title", { style: { "--tc": t.color }, title: t.name }, t.abbr), h("span", h("b", p.rating), " ELO")]
            : [h("span", rank ? "Unranked" : "…")]),
          h(`button.hp-friends${n ? ".on" : ""}`, { title: "Friends", onclick: openFriends }, icon("group"), n ? ` ${n} online` : " Friends"))),
      // l'anello è l'avanzamento verso il titolo successivo (i punti che mancano al passaggio del mouse)
      h("div.hp-ring", { style: { "--tc": t?.color ?? "#8b93a7", "--pct": `${pct * 100}%` }, title: p ? (t.next ? `${t.name} · ${Math.max(0, t.next.min - p.rating)} points to ${t.next.name}` : `${t.name} · the highest title`) : "Unranked: play ranked Duels to get a title" },
        h("button.hp-photo", { title: "Open my player card", onclick: openCard }, avatarEl(me, { avatar: settings.avatar, name }, name, 54))));
  };
  paint();
  cachedLeaderboard().then(({ players }) => {
    const p = mock ? { rating: 1674, games: 42, peak: 1674 } : players.find((x) => x.pk === me) ?? null;
    rank = { p, t: p ? titleOf(p.rating, p.games, p.peak) : null };
    if (el.isConnected) paint();
  }, () => {});
  const off = onSocialChange(() => (el.isConnected ? paint() : off()));
  return el;
}

const atHome = () => !!app.root.querySelector(":scope > .home");

/** Home; section "duel" o "training" = sottomenu (duelli online e Limited; modalità di allenamento). */
function home(section = null) {
  leaveCurrent();
  const root = clear(app.root);
  const go = (fn) => () => { leaveCurrent(); fn(); };
  const item = (title, sub, onClick) =>
    h("button.menu-item", { onclick: go(onClick) }, h("span.menu-title", title), h("span.menu-sub", sub));
  const m = db.manifest ?? {};
  const back = (to = null) => h("button.btn.ghost.round.page-back.menu-back", { title: "Back (right-click)", onclick: () => home(to) }, icon("chevron_left"));
  const nav = section === "duel"
    ? h(
        "nav.menu",
        back(),
        h("div.menu-section", "Online Duel"),
        item("Constructed", "Online Duels with your Decks · P2P via WebRTC", () => showOnline(app)),
        item("Limited", `Draft decks from a pool you curate · ${loadFormats().length} formats`, () => showDraft(app)),
        item("Tournaments", "TCG/OCG tournaments with your Decks · Swiss rounds, top cut, brackets", () => import("./ui/tournaments.js").then((m) => m.showTournaments(app))),
        item("Replays", `Watch your Duels again, share them as a code or a video · ${listReplays().length} saved`, () => showReplays(app))
      )
    : section === "training"
    ? h(
        "nav.menu",
        back(),
        h("div.menu-section", "Training"),
        item("Test Duel", "You control both players", () => showLocalSetup(app, { vsCpu: false })),
        item("Trainer", "Write, record and practice your combos, play around hand traps", () => showComboTrainer(app)),
        item("Vs CPU", "Test your decks", () => showLocalSetup(app, { vsCpu: true })),
        item("HDPC", "Hypergeometric Distribution Probability Calculator: odds of opening your cards", () => showHdpc(app)),
        CARD_TOOLS ? h("button.menu-item", { onclick: () => home("tools") }, h("span.menu-title", "Card Tools"), h("span.menu-sub", "Get any card · Super Poly · Deck restrictions · Hand traps")) : null
      )
    : section === "tools" && CARD_TOOLS
    ? h(
        "nav.menu",
        back("training"),
        h("div.menu-section", "Card Tools"),
        item("Get any card", "Every card that searches, Summons or sends a card from the Deck", () => showCardAccess(app)),
        item("Super Poly", "Fusion Monsters you can make with the opponent's monsters", () => showSuperPoly(app)),
        item("Deck Restrictions", "Which cards of your deck lock you out", () => showRestrictions(app)),
        item("Hand Traps", "Which hand trap against the meta, which Dominus for your deck", () => showHandTraps(app))
      )
    : h(
        "nav.menu",
        h("button.menu-item", { onclick: () => home("duel") }, h("span.menu-title", "Online Duel"), h("span.menu-sub", "Constructed · Limited · Replays")),
        item("Deck", `${loadDecks().length} decks · ${db.cards.size.toLocaleString("en-US")} cards`, () => showDeckList(app)),
        h("button.menu-item", { onclick: () => home("training") }, h("span.menu-title", "Training"), h("span.menu-sub", `Test Duel · Trainer · Vs CPU · HDPC${CARD_TOOLS ? " · Card Tools" : ""}`)),
        item("Settings", "Name, network, graphics", () => showSettings(app))
      );
  const fest = holiday(); // decorazione del logo nei giorni di festa
  root.append(
    h(
      "div.home",
      h(
        "header.home-head",
        h("div.logo", h("span.logo-mark", "◆"), h(`span.logo-word${fest ? `.fest-${fest.id}` : ""}`, fest ? { title: fest.title } : {}, h("span", "HELI"), h("b", "OS")), h("small", `v${version.replace(/\.0$/, "")}`), h("span.beta-badge", { title: "Beta: some features may still change or have bugs" }, "BETA")),
        homeProfile(go),
        installButton(),
        fullscreenButton(),
        h("button.btn.ghost.round", { title: "Settings", onclick: go(() => showSettings(app)) }, icon("settings"))
      ),
      nav,
      h("div.emblem", h("i"), h("i"), h("i"), h("b")),
      h("aside.home-side", deckPanel(go)),
      h(
        "footer.home-foot",
        h("span", `Cards ${db.cards.size.toLocaleString("en-US")} · data ${m.version ?? "—"} · ocgcore WASM engine`),
        h("span", "Unofficial, non-profit client. Yu-Gi-Oh! is a trademark of Konami.")
      ),
      STANDALONE ? updateBar() : null
    )
  );
  maybeWhatsNew(atHome);
}

// Riquadro "Mazzo attivo": scelta del mazzo usato di default nei duelli.
function deckPanel(go) {
  const decks = loadDecks();
  const box = h("section.home-deck");
  const render = () => {
    const deck = decks.find((d) => d.id === settings.lastDeck) ?? decks[0];
    const select = h(
      "select.select.small",
      { onchange: (e) => { settings.lastDeck = e.target.value; render(); } },
      decks.map((d) => h("option", { value: d.id, selected: d.id === deck?.id }, d.name))
    );
    const lead = deckCover(deck) ?? 0;
    clear(box).append(
      ...[
        h("div.home-deck-card", cardFace(lead)),
        h(
          "div.home-deck-info",
          h("span.label", "Active deck"),
          decks.length ? select : h("b", "No decks"),
          deck && h("div.deck-stats", h("span", h("b", deck.main.length), " Main"), h("span", h("b", deck.extra.length), " Extra"), h("span", h("b", deck.side.length), " Side")),
          h("button.btn.small", { onclick: go(() => showEditor(app)) }, icon("edit"), " Edit")
        ),
      ]
    );
  };
  render();
  return box;
}

// Test del motore nel browser: due IA giocano con i primi due Base decks.
async function aiVsAi() {
  const { DuelSession } = await import("./duel/session.js");
  const { DUEL_MODES } = await import("./core/constants.js");
  const { DEFAULT_DECKS } = await import("./data/default-decks.js");
  const [a, b] = DEFAULT_DECKS;
  const session = new DuelSession({
    controllers: ["ai", "ai"], me: 0, names: ["AI 1", "AI 2"], reveal: true,
    duel: { flags: String(DUEL_MODES.MR5.flags), seed: ["1", "2", "3", "4"], lp: 8000, hand: 5, draw: 1, decks: [a, b] },
    onExit: home,
  });
  app.current = session;
  session.start(clear(app.root));
}

// Stessa schermata su ogni dispositivo: l'interfaccia è disegnata per la finestra del browser su un
// MacBook Pro 14" (circa 1512×860 punti) e viene scalata con uno zoom uniforme. L'altezza di riferimento
// resta sempre 860 punti; la larghezza si adatta all'aspetto dello schermo, con un minimo di 1180.
// --vh/--vw sostituiscono vh/vw nel CSS: sono l'1% della finestra *dopo* lo zoom.
// Il duello occupa tutta la finestra (vedi .duel-screen in duel.css): lo zoom è lo stesso, il campo 3D riempie
// lo spazio in più ai lati.
const REF_HEIGHT = 860;
const MIN_WIDTH = 1180;
const DUEL_WIDTH = 1180;

// ---------------------------------------------------------------- amici e inviti (src/net/social.js)

// Chi guarda il duello di un amico (ui/coaching.js) non è in duello: resta "online" e riceve gli inviti.
const inDuel = () => !!app.root.querySelector(":scope > .duel-screen:not(.spectating):not(.practice)");
const activeDeckName = () => {
  const decks = loadDecks();
  return (decks.find((d) => d.id === settings.lastDeck) ?? decks[0])?.name ?? "none";
};
const openInvites = new Map(); // id → finestra dell'invito
onInvite((inv) => {
  if (openInvites.has(inv.id)) return;
  // In duello non si interrompe: l'amico riceve "busy".
  if (inDuel()) {
    replyInvite(inv, false, "in a Duel");
    toast(`${inv.name} invited you to a Duel, but you are in a Duel`, { ms: 5000 });
    return;
  }
  const r = inv.rules;
  const left = h("span");
  const m = openModal({
    title: "Duel invite",
    className: "friend-invite",
    dismissable: false,
    body: [
      h("p", h("b", inv.name), " invites you to a Duel."),
      h("ul.invite-rules", h("li", r.mode), h("li", `Banlist: ${r.banlist}`), h("li", `Timer: ${r.timer}`), r.bestOf > 1 ? h("li", `Match: best of ${r.bestOf}`) : null, h("li", r.ranked ? "Ranked (ELO), if you enable it too" : "Not ranked")),
      h("p.muted.small", `You play with your active Deck (${activeDeckName()}). `, left),
    ],
    actions: [{ label: "Decline", value: false }, { label: "Accept", primary: true, value: true }],
  });
  openInvites.set(inv.id, m);
  const tick = () => (left.textContent = `Expires in ${Math.max(0, inv.expires - Math.floor(Date.now() / 1000))} s.`);
  tick();
  const timer = setInterval(() => (inv.expires * 1000 <= Date.now() ? m.close("expired") : tick()), 1000);
  document.title = `(invite) ${document.title.replace(/^\(invite\) /, "")}`;
  m.result.then(async (v) => {
    clearInterval(timer);
    openInvites.delete(inv.id);
    document.title = document.title.replace(/^\(invite\) /, "");
    // Modifiche non salvate: si chiede prima di accettare; intanto l'invito può essere ritirato o scadere.
    if (v === true) {
      let gone = null;
      openInvites.set(inv.id, { close: (why) => (gone = why) });
      const ok = await okToLeave();
      openInvites.delete(inv.id);
      v = gone ?? (inv.expires * 1000 <= Date.now() ? "expired" : ok);
    }
    if (v === "cancelled") return toast(`${inv.name} withdrew the invite`);
    if (v === "expired") return toast(`The invite from ${inv.name} expired`);
    replyInvite(inv, v === true);
    if (v !== true) return;
    leaveCurrent();
    showOnline(app, { join: inv.room });
  });
});
onInviteCancel(({ id }) => openInvites.get(id)?.close("cancelled"));
onFriendRequest(({ name }) => toast(`${name} wants to be your friend (Online Duel → Constructed → Friends & Ranking)`, { ms: 6000 }));
// Inizio e fine di un duello: lo stato per gli amici cambia subito.
let wasInDuel = false;
new MutationObserver(() => {
  if (inDuel() !== wasInDuel) {
    wasInDuel = inDuel();
    statusChanged();
  }
}).observe(app.root, { childList: true });
window.addEventListener("pagehide", goingOffline);

function fitScreen() {
  const w = window.innerWidth;
  const hgt = window.innerHeight;
  const duel = !!app.root.querySelector(":scope > .duel-screen");
  // Sul telefono niente zoom: l'interfaccia (styles/mobile.css) usa le dimensioni vere dello schermo. Nemmeno nella
  // pagina dello script (editor Monaco): con lo zoom CSS non disegna il testo e sbaglia la posizione dei suoi menu.
  // Neanche nella pagina della scheda di un giocatore (link #p/…): si apre spesso dal telefono, deve restare leggibile.
  const plain = isMobile() || !!app.root.querySelector(":scope > .se-page, :scope > .pc-page");
  const k = plain ? 1 : Math.min(3, Math.max(0.3, Math.min(hgt / REF_HEIGHT, w / (duel ? DUEL_WIDTH : MIN_WIDTH))));
  const root = document.documentElement;
  root.style.zoom = k;
  root.style.setProperty("--vh", `${hgt / k / 100}px`);
  root.style.setProperty("--vw", `${w / k / 100}px`);
  if (document.body) measureRectScale();
}
initMobile(() => fitScreen());
fitScreen();
window.addEventListener("resize", fitScreen);
// Entrando e uscendo dal duello cambia la larghezza di riferimento.
new MutationObserver(fitScreen).observe(app.root, { childList: true });

// Un salvataggio non riuscito (spazio del browser pieno): si dice sempre, da qualunque pagina arrivi.
let lastStoreError = { message: "", at: 0 };
window.addEventListener("helios-store-error", (e) => {
  const { message } = e.detail;
  if (message === lastStoreError.message && Date.now() - lastStoreError.at < 5000) return;
  lastStoreError = { message, at: Date.now() };
  toast(message, { kind: "error", ms: 8000 });
});

async function boot() {
  const status = h("div.boot-status", "Loading…");
  applyLite();
  app.root.append(h("div.boot", h("div.logo.big", h("span.logo-mark", "◆"), h("span", "HELI"), h("b", "OS")), status));
  try {
    await loadDatabase((t) => (status.textContent = t));
    syncCustomBanlists(); // banlist personalizzate, in fondo alle ufficiali
    await loadCustomCards(); // carte personalizzate (IndexedDB) nel database delle carte
    // ...e quelle salvate con il profilo sui relay Nostr (senza aspettare)
    syncCustomCards()
      .then(({ restored }) => restored && toast(`${restored === 1 ? "1 custom card" : `${restored} custom cards`} restored from your profile`, { kind: "ok" }))
      .catch(() => {});
    // mazzi, combo, spreadsheet, cube, draft e aspetto (sleeve, gemme Pendulum, Moai) salvati con il profilo
    syncProfileStore()
      .then(({ restored: r }) => {
        const parts = [[r.deck, "deck"], [r.combo, "combo"], [r.sheet, "spreadsheet"], [r.cube, "cube"], [r.run, "draft"], [r.challenge, "challenge"], [r.setting, "appearance setting"]]
          .filter(([n]) => n)
          .map(([n, w]) => `${n} ${w}${n === 1 ? "" : "s"}`);
        if (parts.length) toast(`${parts.join(", ")} restored from your profile`, { kind: "ok" });
      })
      .catch(() => {});
    preloadEngine(); // il motore del duello, senza aspettare
    seedBookmarks();
    // Banlist aggiornate da ProjectIgnis/LFLists (senza aspettare: si gioca subito con quelle che ci sono);
    // le carte proibite escono dai preferiti.
    const prune = () => {
      const out = pruneForbiddenBookmarks();
      if (out.length) toast(`${out.length === 1 ? "1 forbidden card was" : `${out.length} forbidden cards were`} removed from your Bookmarks`);
    };
    prune();
    updateBanlists().then((changed) => {
      if (!changed) return;
      toast("Banlists updated");
      prune();
    });
    if (location.hash === "#ai-vs-ai") return aiVsAi();
    // In duello la presenza porta le chiavi per guardarlo (solo gli amici la leggono, vedi net/spectate.js).
    startSocial({ status: () => (inDuel() ? "duel" : "online"), watch: () => app.current?.broadcast?.info() ?? null });
    if (!identitySaved()) toast("This browser is not saving your profile (storage full or blocked): it disappears when you reload the page. See Settings → Profile", { kind: "error", ms: 8000 });
    // Tornei a premi (nascosti): inviti agli arbitri e tornei da arbitrare, solo per chi li ha sbloccati.
    if (prizeUnlocked())
      import("./prize/ui.js")
        .then((m) => m.setupArbiterInvites())
        .then(() => import("./prize/duty.js"))
        .then((m) => m.startDuty())
        .then(() => import("./prize/escrow-run.js"))
        .then((m) => m.startEscrow())
        .then(() => import("./prize/arbiter-desk.js"))
        .then((m) => m.startDesk());
    // scheda del giocatore: i dati mancanti si prendono da quella pubblicata, poi la si ripubblica se è diversa
    // (net/public-profile.js: un altro browser con lo stesso profilo non la svuota più)
    import("./net/public-profile.js").then((m) => setTimeout(() => m.syncOwnProfile().catch(() => {}), 4000));
    // Report del coaching: dal duello rigiocato si torna alla pagina dei report.
    initCoaching(app, () => showOnline(app, { tab: "social" }));
    // link breve a una scheda giocatore (#p/<codice> o #p/npub1…): si apre solo la scheda
    const openCardLink = () => {
      const m = location.hash.match(/^#p\/([0-9a-zA-Z]+)$/);
      if (!m) return false;
      import("./ui/profile-card.js").then(async (pc) => {
        // Si resta sulla pagina con le modifiche non salvate: il link non è più nell'indirizzo, si può riaprire.
        if (!(await okToLeave())) return history.replaceState(null, "", location.pathname + location.search);
        app.confirmLeave = null;
        pc.showProfilePage(app, m[1]);
      });
      return true;
    };
    window.addEventListener("hashchange", openCardLink);
    // mazzi condivisi: dagli amici (finestra all'arrivo, anche dopo essere stati offline) e dai link #d/…
    import("./ui/deck-share.js").then((ds) => {
      ds.initDeckShare();
      ds.openDeckLink();
      window.addEventListener("hashchange", () => ds.openDeckLink());
    });
    // username on-chain (net/names.js): valido o da scegliere; richieste degli amici di pagarlo
    import("./net/names.js").then(async (n) => {
      if (!n.namesActive()) return;
      const mine = await n.checkMyUsername();
      (await import("./ui/username.js")).initUsernames({ prompt: !mine && location.hash !== "#deploy-names", after: atHome() ? whatsNewSettled : null });
    });
    if (location.hash === "#deploy-names") import("./ui/username.js").then((u) => u.showDeployPage(app));
    else if (!openCardLink()) home();
    if (STANDALONE) startUpdates(atHome); // avviso quando all'indirizzo della pagina c'è una versione nuova
  } catch (e) {
    console.error(e);
    status.classList.add("error");
    status.textContent = e.message;
  }
}

boot();
