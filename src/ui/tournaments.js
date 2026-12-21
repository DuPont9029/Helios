// Tornei TCG/OCG (Online Duel → Tournaments): pagina con i miei tornei e quelli pubblici, creazione, iscrizione con un
// mazzo (decklist bloccata, sui relay va solo la sua impronta), turni svizzeri e tabellone finale, eliminazione diretta
// o doppia. Le regole sono in tour/logic.js, i record e il torneo dal vivo in net/tcg-tour.js; le partite si giocano
// con playTournamentMatch (play.js) con le regole del torneo.
import { h, clear, icon } from "./dom.js";
import { openModal, toast, confirmModal, alertModal, promptModal } from "./modal.js";
import { settings } from "../data/settings.js";
import { identity } from "../net/identity.js";
import { copyText } from "../net/clipboard.js";
import { loadDecks, validateDeck, banlistByName } from "../deck/deck.js";
import { openDeckBoxChooser, openDeckViewer } from "./editor.js";
import { optionsForm, playTournamentMatch } from "./play.js";
import { MIN_PLAYERS, MAX_PLAYERS, swissRounds } from "../tour/logic.js";
import {
  TOUR_RULES, newTourCode, cleanCode, tourKeys, deckList, deckHash, newSalt, sideErrors, loadMyTours, saveMyTour, forgetMyTour, myTour,
  publishListing, fetchListings, openTcgTour, NO_SHOW_MS, tourSeed,
} from "../net/tcg-tour.js";
import { publishRecord } from "../net/tournament-store.js";
import { prizeCreateFields, prizeOf, prizePanel, runArbiterDraw, NEED_NAME } from "../prize/ui.js";
import { hasUsername } from "../prize/arbiters.js";
import { prizeUnlocked } from "../prize/unlock.js";
import { verifiedName, provisionalName } from "../net/names.js";
import { reviewArbiters } from "../prize/duty.js";
import { askPayout, escrowPanel, cancelPrizeTour } from "../prize/escrow-ui.js";
import { escrowOf, onEscrow } from "../prize/escrow-run.js";
import { deskMessage, deskMatches, arbiterOrder } from "../prize/arbiter-desk.js";
import { playPrizeMatch } from "../prize/arbiter-play.js";
import { cardsHash, deckCustomCards } from "../prize/arbiter-duel.js";
import { connectViaNostr } from "../net/nostr-room.js";
import { resolveIceServers } from "../net/signaling.js";

const STRUCTURES = {
  swiss: "Swiss rounds + top cut",
  single: "Single elimination",
  double: "Double elimination",
};
const pct = (x) => `${(x * 100).toFixed(1)}%`;

let active = null; // torneo aperto (uno alla volta)

// ---------------------------------------------------------------- pagina dei tornei

export function showTournaments(app) {
  const root = clear(app.root);
  const mine = h("div.tour-list");
  const pub = h("div.tour-list");
  function drawMine() {
    const list = loadMyTours();
    clear(mine).append(
      ...(list.length
        ? list.map((t) =>
            h(
              "div.tour-tile",
              h("div.tour-tile-info", h("b", t.name || t.code), h("span.muted.small", `${t.code}${t.host ? " · you organize it" : ""}${t.deck ? ` · deck: ${t.deck.name}` : ""}`)),
              h("button.btn.small.primary", { onclick: () => showTournament(app, t.code) }, icon("open_in_new"), " Open"),
              h("button.btn.small.ghost", { title: "Remove it from this list (the tournament goes on)", onclick: () => { forgetMyTour(t.code); drawMine(); } }, icon("close"))
            )
          )
        : [h("p.muted", "No tournaments yet: create one or join with a code.")])
    );
  }
  async function drawPublic() {
    clear(pub).append(h("p.muted.small", "Loading the open tournaments…"));
    const list = await fetchListings().catch(() => []);
    clear(pub).append(
      ...(list.length
        ? list.map((t) =>
            h(
              "div.tour-tile",
              h("div.tour-tile-info", h("b", t.name), h("span.muted.small", [STRUCTURES[t.structure] ?? "", t.banlist || "No banlist", t.bestOf > 1 ? `Best of ${t.bestOf}` : "Single Duel", `${t.players ?? 0}/${t.maxPlayers ?? "?"} players`].filter(Boolean).join(" · "))),
              h("button.btn.small.primary", { onclick: () => showTournament(app, t.code) }, icon("login"), " Open")
            )
          )
        : [h("p.muted.small", "No public tournament is open right now.")])
    );
  }
  const join = async () => {
    const code = cleanCode(await promptModal("Join a tournament", "Tournament code", ""));
    if (code) showTournament(app, code);
  };
  root.append(
    h(
      "div.page.tour-page",
      h("div.page-head", h("button.btn.ghost.round.page-back", { title: "Back (right-click)", onclick: () => app.home("duel") }, icon("chevron_left")), h("h1", "Tournaments", h("small.page-sub", "TCG/OCG tournaments with your Decks: Swiss rounds, top cut, elimination brackets"))),
      h("div.tour-actions", h("button.btn.primary", { onclick: () => createTournament(app) }, icon("add"), " Create a tournament"), h("button.btn", { onclick: join }, icon("login"), " Join with a code")),
      h("section.tour-section", h("h2", "Your tournaments"), mine),
      h("section.tour-section", h("div.tour-section-head", h("h2", "Open tournaments"), h("button.btn.small.ghost", { onclick: drawPublic }, icon("refresh"), " Refresh")), pub)
    )
  );
  drawMine();
  drawPublic();
}

// ---------------------------------------------------------------- creazione

function createTournament(app) {
  const name = h("input.input", { value: `${settings.name}'s tournament`, maxLength: 60 });
  const structure = h("select.select", Object.entries(STRUCTURES).map(([k, v]) => h("option", { value: k }, v)));
  const rounds = h("input.input", { type: "number", min: 0, max: 15, value: 0, title: "0 = from the official table (4-8 players: 3 rounds, 9-16: 4, 17-32: 5, 33-64: 6)" });
  const topCut = h("select.select", h("option", { value: 8 }, "Top 8"), h("option", { value: 4 }, "Top 4"), h("option", { value: 0 }, "No top cut"));
  const roundTime = h("input.input", { type: "number", min: 0, max: 180, value: 0, title: "0 = no limit. Only in the Swiss rounds: at the end of time no new Game starts and the Match ends with the Game score (equal = draw)." });
  const maxPlayers = h("input.input", { type: "number", min: MIN_PLAYERS, max: MAX_PLAYERS, value: 32 });
  const isPublic = h("input", { type: "checkbox", checked: true });
  const hostPlays = h("input", { type: "checkbox", checked: true });
  const rules = optionsForm();
  const prize = prizeCreateFields();
  const swissOnly = [h("label.field", h("span", "Swiss rounds (0 = official table)"), rounds), h("label.field", h("span", "Top cut"), topCut), h("label.field", h("span", "Round time in minutes (0 = none)"), roundTime)];
  const sync = () => swissOnly.forEach((el) => (el.hidden = structure.value !== "swiss"));
  structure.onchange = sync;
  sync();
  openModal({
    title: "Create a tournament",
    className: "wide",
    body: [
      h("div.form-grid", h("label.field", h("span", "Name"), name), h("label.field", h("span", "Structure"), structure), ...swissOnly, h("label.field", h("span", "Max players"), maxPlayers)),
      h("label.check", hostPlays, "I play in it too"),
      h("label.check", isPublic, "List it in the open tournaments (anyone can join; otherwise only who has the code)"),
      prize.el,
      h("h3", "Duel rules"),
      rules.el,
    ],
    actions: [
      { label: "Cancel", value: null },
      {
        label: "Create",
        primary: true,
        onClick: async (close) => {
          const options = rules.read();
          let prizeInfo = null;
          try {
            prizeInfo = prize.read();
          } catch (e) {
            return toast(e.message, { kind: "error" });
          }
          const code = await newTourCode();
          const info = {
            type: "info",
            id: "info",
            name: name.value.trim().slice(0, 60) || "Tournament",
            structure: structure.value,
            rounds: structure.value === "swiss" ? Math.max(0, Math.min(15, Math.round(+rounds.value) || 0)) : 0,
            topCut: structure.value === "swiss" ? +topCut.value : 0,
            roundTime: structure.value === "swiss" ? Math.max(0, Math.min(180, Math.round(+roundTime.value) || 0)) : 0,
            maxPlayers: Math.max(MIN_PLAYERS, Math.min(MAX_PLAYERS, Math.round(+maxPlayers.value) || 32)),
            public: isPublic.checked,
            hostPlays: hostPlays.checked,
            options: { ...options, noLimits: false },
            ...(prizeInfo ? { prize: prizeInfo } : {}),
          };
          close();
          try {
            await publishRecord(await tourKeys(code), info);
            saveMyTour({ code, name: info.name, host: true, joined: Date.now() });
            if (info.public && !prizeInfo) publishListing(code, listingOf(info, 0)).catch(() => {});
            toast(`Tournament created: code ${code}`);
            showTournament(app, code, { draw: !!prizeInfo });
          } catch (e) {
            alertModal("The tournament could not be created", e?.message ?? String(e));
          }
        },
      },
    ],
  });
}

const listingOf = (info, players) => ({ name: info.name, structure: info.structure, banlist: info.options?.banlist ?? null, bestOf: info.options?.bestOf ?? 1, maxPlayers: info.maxPlayers, players });

// ---------------------------------------------------------------- pagina del torneo

export function showTournament(app, codeIn, { draw = false } = {}) {
  const code = cleanCode(codeIn);
  const root = clear(app.root);
  const me = identity().pk;
  const body = h("div.tour-body");
  const head = h("div.page-head");
  const page = h("div.page.tour-page", head, body);
  root.append(page);
  let tab = "round";
  const hooks = {
    update: () => render(),
    alive: () => page.isConnected,
    toast: (m) => toast(m, { kind: "error" }),
    challenged: (pk) => challenged(pk),
    play: (link, host, pk) => playOnline(link, host, pk),
    message: (msg, pk) => arbMessage(msg, pk),
  };
  if (active && active.code === code && !active.closed) active.hooks = hooks;
  else {
    active?.close();
    active = openTcgTour(code, hooks);
  }
  const ctl = active;
  app.onLeave = () => {};
  // Depositi dei tornei a premi: si ridisegna a ogni giro (finché la pagina è aperta).
  const offEscrow = onEscrow(() => (page.isConnected ? render() : offEscrow()));

  const T = () => ctl.tour;
  // Tornei a premi: tutti con uno username verificato (contro gli account falsi). verif: pk → nome verificato o null.
  const verif = new Map();
  const isPrize = () => !!prizeOf(T()?.info);
  const checkNames = (pks) => {
    const todo = pks.filter((pk) => pk && !verif.has(pk));
    if (!todo.length) return;
    for (const pk of todo) verif.set(pk, undefined);
    Promise.all(todo.map(async (pk) => verif.set(pk, (await verifiedName(pk).catch(() => null)) ?? null))).then(() => render(true));
  };
  const nameOf = (pk) => {
    if (!pk) return "Bye";
    // a premi: lo username verificato; senza, il nome provvisorio (non quello che si è dato da solo)
    if (isPrize() && verif.get(pk)) return verif.get(pk);
    if (isPrize() && verif.get(pk) === null) return provisionalName(pk);
    return T()?.names.get(pk) || `${pk.slice(0, 8)}…`;
  };
  const noName = (pk) => isPrize() && verif.get(pk) === null;
  const isHost = () => T()?.host === me;
  // Il mio mazzo iscritto. Se l'ultimo scelto è arrivato quando il torneo era già partito, vale quello di prima.
  const local = () => {
    const l = myTour(code);
    const reg = T()?.start ? T().regs.get(me) : null;
    if (!l?.deck?.hash || !reg || l.deck.hash === reg.hash) return l;
    const kept = (l.oldDecks ?? []).find((d) => d.hash === reg.hash);
    return kept ? { ...l, deck: kept } : l;
  };

  let lastSig = "";
  function render(force = false) {
    if (!page.isConnected) return;
    let t = T();
    // Torneo a premi e opzione non sbloccata qui: come se non ci fosse (niente nome, regole né premio).
    const hidden = !!prizeOf(t?.info) && !prizeUnlocked();
    if (hidden) t = null;
    // Si ridisegna solo se qualcosa è cambiato (la presenza arriva ogni pochi secondi: niente clic persi).
    const sig = JSON.stringify([ctl.records.length, ctl.records.reduce((a, r) => Math.max(a, r.at ?? 0), 0), [...ctl.presence].map(([k, p]) => k + p.busy), ctl.status, ctl.busy, ctl.synced, tab, Math.floor(Date.now() / 30000), !!local()?.deck, escrowOf(code)?.at]);
    if (!force && sig === lastSig) return;
    lastSig = sig;
    clear(head).append(
      h("button.btn.ghost.round.page-back", { title: "Back (right-click)", onclick: () => showTournaments(app) }, icon("chevron_left")),
      h("h1", t?.info?.name ?? "Tournament", h("small.page-sub", t?.info ? summary(t.info) : hidden ? "" : ctl.synced ? "Tournament not found: check the code" : "Loading…")),
      h("span.grow"),
      h("button.btn.small", { title: "Copy the code to invite players", onclick: () => copyText(code).then(() => toast("Code copied")) }, icon("content_copy"), ` ${code}`)
    );
    if (hidden) return clear(body).append(h("p.muted", "This tournament is not available."));
    if (!t?.info) return clear(body).append(h("p.muted", ctl.status || (ctl.synced ? "No tournament with this code." : "Loading the tournament from the relays…")));
    if (myTour(code)) saveMyTour({ ...myTour(code), name: t.info.name });
    const status = ctl.status ? h("div.tour-status", icon("sync"), ctl.status) : null;
    if (isPrize()) checkNames([t.host, ...t.regs.keys(), ...t.players, ...(t.arbiters?.list.map((a) => a.pk) ?? [])]);
    const escrow = isPrize() ? escrowPanel(t, { code, me, isHost: isHost(), cancel: () => cancelPrizeTour(ctl.publish) }) : null;
    const prize = prizePanel(t, { escrow, counted: t.start ? t.players.length : [...t.regs.keys()].filter((pk) => !noName(pk)).length, isHost: isHost(), me, online: (pk) => ctl.online(pk), draw: drawArbiters, verified: (pk) => verif.get(pk) });
    if (t.state?.done && prize) reviewArbiters(code, t, ctl.records).catch(() => {});
    if (!t.start) return clear(body).append(...[status, prize, ...registration(t)].filter(Boolean));
    clear(body).append(...[status, prize, ...started(t)].filter(Boolean));
  }

  const summary = (info) =>
    [STRUCTURES[info.structure], info.structure === "swiss" ? (info.topCut ? `Top ${info.topCut}` : "No top cut") : null, info.options?.banlist || "No banlist", info.options?.bestOf > 1 ? `Best of ${info.options.bestOf}` : "Single Duel", info.roundTime ? `${info.roundTime} min rounds` : null]
      .filter(Boolean)
      .join(" · ");

  // ------------------------------------------------ arbitri (tornei a premi)
  let drawing = false;
  async function drawArbiters() {
    const t = T();
    if (drawing || !t || t.arbiters || !isHost()) return;
    drawing = true;
    const r = await runArbiterDraw({ code, info: t.info, exclude: [...t.regs.keys()] });
    drawing = false;
    if (!r) return;
    await ctl.publish({ type: "arbiters", id: "arbiters", list: r.arbiters, threshold: r.threshold });
    toast(`${r.arbiters.length} arbiters accepted`);
  }

  // ------------------------------------------------ iscrizioni
  function registration(t) {
    const regs = [...t.regs.values()].sort((a, b) => a.at - b.at);
    const mine = t.regs.get(me);
    const full = regs.length >= t.info.maxPlayers;
    const waitArbiters = !!prizeOf(t.info) && !t.arbiters;
    const amArbiter = !!t.arbiters?.list.some((a) => a.pk === me);
    const canPlay = (!isHost() || t.info.hostPlays) && !waitArbiters && !amArbiter;
    const out = [h("h2", `Registration · ${regs.length}/${t.info.maxPlayers} players`)];
    out.push(
      h(
        "div.tour-actions",
        canPlay && !mine ? h("button.btn.primary", { disabled: full, onclick: register }, icon("how_to_reg"), full ? " Full" : " Register with a Deck") : null,
        mine ? h("button.btn", { onclick: register }, icon("swap_horiz"), " Change Deck") : null,
        mine && local()?.deck ? h("button.btn.ghost", { onclick: () => viewDeck(local().deck) }, icon("visibility"), ` ${local().deck.name}`) : null,
        mine ? h("button.btn.ghost.danger", { onclick: unregister }, icon("logout"), " Unregister") : null,
        isHost() && !waitArbiters ? h("button.btn.primary", { disabled: regs.length < MIN_PLAYERS, title: regs.length < MIN_PLAYERS ? `At least ${MIN_PLAYERS} players` : "", onclick: () => start(t, regs) }, icon("play_arrow"), " Start the tournament") : null
      )
    );
    if (mine && !local()?.deck) out.push(h("p.tour-warn", icon("warning"), "You registered from another browser: your Deck is there. Register again here to play from this browser."));
    out.push(h("p.muted.small", "Your decklist (Main, Extra and Side) is locked when you register: only its fingerprint goes on the relays. Between the Duels of a Match you side with the cards of your Side Deck."));
    out.push(h("div.tour-players", regs.map((r, i) => h(`div.tour-player${r.pk === me ? ".me" : ""}`, h("span.muted", `${i + 1}`), h("b", nameOf(r.pk)), noName(r.pk) ? h("span.tour-warn.small", { title: "Without a username this player cannot play a prize tournament: the organizer leaves them out at the start" }, icon("badge"), " no username") : null, ctl.online(r.pk) ? h("span.tour-dot.on", { title: "Online" }) : h("span.tour-dot", { title: "Offline" }), r.pk === t.host ? h("span.muted.small", "organizer") : null, isHost() && r.pk !== me ? h("button.btn.small.ghost.tour-kick", { title: "Remove this player from the tournament", onclick: () => kick(r) }, icon("person_remove")) : null))));
    if (!regs.length) out.push(h("p.muted", "Nobody registered yet."));
    return out;
  }

  const STARTED = ["The tournament has already started", "Registrations are closed: nobody can join or change Deck. If you were registered, your Deck is still the one of before."];
  async function register() {
    if (isPrize() && !prizeUnlocked()) return;
    if (isPrize() && !hasUsername()) return alertModal("Username needed", NEED_NAME);
    if (isPrize() && verif.get(T().host) === null) return alertModal("Not a valid prize tournament", "The organizer has no verified username.");
    const decks = loadDecks();
    if (!decks.length) return alertModal("No Decks", "Build a Deck first.");
    // A premi: l'indirizzo per premi e rimborsi (la quota si manda dopo, al portafoglio multifirma).
    let payout = null;
    if (isPrize()) {
      payout = await askPayout(prizeOf(T().info).entry);
      if (!payout) return;
    }
    const picked = await openDeckBoxChooser({ decks, max: 1, title: "Choose your Deck", subtitle: "Main, Extra and Side are locked for the whole tournament", label: "Your Deck" });
    if (!picked?.length) return;
    const d = decks[picked[0]];
    const opts = T().info.options;
    const errs = validateDeck({ main: d.main, extra: d.extra ?? [], side: d.side ?? [] }, opts.customBanlist ?? (opts.banlist ? banlistByName(opts.banlist) : null), { allowUnofficial: opts.allowUnofficial, pointCap: opts.pointCap });
    if (errs.length) return alertModal("This Deck is not legal in the tournament", errs.slice(0, 10).join("\n"));
    const list = deckList({ main: d.main, extra: d.extra ?? [], side: d.side ?? [] });
    const salt = newSalt();
    const hash = await deckHash(list, salt);
    // A premi, con le carte personalizzate permesse: anche l'impronta del loro contenuto (script compresi).
    const cards = isPrize() && opts.allowUnofficial ? await cardsHash(deckCustomCards(list)) : null;
    // Il torneo può essere partito mentre si sceglieva il mazzo: l'iscrizione di prima resta com'è.
    if (T().start) return alertModal(...STARTED);
    // I mazzi di prima restano: se lo start arriva insieme a questo cambio, vale ancora quello registrato.
    const was = myTour(code);
    if (was?.deck && !was.deck.hash) was.deck.hash = await deckHash(was.deck.list, was.deck.salt); // salvato da una versione vecchia
    const oldDecks = [was?.deck, ...(was?.oldDecks ?? [])].filter((x) => x?.hash).slice(0, 5);
    saveMyTour({ ...(was ?? { code, joined: Date.now() }), name: T().info.name, host: isHost(), oldDecks, deck: { name: d.name, list, salt, hash } });
    await ctl.publish({ type: "reg", id: "me", name: settings.name, hash, ...(cards ? { cards } : {}), ...(payout ? { payout } : {}) });
    toast(`Registered with ${d.name}`);
    if (isHost() && T().info.public) publishListing(code, listingOf(T().info, T().regs.size)).catch(() => {});
  }

  async function kick(r) {
    if (!(await confirmModal("Remove this player?", `${r.name} is removed from the tournament and cannot register again.`, "Remove", "Cancel", { danger: true }))) return;
    await ctl.publish({ type: "kick", id: r.pk });
  }

  async function unregister() {
    if (!(await confirmModal("Unregister?", "You leave the tournament before it starts.", "Unregister", "Stay", { danger: true }))) return;
    await ctl.publish({ type: "unreg", id: "me" });
  }

  async function start(t, regs) {
    // Tornei a premi: solo chi ha uno username verificato (controllato adesso, non dalla cache).
    let left = [];
    if (isPrize()) {
      const ok = await Promise.all(regs.map(async (r) => !!(await verifiedName(r.pk, { fresh: true }).catch(() => null))));
      left = regs.filter((_, i) => !ok[i]);
      regs = regs.filter((_, i) => ok[i]);
      if (regs.length < MIN_PLAYERS) return alertModal("Not enough players", `Only ${regs.length} registered players have a username: at least ${MIN_PLAYERS} are needed.`);
      // Solo chi ha la quota confermata (dagli arbitri); gli altri riavranno quello che hanno mandato.
      const view = escrowOf(code)?.view;
      if (!view) return alertModal("Deposits not loaded yet", "Wait a few seconds for the deposits to load, then try again.");
      const paid = regs.filter((r) => view.depOk(r.pk));
      left.push(...regs.filter((r) => !view.depOk(r.pk)).map((r) => ({ ...r, unpaid: true })));
      regs = paid;
      if (regs.length < MIN_PLAYERS) return alertModal("Not enough deposits", `Only ${regs.length} players have a confirmed deposit: at least ${MIN_PLAYERS} are needed.`);
    }
    const players = regs.slice(0, t.info.maxPlayers);
    const rounds = t.info.structure === "swiss" ? t.info.rounds || swissRounds(players.length) : 0;
    const cut = Math.min(t.info.topCut, players.length);
    const what = t.info.structure === "swiss" ? `${rounds} Swiss rounds${cut ? `, then a top ${cut}` : ""}` : STRUCTURES[t.info.structure];
    const noUser = left.filter((r) => !r.unpaid);
    const unpaid = left.filter((r) => r.unpaid);
    const without = (noUser.length ? ` Left out without a username: ${noUser.map((r) => nameOf(r.pk)).join(", ")}.` : "") + (unpaid.length ? ` Left out without a confirmed deposit (refunded): ${unpaid.map((r) => nameOf(r.pk)).join(", ")}.` : "");
    if (!(await confirmModal("Start the tournament?", `${players.length} players, ${what}. Registrations close: nobody can join or change Deck.${without}`, "Start", "Cancel"))) return;
    const names = Object.fromEntries(players.map((r) => [r.pk, r.name]));
    // Impronte dei mazzi come sono adesso (possono essere cambiati con la finestra aperta).
    const now = T().regs;
    const decks = Object.fromEntries(players.map((r) => now.get(r.pk) ?? r).map((r) => [r.pk, { hash: r.hash, ...(r.cards ? { cards: r.cards } : {}) }]));
    await ctl.publish({ type: "start", id: "start", players: players.map((r) => r.pk), names, regs: decks, rules: TOUR_RULES, seed: tourSeed(code, players.map((r) => r.pk)) });
    if (t.info.public) publishListing(code, listingOf(t.info, players.length), false).catch(() => {});
    toast("The tournament started");
  }

  const viewDeck = (deck) => openDeckViewer({ main: deck.list.main, extra: deck.list.extra, side: deck.list.side, title: deck.name, subtitle: "Your registered decklist" });

  // ------------------------------------------------ torneo in corso
  function started(t) {
    const st = t.state;
    const out = [];
    if (st.done) out.push(h("div.tour-winner", icon("emoji_events"), h("b", nameOf(st.winner)), h("span", " wins the tournament")));
    out.push(myMatchPanel(t));
    if (isHost() && t.disputes.length) out.push(disputesPanel(t));
    const tabs = [
      ["round", st.phase === "swiss" ? `Round ${st.round}/${st.rounds}` : "Matches"],
      st.standings ? ["standings", "Standings"] : null,
      st.bracket ? ["bracket", st.phase === "topcut" ? `Top ${t.info.topCut}` : "Bracket"] : null,
      ["players", `Players (${t.players.length})`],
    ].filter(Boolean);
    if (!tabs.some(([k]) => k === tab)) tab = "round";
    out.push(h("div.draft-tabs", tabs.map(([k, label]) => h(`button.draft-tab${tab === k ? ".on" : ""}`, { onclick: () => { tab = k; render(true); } }, label))));
    if (tab === "round") out.push(roundView(t));
    if (tab === "standings") out.push(standingsView(t));
    if (tab === "bracket") out.push(bracketView(t));
    if (tab === "players") out.push(h("div.tour-players", t.players.map((pk, i) => h(`div.tour-player${pk === me ? ".me" : ""}`, h("span.muted", `${i + 1}`), h("b", nameOf(pk)), ctl.online(pk) ? h("span.tour-dot.on") : h("span.tour-dot"), t.drops.has(pk) ? h("span.muted.small", t.drops.get(pk) > (st.rounds ?? 0) || !st.rounds ? "dropped" : `dropped after round ${t.drops.get(pk)}`) : null))));
    return out;
  }

  /** La mia partita da giocare (o l'ultima stato): avversario, online, Play, assenza, ritiro. */
  function myMatchPanel(t) {
    const st = t.state;
    if (t.arbiters?.list.some((a) => a.pk === me)) {
      const n = deskMatches(code);
      return h("div.tour-me", h("span.muted", `You are an arbiter of this tournament: keep Helios open, the Duels assigned to you run in this browser.${n ? ` Matches in progress: ${n}.` : ""}`));
    }
    if (!t.players.includes(me)) return h("div.tour-me", h("span.muted", isHost() ? "You organize this tournament." : "You are watching this tournament."));
    if (t.drops.has(me)) return h("div.tour-me", h("span.muted", "You dropped from the tournament."));
    const all = [...(st.swissMatches ?? st.matches ?? []), ...(st.bracket ?? [])];
    const m = all.find((x) => (x.a === me || x.b === me) && x.a && x.b && !t.results.has(x.id) && (x.ready ?? x.round === st.round));
    if (!m) {
      const left = st.done ? "The tournament is over." : st.bracket && !st.bracket.some((x) => (x.a === me || x.b === me) && !x.done) && st.phase !== "swiss" ? "You are out of the bracket." : "Waiting for the other Matches to finish.";
      return h("div.tour-me", h("span.muted", left), dropButton(t));
    }
    const opp = m.a === me ? m.b : m.a;
    const mineRec = (t.pendingSingle ?? []).find((x) => x.match.id === m.id);
    const dispute = t.disputes.find((x) => x.match.id === m.id);
    const readyAt = t.readyAt(m);
    const noShow = Date.now() - readyAt > NO_SHOW_MS;
    const timeLeft = t.info.roundTime && m.stage === "swiss" ? readyAt + t.info.roundTime * 60000 - Date.now() : null;
    const online = ctl.online(opp);
    // Torneo a premi: la partita la esegue un arbitro (nessuno dei due vede le carte nascoste dell'altro).
    if (t.arbiters) {
      const arbOnline = t.arbiters.list.some((a) => ctl.online(a.pk));
      return h(
        "div.tour-me.active",
        h("div.tour-me-head", h("span.muted.small", m.label ?? `Round ${m.round} · table ${m.table}`), h("b", `You vs ${nameOf(opp)}`), online ? h("span.tour-dot.on", { title: "Online" }) : h("span.tour-dot", { title: "Offline" }), timeLeft != null ? h("span.tour-time", icon("timer"), timeLeft > 0 ? ` ${Math.ceil(timeLeft / 60000)} min left` : " Time is up") : null),
        h("p.muted.small", "An arbiter runs this Match and signs the result. If your opponent does not show up, the arbiter gives you the win."),
        h(
          "div.tour-actions",
          h("button.btn.primary", { disabled: !arbOnline || ctl.busy || !local()?.deck, title: !local()?.deck ? "Your Deck is in another browser" : arbOnline ? "" : "No arbiter is online", onclick: () => playPrize(m) }, icon("gavel"), " Play the Match"),
          dropButton(t)
        )
      );
    }
    return h(
      "div.tour-me.active",
      h("div.tour-me-head", h("span.muted.small", m.label ?? `Round ${m.round} · table ${m.table}`), h("b", `You vs ${nameOf(opp)}`), online ? h("span.tour-dot.on", { title: "Online" }) : h("span.tour-dot", { title: "Offline" }), timeLeft != null ? h("span.tour-time", icon("timer"), timeLeft > 0 ? ` ${Math.ceil(timeLeft / 60000)} min left` : " Time is up") : null),
      dispute ? h("p.tour-warn", icon("gavel"), "The two results of this Match are different: the organizer decides.") : null,
      mineRec ? h("p.muted.small", `${mineRec.record.pk === me ? "Your" : `${nameOf(opp)}'s`} result is in: it counts in a few minutes unless the other player sends a different one.`) : null,
      h(
        "div.tour-actions",
        h("button.btn.primary", { disabled: !online || ctl.busy || !local()?.deck, title: !local()?.deck ? "Your Deck is in another browser" : online ? "" : "Your opponent is offline", onclick: () => challenge(opp) }, icon("swords"), " Play the Match"),
        noShow && !online ? h("button.btn", { onclick: () => claimNoShow(m) }, icon("person_off"), " Opponent did not show up") : null,
        dropButton(t)
      )
    );
  }

  const dropButton = (t) =>
    t.state.done || t.drops.has(me) || !t.players.includes(me)
      ? null
      : h("button.btn.ghost.danger", { onclick: () => drop() }, icon("exit_to_app"), " Drop");

  async function drop() {
    if (!(await confirmModal("Drop from the tournament?", "You are not paired any more. A Match you have not played yet is lost.", "Drop", "Stay", { danger: true }))) return;
    // Lo stato di adesso: con la finestra aperta può essere cominciato un altro turno.
    const t = T();
    const st = t?.state;
    if (!st || st.done || t.drops.has(me)) return;
    // Il ritiro dopo questo turno, poi la partita non giocata: persa (2-0 per l'avversario). In quest'ordine: se la resa
    // chiude il turno, il ritiro è già pubblicato prima che cominci quello nuovo.
    const all = [...(st.swissMatches ?? st.matches ?? []), ...(st.bracket ?? [])];
    const m = all.find((x) => (x.a === me || x.b === me) && x.a && x.b && !t.results.has(x.id) && (x.ready ?? x.round === st.round));
    await ctl.publish({ type: "drop", id: "me", after: st.phase === "swiss" ? st.round : 0 });
    if (m) await ctl.publish({ type: "result", id: m.id, vs: [m.a, m.b], wins: m.a === me ? [0, 2] : [2, 0], why: "drop" });
  }

  async function claimNoShow(m) {
    if (!(await confirmModal("Opponent did not show up?", `You win ${nameOf(m.a === me ? m.b : m.a)}'s Match 2-0. If they send a different result, the organizer decides.`, "Claim the win", "Cancel"))) return;
    await ctl.publish({ type: "result", id: m.id, vs: [m.a, m.b], wins: m.a === me ? [2, 0] : [0, 2], why: "noshow" });
  }

  function disputesPanel(t) {
    return h(
      "div.tour-disputes",
      h("h3", icon("gavel"), " Results to decide"),
      t.disputes.map(({ match: m, records }) =>
        h(
          "div.tour-dispute",
          h("b", `${nameOf(m.a)} vs ${nameOf(m.b)}`),
          h("span.muted.small", records.map((r) => `${nameOf(r.pk)}: ${r.wins[0] === r.wins[1] ? "draw" : `${nameOf(r.wins[0] > r.wins[1] ? m.a : m.b)} won`} ${Math.max(...r.wins)}–${Math.min(...r.wins)}${r.why === "noshow" ? " (no show)" : ""}`).join(" · ")),
          h("button.btn.small", { onclick: () => decide(m, [2, 0]) }, `${nameOf(m.a)} wins 2-0`),
          h("button.btn.small", { onclick: () => decide(m, [0, 2]) }, `${nameOf(m.b)} wins 2-0`),
          m.stage === "swiss" ? h("button.btn.small", { onclick: () => decide(m, [1, 1]) }, "Draw") : null
        )
      )
    );
  }
  const decide = (m, wins) => ctl.publish({ type: "decide", id: m.id, vs: [m.a, m.b], wins });

  // ------------------------------------------------ viste
  function resultText(t, m) {
    if (m.known === false && !m.done) return "—";
    if (!m.b || !m.a) return "Bye";
    const r = t.results.get(m.id);
    if (r) return `${r.wins[0]}–${r.wins[1]}${r.why === "noshow" ? " (no show)" : r.why === "drop" ? " (drop)" : r.by === "host" ? " (organizer)" : ""}`;
    if (t.disputes.some((x) => x.match.id === m.id)) return "Disputed";
    return m.forfeit ? "Forfeit" : "—";
  }

  function roundView(t) {
    const st = t.state;
    const list = st.phase === "swiss" ? st.current : st.bracket.filter((m) => m.ready || (m.a && m.b && !m.done));
    if (!list.length) return h("p.muted", st.done ? "All the Matches are played." : "No Match to play right now.");
    return h(
      "table.tour-table",
      h("thead", h("tr", h("th", st.phase === "swiss" ? "Table" : "Match"), h("th", "Player"), h("th", "Player"), h("th", "Result"))),
      h("tbody", list.map((m) => h(`tr${m.a === me || m.b === me ? ".me" : ""}`, h("td", m.table ?? m.label), h("td", nameOf(m.a)), h("td", nameOf(m.b)), h("td", resultText(t, m)))))
    );
  }

  function standingsView(t) {
    const rows = t.state.standings;
    return h(
      "table.tour-table",
      h("thead", h("tr", h("th", "#"), h("th", "Player"), h("th", "Points"), h("th", "W-L-D"), h("th", { title: "Opponents' match win percentage" }, "OMW%"), h("th", { title: "Opponents' opponents' match win percentage" }, "OOMW%"))),
      h("tbody", rows.map((r, i) => h(`tr${r.pk === me ? ".me" : ""}${t.drops.has(r.pk) ? ".dropped" : ""}`, h("td", `${i + 1}`), h("td", nameOf(r.pk)), h("td", h("b", `${r.points}`)), h("td", `${r.wins}-${r.losses}-${r.draws}`), h("td", pct(r.omw)), h("td", pct(r.oomw)))))
    );
  }

  function bracketView(t) {
    // Senza le partite vuote (nessuno dei due giocatori, es. due Bye nel tabellone dei perdenti).
    const ms = t.state.bracket.filter((m) => !m.skip && !(m.done && !m.a && !m.b));
    const cols = new Map();
    for (const m of ms) {
      const k = `${m.stage}|${m.round}`;
      cols.set(k, [...(cols.get(k) ?? []), m]);
    }
    const stageTitle = { winners: "Winners", losers: "Losers", final: "Final" };
    const groups = ["winners", "losers", "final"].map((s) => [...cols].filter(([k]) => k.startsWith(`${s}|`))).filter((g) => g.length);
    const side = (m, p, known) => h(`div.tour-slot${p && p === m.winner ? ".win" : ""}${p === me ? ".me" : ""}`, h("span", p ? nameOf(p) : known === false ? "…" : "Bye"));
    return h(
      "div.tour-bracket",
      groups.map((g) =>
        h(
          "div.tour-bracket-part",
          groups.length > 1 ? h("h3", stageTitle[g[0][0].split("|")[0]]) : null,
          h("div.tour-bracket-cols", g.map(([, list]) => h("div.tour-bracket-col", h("span.muted.small", list[0].label), list.map((m) => h(`div.tour-match${m.a === me || m.b === me ? ".mine" : ""}`, side(m, m.a, m.aKnown), side(m, m.b, m.bKnown), h("span.muted.small", resultText(t, m)))))))
        )
      )
    );
  }

  // ------------------------------------------------ partite
  async function challenge(opp) {
    if (!local()?.deck) return toast("Your registered Deck is in another browser", { kind: "error" });
    await ctl.challenge(opp);
  }

  async function challenged(pk) {
    const t = T();
    const st = t?.state;
    if (!st || !local()?.deck || isPrize()) return false;
    const all = [...(st.swissMatches ?? st.matches ?? []), ...(st.bracket ?? [])];
    const m = all.find((x) => ((x.a === me && x.b === pk) || (x.b === me && x.a === pk)) && !t.results.has(x.id));
    if (!m) return false;
    return confirmModal("Tournament Match", `${nameOf(pk)} is ready to play your Match (${m.label ?? `round ${m.round}`}).`, "Play", "Not now");
  }

  /** Partita del torneo: regole del torneo, decklist registrata controllata dall'avversario, risultato sui relay. */
  function playOnline(link, host, pk) {
    const t = T();
    const st = t.state;
    const all = [...(st.swissMatches ?? st.matches ?? []), ...(st.bracket ?? [])];
    const m = all.find((x) => ((x.a === me && x.b === pk) || (x.b === me && x.a === pk)) && !t.results.has(x.id));
    const deck = local()?.deck;
    if (!m || !deck) {
      link.close();
      return Promise.resolve();
    }
    const opts = t.info.options;
    const readyAt = t.readyAt(m);
    return new Promise((resolve) => {
      playTournamentMatch(app, {
        link,
        host,
        deck: { name: deck.name, main: [...deck.list.main], extra: [...deck.list.extra], side: [...deck.list.side] },
        bestOf: opts.bestOf,
        options: { ...opts },
        timeUp: t.info.roundTime && m.stage === "swiss" ? (early = 0) => Date.now() + early > readyAt + t.info.roundTime * 60000 : null,
        extraHello: { tour: { list: deck.list, salt: deck.salt } },
        checkHello: (hello, options) => checkOpponent(t, pk, hello, options),
        // Il Side Deck si controlla prima di Ready con la stessa regola dell'avversario.
        checkSide: (d) => sideErrors(d, deckList(deck.list)),
        // Duello singolo in pareggio: vale nei turni svizzeri; nel tabellone si rigioca.
        draws: m.stage === "swiss",
        onDone: (result, { drawn = false } = {}) => {
          if (drawn) toast("The Duel was a draw: play the Match again");
          if (result) {
            const wins = m.a === me ? result.wins : [result.wins[1], result.wins[0]];
            ctl.publish({ type: "result", id: m.id, vs: [m.a, m.b], wins }).catch(() => toast("The result could not reach the relays: it will be sent again", { kind: "error" }));
            toast(result.wins[0] === result.wins[1] ? `Draw ${result.wins[0]}–${result.wins[1]}` : result.won ? `Match won ${result.wins[0]}–${result.wins[1]}` : `Match lost ${result.wins[0]}–${result.wins[1]}`);
          }
          resolve();
          showTournament(app, code);
        },
      });
    });
  }

  // ---------------------------------------------------------------- partite con l'arbitro (tornei a premi)

  const arbWait = new Map(); // id della partita → risolve con la risposta dell'arbitro

  function arbMessage(msg, pk) {
    if (msg.t === "arb-req") return deskMessage(code, ctl, msg, pk);
    if (!T()?.arbiters?.list.some((a) => a.pk === pk)) return;
    if (msg.t === "arb-go" || msg.t === "arb-no") return arbWait.get(msg.id)?.(msg);
    // L'arbitro ha la mia partita (l'ha chiesta l'avversario): mi collego anch'io.
    if (msg.t === "arb-call" && page.isConnected && !ctl.busy) {
      const m = myMatch(T());
      if (m?.id === msg.id) playPrize(m, pk);
    }
  }

  const myMatch = (t) => {
    const st = t?.state;
    const all = [...(st?.swissMatches ?? st?.matches ?? []), ...(st?.bracket ?? [])];
    return all.find((x) => (x.a === me || x.b === me) && x.a && x.b && !t.results.has(x.id) && (x.ready ?? x.round === st.round)) ?? null;
  };

  /** Chiede la partita m a un arbitro collegato (il primo dell'ordine della partita) e la gioca. */
  async function playPrize(m, preferred = null) {
    const t = T();
    const deck = local()?.deck;
    if (!t || !deck || ctl.busy) return;
    const order = await arbiterOrder(t, m.id);
    let arb = preferred && ctl.online(preferred) ? preferred : order.find((pk) => pk !== me && ctl.online(pk));
    if (!arb) return toast("No arbiter is online: wait for one to come back", { kind: "error" });
    ctl.setBusy(true);
    render(true);
    const done = () => {
      ctl.setBusy(false);
      render(true);
    };
    let ans = null;
    for (let hops = 0; hops < 3; hops++) {
      const wait = new Promise((resolve) => {
        arbWait.set(m.id, resolve);
        setTimeout(() => resolve(null), 30000);
      });
      ctl.sendTo(arb, { t: "arb-req", id: m.id });
      ans = await wait;
      arbWait.delete(m.id);
      if (ans?.t === "arb-no" && ans.to && ctl.online(ans.to) && ans.to !== arb) {
        arb = ans.to;
        continue;
      }
      break;
    }
    if (ans?.t !== "arb-go") {
      toast(ans?.why ? `The arbiter refused: ${ans.why}` : "The arbiter did not answer: try again", { kind: "error" });
      return done();
    }
    const iceServers = await resolveIceServers().catch(() => []);
    const c = connectViaNostr({ room: ans.code, iceServers, forceRelay: settings.forceRelay });
    let link;
    try {
      ({ link } = await Promise.race([c.ready, new Promise((_, rej) => setTimeout(() => rej(new Error("The connection did not open")), 60000))]));
    } catch (e) {
      c.cancel?.();
      toast(`Match not started: ${e.message}`, { kind: "error" });
      return done();
    }
    await new Promise((resolve) =>
      playPrizeMatch(app, link, {
        list: deck.list,
        salt: deck.salt,
        name: settings.name,
        options: t.info.options,
        onDone: (res) => {
          if (res) toast(res.won ? `Match won ${res.score.join("–")}` : `Match lost ${res.score.join("–")}`);
          resolve();
          showTournament(app, code);
        },
      })
    );
    ctl.setBusy(false);
  }

  /** L'avversario è quello giusto, con la decklist registrata (impronta) e le regole del torneo. */
  async function checkOpponent(t, pk, hello, options) {
    const errs = [];
    if (hello.pk !== pk) errs.push("This is not your tournament opponent.");
    const reg = t.regs.get(pk);
    const tour = hello.tour;
    if (!tour?.list || !reg) errs.push("Your opponent did not send the registered decklist.");
    else {
      if ((await deckHash(tour.list, tour.salt)) !== reg.hash) errs.push("Your opponent's decklist is not the one registered for the tournament.");
      errs.push(...sideErrors(hello.deck, deckList(tour.list)).map((e) => `Opponent's Deck: ${e}`));
    }
    // Regole dell'host del duello uguali a quelle del torneo.
    const o = t.info.options;
    for (const k of ["mode", "lp", "hand", "draw", "banlist", "timer", "bestOf", "allowUnofficial"]) {
      if ((options[k] ?? null) !== (o[k] ?? null) && !(k === "allowUnofficial" && !options[k] === !o[k])) errs.push(`The Duel rules are not the tournament ones (${k}).`);
    }
    return errs;
  }

  render();
  // Torneo a premi appena creato: si sorteggiano subito gli arbitri (quando il torneo è arrivato dai relay).
  if (draw) {
    const until = Date.now() + 30000;
    const wait = setInterval(() => {
      if (T()?.info && isHost()) {
        clearInterval(wait);
        drawArbiters();
      } else if (Date.now() > until || !page.isConnected) clearInterval(wait);
    }, 500);
  }
  // Il tempo del turno e l'assenza dell'avversario cambiano col passare dei minuti.
  const tick = setInterval(() => (page.isConnected ? render() : clearInterval(tick)), 30000);
}
