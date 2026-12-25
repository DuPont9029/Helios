// Schermate di avvio partita: contro CPU, prova in solitario, online P2P.
import { h, clear, icon } from "./dom.js";
import { openModal, toast, alertModal, confirmModal, promptModal } from "./modal.js";
import { db } from "../data/db.js";
import { settings } from "../data/settings.js";
import { customBanlistFor, banlistHash } from "../data/custom-banlists.js";
import { banlistSelect } from "./banlists.js";
import { loadDecks, validateDeck, banlistByName } from "../deck/deck.js";
import { DUEL_MODES } from "../core/constants.js";
import { DuelSession } from "../duel/session.js";
import { TIMER_PRESETS } from "../duel/clock.js";
import { MAX_BEST_OF, clampBestOf, newSeries } from "../duel/series.js";
import { validSleeve } from "../data/sleeve.js";
import { pendulumIcons } from "../data/pendulum.js";
import { moaiConfig, MOAI_CPU } from "../data/moai.js";
import { deckRarities, WIN_POINTS } from "../data/challenges.js";
import { openSideEditor } from "./editor.js";
import { connectViaServer, createInvite, acceptInvite, completeInvite, waitOpen, signalingAvailable, resolveIceServers } from "../net/signaling.js";
import { connectViaNostr, isNostrCode } from "../net/nostr-room.js";
import { LinkMux, negotiate } from "../net/match.js";
import { findMatch, watchSeeks, queueOf, MM_PROTO } from "../net/matchmaking.js";
import { leaderboard, republishOutbox, START_RATING, cachedLeaderboard } from "../net/elo.js";
import { titleOf, MASTER_TITLES } from "../data/titles.js";
import { namesActive, displayName, resolveNames, verifiedName } from "../net/names.js";
import { nameRequests, payRequest, declineRequest as declineNameRequest, onNameRequests } from "./username.js";
import { openProfileCard, avatarEl } from "./profile-card.js";
import { startStateBox, startDuelConfig } from "./start-state.js";
import { fetchProfiles, cachedProfile, recordPlayedDeck, schedulePublish } from "../net/public-profile.js";
import { identity, shortKey, npubOf, pubkeyFrom } from "../net/identity.js";
import { relayStatus, socialState, presenceOf, addFriend, acceptRequest, declineRequest, removeFriend, renameFriend, rememberOpponent, onSocialChange, sendInvite, cancelInvite, onInviteReply, syncProfile, INVITE_SECONDS } from "../net/social.js";
import { unpackSignal } from "../net/peer.js";
import { watchFriend, reportsBox } from "./coaching.js";
import { COACHING } from "../data/features.js";
import { clipboardWatchable, copyText, watchClipboard } from "../net/clipboard.js";
import "../styles/play.css";

// Codice di una stanza online: 6 caratteri (server di segnalazione) o 8 (Nostr), senza 0/O e 1/I.
const ROOM_CODE = /^(?:[A-HJ-NP-Z2-9]{6}|[A-HJ-NP-Z2-9]{8})$/;

// ---------------------------------------------------------------- componenti comuni

function deckSelect(decks, selectedId) {
  const sel = h("select.select", decks.map((d) => h("option", { value: d.id }, `${d.name} (${d.main.length}/${d.extra.length})`)));
  if (selectedId && decks.some((d) => d.id === selectedId)) sel.value = selectedId;
  return sel;
}

// Preset delle impostazioni di gioco: quelli già pronti (formati comuni) e quelli salvati dal giocatore
// (settings.gamePresets). La banlist si cerca per nome, così il preset vale anche con le liste nuove.
const banlistLike = (re) => db.banlists.find((b) => re.test(b.name))?.name ?? "";
const BUILTIN_PRESETS = [
  ["Standard TCG", () => ({ mode: "MR5", banlist: banlistLike(/TCG/), lp: 8000, hand: 5, draw: 1, bestOf: 1 })],
  ["TCG match (best of 3)", () => ({ mode: "MR5", banlist: banlistLike(/TCG/), lp: 8000, hand: 5, draw: 1, bestOf: 3, timer: "omega" })],
  ["Standard OCG", () => ({ mode: "MR5", banlist: banlistLike(/OCG/), lp: 8000, hand: 5, draw: 1, bestOf: 1 })],
  ["GOAT format", () => ({ mode: "GOAT", banlist: banlistLike(/GOAT/), lp: 8000, hand: 5, draw: 1, bestOf: 1 })],
  ["Genesys (100 points)", () => ({ mode: "MR5", banlist: banlistLike(/^Genesys$/), pointCap: 100, lp: 8000, hand: 5, draw: 1, bestOf: 1 })],
  ["Speed Duel", () => ({ mode: "SPEED", banlist: banlistLike(/Speed/), lp: 4000, hand: 4, draw: 1, bestOf: 1 })],
  ["No banlist", () => ({ mode: "MR5", banlist: "", lp: 8000, hand: 5, draw: 1, bestOf: 1 })],
  // Per provare i mazzi del draft: nessun limite di deck building (numero di carte, copie, banlist).
  ["Draft testing (no Deck limits)", () => ({ mode: "MR5", banlist: "", lp: 8000, hand: 5, draw: 1, bestOf: 1, noLimits: true })],
];
const userPresets = () => (Array.isArray(settings.gamePresets) ? settings.gamePresets.filter((p) => p?.name && p.values) : []);

export function optionsForm({ host = true } = {}) {
  const mode = h("select.select", Object.entries(DUEL_MODES).map(([k, m]) => h("option", { value: k }, m.label)));
  // Con "Custom banlists…" per crearne e modificarne (ui/banlists.js).
  const banlist = banlistSelect("select");
  banlist.value = settings.lastBanlist ?? db.banlists[0]?.name ?? "";
  const lp = h("input.input", { type: "number", value: 8000, min: 1, max: 999999, step: 500 });
  const hand = h("input.input", { type: "number", value: 5, min: 0, max: 20 });
  const draw = h("input.input", { type: "number", value: 1, min: 0, max: 10 });
  const unofficial = h("input", { type: "checkbox" });
  const noLimits = h("input", { type: "checkbox" });
  const timer = h("select.select", Object.entries(TIMER_PRESETS).map(([k, t]) => h("option", { value: k }, t ? t.label : "Off")));
  // Partita al meglio di 3 o 5 duelli (online la sceglie l'host).
  // Partita al meglio di N duelli (N a scelta; 1 = duello singolo). Con N > 1 tra i duelli si fa il side deck.
  const bestOf = h("input.input", { type: "number", min: 1, max: MAX_BEST_OF, step: 2, value: clampBestOf(settings.lastBestOf ?? 1), title: "Best of N Duels, N odd (1 = single Duel). With more than 1, you side deck between the Duels." });
  // Solo numeri dispari: un valore pari scritto a mano diventa il dispari successivo.
  bestOf.addEventListener("change", () => (bestOf.value = clampBestOf(bestOf.value)));
  timer.value = settings.lastTimer in TIMER_PRESETS ? settings.lastTimer : "omega";
  // Genesys: tetto dei punti del mazzo (100 di norma, chi organizza può sceglierne un altro).
  const pointCap = h("input.input", { type: "number", min: 0, max: 10000, step: 5, value: settings.lastPointCap ?? 100, title: "Maximum total points of the Main, Extra and Side Deck" });
  const capField = h("label.field", h("span", "Point cap"), pointCap);
  const pointsList = () => !!banlistByName(banlist.value)?.points;
  const drawCap = () => (capField.hidden = !pointsList());
  banlist.addEventListener("change", drawCap);
  const capValue = () => Math.max(0, Math.min(10000, Math.round(+pointCap.value) || 0));

  const values = () => ({ mode: mode.value, banlist: banlist.value, lp: +lp.value, hand: +hand.value, draw: +draw.value, timer: timer.value, bestOf: clampBestOf(bestOf.value), unofficial: unofficial.checked, noLimits: noLimits.checked, ...(pointsList() ? { pointCap: capValue() } : {}) });
  const apply = (v) => {
    if (v.mode in DUEL_MODES) mode.value = v.mode;
    if (v.banlist === "" || db.banlists.some((b) => b.name === v.banlist)) banlist.value = v.banlist;
    if (v.lp) lp.value = v.lp;
    if (v.hand != null) hand.value = v.hand;
    if (v.draw != null) draw.value = v.draw;
    if (v.timer in TIMER_PRESETS) timer.value = v.timer;
    if (v.bestOf) bestOf.value = clampBestOf(v.bestOf);
    unofficial.checked = !!v.unofficial;
    noLimits.checked = !!v.noLimits;
    if (Number.isInteger(v.pointCap)) pointCap.value = v.pointCap;
    drawCap();
  };
  const preset = h("select.select");
  const delPreset = h("button.btn.small.ghost", { title: "Delete this saved preset" }, icon("delete"));
  const drawPresets = (value = "") => {
    clear(preset).append(
      h("option", { value: "" }, "Custom"),
      h("optgroup", { label: "Formats" }, BUILTIN_PRESETS.map(([name], i) => h("option", { value: `b${i}` }, name))),
      userPresets().length ? h("optgroup", { label: "Your presets" }, userPresets().map((p, i) => h("option", { value: `u${i}` }, p.name))) : null
    );
    preset.value = value;
    delPreset.hidden = !preset.value.startsWith("u");
  };
  preset.addEventListener("change", () => {
    const k = preset.value;
    if (k.startsWith("b")) apply(BUILTIN_PRESETS[+k.slice(1)][1]());
    if (k.startsWith("u")) apply(userPresets()[+k.slice(1)].values);
    delPreset.hidden = !k.startsWith("u");
    settings.lastPreset = k.startsWith("u") ? userPresets()[+k.slice(1)].name : k;
  });
  // Un campo cambiato a mano: non è più il preset scelto.
  for (const x of [mode, banlist, lp, hand, draw, timer, bestOf, unofficial, noLimits, pointCap]) x.addEventListener("change", () => { drawPresets(""); settings.lastPreset = ""; });
  const savePreset = h("button.btn.small.ghost", {
    title: "Save these settings as a preset",
    onclick: async () => {
      const name = (await promptModal("Save preset", "Preset name", ""))?.trim().slice(0, 40);
      if (!name) return;
      const list = userPresets().filter((p) => p.name !== name);
      settings.gamePresets = [...list, { name, values: values() }];
      settings.lastPreset = name;
      drawPresets(`u${settings.gamePresets.length - 1}`);
      toast(`Preset saved: "${name}"`);
    },
  }, icon("save"), " Save preset");
  delPreset.addEventListener("click", async () => {
    const p = userPresets()[+preset.value.slice(1)];
    if (!p || !(await confirmModal("Delete preset", `Delete the preset "${p.name}"?`, "Delete", "Cancel", { danger: true }))) return;
    settings.gamePresets = userPresets().filter((x) => x.name !== p.name);
    settings.lastPreset = "";
    drawPresets("");
  });
  // Si riparte dall'ultimo preset scelto (se esiste ancora).
  const last = settings.lastPreset ?? "";
  const lastUser = userPresets().findIndex((p) => p.name === last);
  const start = lastUser >= 0 ? `u${lastUser}` : /^b\d+$/.test(last) && BUILTIN_PRESETS[+last.slice(1)] ? last : "";
  drawPresets(start);
  if (start.startsWith("u")) apply(userPresets()[lastUser].values);
  else if (start) apply(BUILTIN_PRESETS[+start.slice(1)][1]());
  // Custom: le ultime regole usate (mano iniziale, Life Points, pescate... non tornano ai valori predefiniti).
  else if (settings.lastRules) apply(settings.lastRules);

  const el = h(
    "div.form-grid",
    h("div.field.preset-row", h("span", "Preset"), h("div.preset-tools", preset, savePreset, delPreset)),
    h("label.field", h("span", "Rules"), mode),
    h("label.field", h("span", "Banlist"), banlist),
    capField,
    h("label.field", h("span", "Life Points"), lp),
    h("label.field", h("span", "Starting hand"), hand),
    h("label.field", h("span", "Draws per turn"), draw),
    h("label.field", h("span", "Timer"), timer),
    h("label.field", h("span", "Match: best of"), bestOf),
    h("label.check", unofficial, "Allow unofficial cards (anime/custom)"),
    h("label.check", { title: "Any number of cards and copies, no banlist: to test the Decks of a draft" }, noLimits, "No Deck building limits")
  );
  if (!host) el.hidden = true;
  drawCap();
  return {
    el,
    /** Imposta le regole (es. quelle di chi sta cercando un duello nel matchmaking). */
    set(v) {
      apply(v);
      drawPresets("");
    },
    read() {
      settings.lastRules = values();
      settings.lastBanlist = banlist.value;
      settings.lastTimer = timer.value;
      settings.lastBestOf = clampBestOf(bestOf.value);
      if (pointsList()) settings.lastPointCap = capValue();
      return {
        bestOf: clampBestOf(bestOf.value),
        mode: mode.value,
        flags: String(DUEL_MODES[mode.value].flags),
        banlist: banlist.value || null,
        // Banlist personalizzata: va all'ospite intera (lui non ce l'ha).
        customBanlist: customBanlistFor(banlist.value),
        lp: Math.max(1, +lp.value || 8000),
        hand: Math.max(0, +hand.value || 0),
        draw: Math.max(0, +draw.value || 0),
        allowUnofficial: unofficial.checked,
        noLimits: noLimits.checked,
        timer: timer.value,
        ...(pointsList() ? { pointCap: capValue() } : {}),
      };
    },
  };
}

function checkDeck(deck, options) {
  const errors = validateDeck(deck, options.banlist ? banlistByName(options.banlist) : null, { allowUnofficial: options.allowUnofficial, pointCap: options.pointCap, noLimits: options.noLimits });
  if (errors.length) {
    alertModal("Invalid Deck", errors.slice(0, 10).join("\n"));
    return false;
  }
  return true;
}

function startSession(app, cfg) {
  const container = clear(app.root);
  const session = new DuelSession({ onExit: () => app.home(), ...cfg });
  app.current = session;
  session.start(container);
}

const randSeed = () => [...crypto.getRandomValues(new BigUint64Array(4))].map((x) => String(x || 1n));

// ---------------------------------------------------------------- contro CPU / solitario

/** Duello di prova: chiede chi inizia. true = giocatore 1, false = giocatore 2, null = annullato. */
function askFirst(a, b) {
  return openModal({
    title: "Who goes first?",
    body: [h("p", `Player 1: ${a.name}\nPlayer 2: ${b.name}`)],
    actions: [
      { label: "Cancel", value: null },
      { label: "Player 2 goes first", value: false },
      { label: "Player 1 goes first", value: true, primary: true },
    ],
  }).result.then((v) => (v === undefined ? null : v));
}

export function showLocalSetup(app, { vsCpu }) {
  const decks = loadDecks();
  if (!decks.length) return alertModal("No Decks", "Create a Deck in the Deck Editor.");
  const mine = deckSelect(decks, settings.lastDeck);
  const other = deckSelect(decks, decks[1]?.id);
  const opts = optionsForm();
  const first = h("select.select", h("option", { value: "coin" }, "Coin toss"), h("option", { value: "me" }, "I go first"), h("option", { value: "other" }, "Opponent goes first"));
  // Solo contro la CPU: si può pescare nell'ordine del mazzo (per provare una mano precisa). Online si mescola sempre.
  const draws = h("select.select",
    h("option", { value: "random" }, "Shuffled (random draws)"),
    h("option", { value: "ordered" }, "In Deck order (first card = first draw)"));
  draws.value = settings.lastDrawOrder === "ordered" ? "ordered" : "random";
  // Duello di prova: ordine di pesca per entrambi i giocatori e giocatore 2 senza mazzo (passa sempre).
  const testDraws = h("select.select",
    h("option", { value: "random" }, "Shuffled"),
    h("option", { value: "ordered" }, "In Deck order (first card = first draw)"));
  testDraws.value = settings.testDrawOrder === "ordered" ? "ordered" : "random";
  const opponent = h("select.select",
    h("option", { value: "deck" }, "With a Deck"),
    h("option", { value: "none" }, "No Deck (always passes)"));
  opponent.value = settings.testOpponent === "none" ? "none" : "deck";
  const otherField = h("label.field", h("span", vsCpu ? "CPU Deck" : "Player 2 Deck"), other);
  // Mano e board di partenza scelte nel deck builder (ui/start-state.js), per entrambi i giocatori.
  const start = startStateBox({ labels: vsCpu ? { me: "You", opp: "CPU" } : { me: "Player 1", opp: "Player 2" } });
  const syncOpponent = () => (otherField.hidden = !vsCpu && opponent.value === "none");
  opponent.addEventListener("change", syncOpponent);
  syncOpponent();
  openModal({
    title: vsCpu ? "Vs CPU" : "Test Duel (you control both players)",
    className: "wide",
    body: [
      // Nel duello di prova chi inizia si sceglie sempre all'avvio (vedi askFirst).
      h("div.form-grid",
        h("label.field", h("span", vsCpu ? "Your Deck" : "Player 1 Deck"), mine),
        !vsCpu && h("label.field", h("span", "Player 2"), opponent),
        otherField,
        vsCpu && h("label.field", h("span", "Who goes first"), first),
        vsCpu && h("label.field", h("span", "Your draws"), draws),
        !vsCpu && h("label.field", h("span", "Draws (both players)"), testDraws)),
      start.el,
      opts.el,
      vsCpu && h("p.muted.small", "The CPU is a simple AI: it plays legal moves but is not a real challenge. Useful for testing Decks."),
    ],
    actions: [
      { label: "Cancel", value: null },
      {
        label: "Start Duel",
        primary: true,
        onClick: async (close) => {
          const options = opts.read();
          const startState = start.read();
          let a = decks.find((d) => d.id === mine.value);
          const noDeck = !vsCpu && opponent.value === "none";
          let b = noDeck ? { name: "No Deck", main: [], extra: [], side: [] } : decks.find((d) => d.id === other.value);
          const savedA = a;
          const savedB = b;
          if (!checkDeck(a, options)) return;
          if (!vsCpu && !noDeck && !checkDeck(b, options)) return;
          settings.lastDeck = a.id;
          let meFirst;
          if (vsCpu) meFirst = first.value === "coin" ? Math.random() < 0.5 : first.value === "me";
          else {
            meFirst = await askFirst(a, b);
            if (meFirst == null) return; // annullato: resta aperta la configurazione
          }
          // Partita al meglio di N: punteggio condiviso tra i duelli (giocatore 1 / umano = "me").
          let series = newSeries(options.bestOf);
          // Avvio del duello; il duello di prova si può rigiocare con gli stessi mazzi (rivincita).
          const launch = (meFirst) => {
            const decksByTurn = meFirst ? [a, b] : [b, a];
            const me = meFirst ? 0 : 1;
            const names = [];
            names[me] = settings.name;
            names[1 - me] = vsCpu ? "CPU" : "Player 2";
            const controllers = [];
            controllers[me] = "local";
            controllers[1 - me] = vsCpu ? "ai" : noDeck ? "pass" : "local";
            toast(meFirst ? "You go first!" : `${names[1 - me]} goes first`);
            // Mazzo in ordine solo per il giocatore contro la CPU; il mazzo della CPU è sempre mescolato.
            if (vsCpu) settings.lastDrawOrder = draws.value;
            const shuffle = [true, true];
            if (vsCpu && draws.value === "ordered") shuffle[me] = false;
            if (!vsCpu) {
              settings.testDrawOrder = testDraws.value;
              settings.testOpponent = opponent.value;
              if (testDraws.value === "ordered") shuffle.fill(false);
            }
            // Senza mazzo il giocatore 2 non pesca mai (un mazzo vuoto altrimenti farebbe perdere il duello).
            const noDraw = [false, false];
            if (noDeck) noDraw[1 - me] = true;
            const sleeves = [null, null];
            sleeves[me] = validSleeve(settings.sleeve);
            const pendulums = [null, null];
            pendulums[me] = pendulumIcons();
            // La CPU ha il suo Moai; nel Test Duel il giocatore 2 ha quello predefinito.
            const moais = [null, null];
            moais[me] = moaiConfig();
            if (vsCpu) moais[1 - me] = MOAI_CPU;
            const rarities = [null, null];
            rarities[me] = settings.rarities ? deckRarities(savedA) : null;
            // Mano scelta o pesca in ordine: è una prova, non conta per le sfide.
            const challenge = settings.rarities && vsCpu && !startState && shuffle[me] ? { deck: savedA, points: WIN_POINTS.cpu } : null;
            // Stato di partenza: carte in mano per prime, carte già in gioco (tolte dal mazzo).
            const custom = startState ? startDuelConfig(startState, { decks: decksByTurn, me, hand: options.hand }) : null;
            // Giocatore 2 senza mazzo ma con una mano scelta: pesca solo quella, mai nei turni.
            const noTurnDraw = [false, false];
            if (custom && noDeck && custom.top[1 - me]?.length) {
              noDraw[1 - me] = false;
              noTurnDraw[1 - me] = true;
              custom.handSize[1 - me] = custom.top[1 - me].length;
            }
            startSession(app, {
              onExit: () => app.home("training"),
              // Tra i duelli della partita si apre il Side Deck (se c'è almeno un mazzo con carte nel Side).
              sideDeck: series.bestOf > 1,
              controllers, me, names, reveal: !vsCpu, timer: options.timer, sleeves, pendulums, moais, rarities, challenge,
              match: series,
              // Duello successivo della partita: si fa il side deck, poi inizia chi ha perso (pareggio: stesso ordine).
              onNextGame: async (old) => {
                const p1 = old.cfg.me;
                const next = old.winner === p1 ? false : old.winner === 1 - p1 ? true : meFirst;
                const side = { banlist: options.banlist, allowUnofficial: options.allowUnofficial, pointCap: options.pointCap, noLimits: options.noLimits, game: series.game };
                // Formato con side deck: la schermata si apre sempre, anche con il Side Deck vuoto.
                // Dal side deck ci si può arrendere: la partita finisce (nel Test Duel perde chi si arrende).
                const sa = await openSideEditor(a, { ...side, who: vsCpu ? "" : "Player 1" });
                if (sa.surrendered) return old.concludeMatch({ won: false, why: vsCpu ? "You surrendered the match" : "Player 1 surrendered the match" });
                a = sa;
                if (!vsCpu && !noDeck) {
                  const sb = await openSideEditor(b, { ...side, who: "Player 2" });
                  if (sb.surrendered) return old.concludeMatch({ won: true, why: "Player 2 surrendered the match" });
                  b = sb;
                }
                old.destroy();
                launch(next);
              },
              // Test Duel: "Rematch" a fine duello (o a fine partita), chiedendo di nuovo chi inizia.
              onLocalRematch: vsCpu ? null : async (old) => {
                const again = await askFirst(a, b);
                if (again == null) return;
                series = newSeries(options.bestOf);
                // Partita nuova: si torna ai mazzi salvati (senza i cambi del side deck).
                a = savedA;
                b = savedB;
                old.destroy();
                launch(again);
              },
              duel: {
                flags: options.flags, seed: randSeed(), lp: options.lp, hand: options.hand, draw: options.draw,
                decks: decksByTurn.map((d) => ({ main: d.main, extra: d.extra })), shuffle, noDraw,
                ...(custom ? { decks: custom.decks, top: custom.top, handSize: custom.handSize, place: custom.place, noTurnDraw } : {}),
              },
            });
          };
          close();
          launch(meFirst);
        },
      },
    ],
  });
}

// ---------------------------------------------------------------- partita del draft contro un bot

/**
 * Partita al meglio di N contro la CPU con mazzi già pronti (draft): niente banlist né controlli sul mazzo, regole
 * MR5. sideEditor(deck, game) apre il side tra i duelli e risolve con il mazzo nuovo o { surrendered: true }.
 * onDone(result) all'uscita: { wins: [mie, sue], won } a partita finita, null se lasciata a metà.
 */
export function playDraftMatch(app, { mine, theirs, theirName, bestOf = 3, sideEditor, onDone }) {
  let a = mine;
  const series = newSeries(bestOf);
  let result = null;
  let first = Math.random() < 0.5;
  const finish = () => onDone?.(result);
  const launch = (meFirst) => {
    const me = meFirst ? 0 : 1;
    const decksByTurn = meFirst ? [a, theirs] : [theirs, a];
    const names = [];
    names[me] = settings.name;
    names[1 - me] = theirName;
    const controllers = [];
    controllers[me] = "local";
    controllers[1 - me] = "ai";
    const sleeves = [null, null];
    sleeves[me] = validSleeve(settings.sleeve);
    const pendulums = [null, null];
    pendulums[me] = pendulumIcons();
    const moais = [null, null];
    moais[me] = moaiConfig();
    moais[1 - me] = MOAI_CPU;
    toast(meFirst ? "You go first!" : `${theirName} goes first`);
    startSession(app, {
      onExit: () => {
        // Duello singolo: il risultato è quello del duello; al meglio di N quello della partita.
        const s = app.current;
        if (!result && series.bestOf === 1 && s?.over && (s.winner === 0 || s.winner === 1)) {
          const won = s.winner === s.cfg.me;
          result = { wins: won ? [1, 0] : [0, 1], won };
        } else if (!result && series.over) result = { wins: [...series.wins], won: series.wins[0] > series.wins[1] };
        finish();
      },
      sideDeck: series.bestOf > 1,
      controllers, me, names, reveal: false, timer: "off", sleeves, pendulums, moais,
      match: series,
      onNextGame: async (old) => {
        const p1 = old.cfg.me;
        const next = old.winner === p1 ? false : old.winner === 1 - p1 ? true : first;
        const sa = await sideEditor(a, series.game);
        if (sa.surrendered) {
          series.wins[1] = Math.floor(series.bestOf / 2) + 1;
          result = { wins: [...series.wins], won: false };
          return old.concludeMatch({ won: false, why: "You surrendered the match" });
        }
        a = sa;
        first = next;
        old.destroy();
        launch(next);
      },
      duel: {
        flags: String(DUEL_MODES.MR5.flags), seed: randSeed(), lp: 8000, hand: 5, draw: 1,
        decks: decksByTurn.map((d) => ({ main: d.main, extra: d.extra })), shuffle: [true, true], noDraw: [false, false],
      },
    });
  };
  launch(first);
}

// ---------------------------------------------------------------- online

/** Vinto il lancio della moneta: si sceglie se iniziare. Perso: una finestra spiega che sceglie l'avversario. */
function coinToss(state) {
  return (won) => {
    if (!won) {
      state.lost = openModal({
        title: "You lost the coin flip",
        className: "coin-lost",
        dismissable: false,
        body: [h("p", "Your opponent won the coin toss and is choosing whether to go first or second..."), h("div.coin-wait", h("span.spinner"))],
      });
      return Promise.resolve(null);
    }
    return openModal({
      title: "You won the coin toss!",
      dismissable: false,
      body: [h("p", "Do you want to go first or second?")],
      actions: [{ label: "Go second", value: false }, { label: "Go first", value: true, primary: true }],
    }).result;
  };
}

// Differenza ammessa tra gli orologi dei due giocatori per la fine del tempo del turno (torneo TCG/OCG).
const CLOCK_SKEW_MS = 2 * 60 * 1000;
// Attesa massima della conferma di una resa dal side deck (poi vale comunque).
const CONCEDE_ACK_MS = 15000;

/**
 * Mazzo di cui la partita fa avanzare le sfide (data/challenges.js), null = nessuno (o rarità spente nelle impostazioni). Il mazzo di un draft non conta;
 * in un torneo TCG/OCG la decklist registrata non ha l'id del mazzo salvato, che si ritrova dal nome.
 */
function challengeDeckOf(match) {
  const deck = match.savedDeck;
  if (!settings.rarities) return null;
  if (!match.limited) return deck;
  if (!match.checkHello) return null;
  return loadDecks().find((d) => d.name === deck.name) ?? null;
}

/**
 * Accordo sul duello (seed commit-reveal, lancio della moneta) e avvio della sessione sul collegamento già aperto.
 * Usata sia per il primo duello sia per le rivincite (stesso mux, partita successiva).
 */
async function playMatch(app, match, old = null) {
  const toss = {};
  // Rivincita: chi ha perso inizia per primo, senza lancio della moneta (pareggio: si lancia la moneta).
  const prev = old && (old.winner === 0 || old.winner === 1) ? old.winner : null;
  const iFirst = prev == null ? null : prev !== old.cfg.me;
  // Duello successivo di una partita al meglio di N: prima il side deck (l'avversario aspetta il nostro "hello").
  const nextGame = !!(old && match.series && match.series.bestOf > 1 && !match.series.over);
  // Resa dell'avversario dal suo side deck: la partita finisce, chiudendo il nostro side deck o l'attesa.
  let side = null;
  let conceded = null;
  let conceding = false; // mi sono arreso io, si aspetta la conferma
  const opponentConceded = new Promise((resolve) => match.mux.on("concede", () => {
    // Le due rese si sono incrociate: tutti e due i client lo vedono (nessuno dei due manda la conferma).
    if (!conceding) match.mux.send({ t: "concede-ok" });
    resolve((conceded = true));
  }));
  // Torneo TCG/OCG: tempo del turno finito (qui o dall'avversario), nessun duello in più.
  let timeIsUp = false;
  const opponentTimeUp = new Promise((resolve) => match.mux.on("timeup", () => {
    // Solo se il tempo è finito anche qui: altrimenti chi è in vantaggio chiuderebbe la partita quando vuole.
    if (match.timeUp?.(CLOCK_SKEW_MS)) resolve((timeIsUp = true));
    else console.warn("Ignored a timeup message: the round time is not over");
  }));
  const endByTime = () => {
    side?.close({ surrendered: false, opponent: true });
    match.series.over = true;
    const [a, b] = match.series.wins;
    old?.concludeMatch({ won: a === b ? null : a > b, why: a === b ? "Time: the Match is a draw" : "Time: the Match ends with the Game score" });
    return null;
  };
  // Si sono arresi tutti e due dal side deck: vale il punteggio in game, uguale per entrambi.
  const endByBoth = () => {
    match.series.over = match.bothConceded = true;
    const [a, b] = match.series.wins;
    old.concludeMatch({ won: a === b ? null : a > b, why: a === b ? "Both players surrendered: the Match is a draw" : "Both players surrendered: the Match ends with the Game score" });
    return null;
  };
  // Torneo Limited: chi si arrende perde la partita anche nel punteggio (il risultato va in classifica).
  const forfeit = (iWin) => {
    if (!match.limited) return;
    const need = Math.floor(match.series.bestOf / 2) + 1;
    match.series.wins[iWin ? 0 : 1] = need;
  };
  const endByConcede = () => {
    side?.close({ surrendered: false, opponent: true });
    forfeit(true);
    old?.concludeMatch({ won: true, why: "Your opponent surrendered the match" });
    return null;
  };
  if (nextGame && match.timeUp?.()) {
    match.mux.send({ t: "timeup" });
    return endByTime();
  }
  // L'avversario può uscire mentre si fa il side deck: non si aspetta il suo "hello".
  if (match.mux.closed && !conceded) throw new Error("Your opponent left");
  const opponentGone = new Promise((resolve) => match.mux.onClose(() => resolve({ gone: true })));
  if (nextGame) {
    const opts = match.host ? match.options : match.lastOptions;
    // Torneo Limited: side nel deck builder del pool, con Main ed Extra Deck della stessa dimensione.
    side = match.sideEditor
      ? match.sideEditor(match.deck, match.series.game)
      : openSideEditor(match.deck, { banlist: opts?.banlist, allowUnofficial: opts?.allowUnofficial, pointCap: opts?.pointCap, noLimits: opts?.noLimits, game: match.series.game, check: match.checkSide });
    const d = await Promise.race([side, opponentConceded.then(() => ({ opponent: true })), opponentTimeUp.then(() => ({ time: true })), opponentGone]);
    if (d?.time || timeIsUp) return endByTime();
    if (d?.opponent || conceded) return endByConcede();
    if (d?.gone) {
      side.close({ surrendered: false, opponent: true });
      throw new Error("Your opponent left");
    }
    if (d?.surrendered) {
      conceding = true;
      match.mux.send({ t: "concede" });
      // I client di prima non confermano: non si aspetta.
      if (match.lastAck) {
        const confirmed = new Promise((resolve) => match.mux.on("concede-ok", resolve));
        await Promise.race([confirmed, opponentConceded, opponentGone, new Promise((r) => setTimeout(r, CONCEDE_ACK_MS))]);
        if (conceded) return endByBoth();
      }
      forfeit(false);
      old.concludeMatch({ won: false, why: "You surrendered the match" });
      return null;
    }
    // Il tempo del turno può finire durante il side: nessun altro duello.
    if (match.timeUp?.()) {
      match.mux.send({ t: "timeup" });
      return endByTime();
    }
    match.deck = d ?? match.deck;
  } else if (old) match.deck = match.savedDeck ?? match.deck;
  match.savedDeck ??= match.deck;
  const challengeDeck = challengeDeckOf(match);
  let result;
  try {
    const talk = negotiate(match.mux, {
      host: match.host,
      name: settings.name,
      deck: match.deck,
      sleeve: validSleeve(settings.sleeve),
      pendulum: pendulumIcons(),
      moai: moaiConfig(),
      rarity: challengeDeck ? deckRarities(challengeDeck) : null,
      avatar: settings.avatar || null,
      options: match.options,
      ranked: !!settings.ranked,
      chooseFirst: coinToss(toss),
      iFirst,
      // Mentre l'avversario fa il side deck il suo "hello" può tardare.
      helloTimeout: nextGame || old ? 15 * 60 * 1000 : undefined,
      extraHello: match.extraHello,
      checkHello: match.checkHello,
    });
    result = await Promise.race([talk, opponentConceded.then(() => null), opponentTimeUp.then(() => null)]);
    if (!result && timeIsUp && match.series) return endByTime();
    if (!result) return endByConcede();
    // Collegamento chiuso durante l'accordo (l'avversario, o io tornando indietro): il duello non si apre.
    if (match.mux.closed) throw new Error("Your opponent left");
  } catch (err) {
    toss.lost?.close();
    throw err;
  }
  if (toss.lost) {
    // Arrivata la scelta dell'avversario: la si mostra un attimo, poi la finestra si chiude da sola.
    const m = toss.lost;
    m.body.replaceChildren(h("p.coin-result", result.me === 0 ? "Your opponent chose to go second: you go first!" : "Your opponent chose to go first: you go second."));
    setTimeout(() => m.close(), 1800);
  } else if (iFirst != null) toast(iFirst ? "Rematch: you lost the last Duel, so you go first" : "Rematch: your opponent lost the last Duel, so they go first");
  else toast(result.me === 0 ? "You go first!" : "Your opponent goes first");
  if (result.opponent) rememberOpponent(result.opponent.pk, result.opponent.name);
  // il mazzo va nella scheda del giocatore (una volta per partita, non nei tornei Limited)
  if (!old && !match.limited) recordPlayedDeck(match.savedDeck).catch(() => {});
  if (settings.ranked) toast(result.ranked ? "Ranked Duel: the result counts for the ELO ranking" : "This Duel is not ranked (your opponent did not enable Ranked)", { kind: result.ranked ? "ok" : "info", ms: 4000 });
  if (!result.sameData) {
    toast("Warning: you and your opponent have different database/script versions. Desyncs may occur.", { kind: "error", ms: 9000 });
  }
  // Partita al meglio di N (opzione dell'host): punteggio condiviso dalle rivincite, nuova a partita finita.
  match.lastOptions = result.options;
  match.lastAck = result.surrenderAck;
  if (!match.series || match.series.over) match.series = newSeries(result.options.bestOf);
  const controllers = result.me === 0 ? ["local", "remote"] : ["remote", "local"];
  // Rivincita: la sessione precedente si chiude solo ora (senza chiudere il collegamento).
  if (old) {
    old.destroy({ keepLink: true });
    if (app.current === old) app.current = null;
  }
  startSession(app, {
    controllers, me: result.me, names: result.names, reveal: false, duel: result.duel, timer: result.options.timer, sleeves: result.sleeves, pendulums: result.pendulums, moais: result.moais, rarities: result.rarities, mux: match.mux,
    // result.opponent manca se dall'altra parte c'è lo stesso profilo: contro sé stessi non conta.
    challenge: challengeDeck && result.opponent ? { deck: challengeDeck, points: WIN_POINTS.online } : null,
    surrenderAck: result.surrenderAck,
    ...(match.onExit ? { onExit: () => match.onExit(app.current) } : {}),
    ranked: result.ranked,
    sideDeck: match.series.bestOf > 1,
    match: match.series,
    // Torneo: a partita finita il risultato è quello, una rivincita lo sostituirebbe (un duello singolo in pareggio che
    // non vale come risultato si rigioca).
    finalMatch: match.limited ? (s) => (match.series.bestOf > 1 ? match.series.over : !s.drawn || match.draws) : null,
    onRematch: (old) => {
      // Sincrono rispetto al messaggio "rematch": da qui in poi i messaggi appartengono alla partita nuova.
      match.mux.newGame();
      playMatch(app, match, old).catch((err) => {
          console.error(err);
          old.rematchFailed(err.message);
          match.mux.close();
        });
    },
  });
  showPlayerInfo(app.current, result.opponent?.pk, result.opponentAvatar);
}

/**
 * Titolo, ELO e immagine dei due giocatori accanto ai nomi in partita (come su chess.com): arrivano dopo, dalla
 * classifica e dalle schede sui relay. Chi non ha Duel classificati mostra il rating di partenza.
 */
function showPlayerInfo(session, opponentPk, opponentAvatar = "") {
  const pks = [identity().pk, opponentPk];
  if (!session?.view) return;
  // Foto subito: la mia da qui, quella dell'avversario dal suo "hello" (net/match.js); le schede sui relay arrivano dopo.
  const avatars = [settings.avatar || "", opponentAvatar || ""];
  avatars.forEach((a, side) => a && session.view.setAvatar(side, a));
  if (!opponentPk) return;
  Promise.all([cachedLeaderboard().catch(() => null), fetchProfiles(pks).catch(() => new Map()), resolveNames(pks).catch(() => {})]).then(([board, profiles]) => {
    pks.forEach((pk, side) => {
      const p = board?.players.find((x) => x.pk === pk);
      const t = board ? titleOf(p?.rating ?? START_RATING, p?.games ?? 0, p?.peak) : null;
      session.view.setPlayerInfo(side, {
        title: t ? { ...t, master: MASTER_TITLES.has(t.abbr) } : null,
        rating: board ? p?.rating ?? START_RATING : null,
        avatar: avatars[side] || profiles.get(pk)?.avatar || "",
        // username on-chain verificato (o Duelist-xxxxxx): con il registro attivo nessuno ha il nome di un altro
        name: namesActive() ? displayName(pk) : null,
      });
    });
  });
}

/**
 * Partita di un torneo Limited su un collegamento già aperto (link, host = chi ha sfidato): regole fisse (MR5, 8000 LP,
 * best of del torneo), mazzi dal pool, side nel deck builder del pool. onDone({ wins: [mie, sue], won }) a partita
 * finita; null se è stata interrotta senza un vincitore. Chi esce a metà perde, chi resta vince.
 */
export async function playTournamentMatch(app, { link, host, deck, bestOf, sideEditor, onDone, options = null, timeUp = null, extraHello = null, checkHello = null, checkSide = null, draws = false }) {
  const mux = new LinkMux(link);
  let reported = false;
  const report = (session) => {
    if (reported) return;
    reported = true;
    // Duello interrotto da un errore di questo client: nessun risultato da pubblicare.
    if (session?.voided && !match.series?.over) return onDone?.(null);
    const s = match.series;
    const need = Math.floor((s?.bestOf ?? bestOf) / 2) + 1;
    let result = null;
    // Best of 1: il punteggio della partita non si aggiorna, vale il vincitore del duello.
    const single = s && s.bestOf === 1 && !s.over && session?.over && (session.winner === 0 || session.winner === 1);
    // Duello singolo in pareggio: 0-0 se il torneo accetta i pareggi, altrimenti nessun risultato (si rigioca).
    if (s && s.bestOf === 1 && !s.over && session?.over && session.drawn) {
      if (draws) result = { wins: [0, 0], won: false };
      else return onDone?.(null, { drawn: true });
    } else if (single) result = session.winner === session.cfg.me ? { wins: [1, 0], won: true } : { wins: [0, 1], won: false };
    // Resa di entrambi in parità dove serve un vincitore: si rigioca.
    else if (match.bothConceded && s.wins[0] === s.wins[1] && !draws) return onDone?.(null, { drawn: true });
    else if (s?.over) result = { wins: [...s.wins], won: s.wins[0] > s.wins[1] };
    else if (session?.rematch?.oppLeft) result = { wins: [need, s?.wins?.[1] ?? 0], won: true };
    else if (s) result = { wins: [s.wins[0], need], won: false };
    onDone?.(result);
  };
  const match = {
    mux,
    host,
    deck,
    limited: true,
    sideEditor,
    onExit: (session) => report(session),
    // Torneo TCG/OCG: le regole del torneo (options), il limite di tempo del turno e la decklist registrata.
    options: host ? options ?? { mode: "MR5", flags: String(DUEL_MODES.MR5.flags), lp: 8000, hand: 5, draw: 1, banlist: null, timer: "omega", bestOf, allowUnofficial: true, limited: true } : undefined,
    timeUp,
    extraHello,
    checkHello,
    checkSide,
    draws,
  };
  try {
    await playMatch(app, match);
  } catch (err) {
    console.error(err);
    mux.close();
    if (!reported) {
      reported = true;
      alertModal("Match not started", err.message).then(() => onDone?.(null));
    }
  }
}

/** Stato di un amico da mostrare: testo e classe del pallino. */
function presenceLabel(f) {
  const p = presenceOf(f);
  if (p.status === "pending") return ["Request sent", "pending"];
  if (p.status === "online") return ["Online", "online"];
  if (p.status === "duel") return ["In a Duel", "duel"];
  if (!p.lastSeen) return ["Offline", "offline"];
  const m = Math.round((Date.now() / 1000 - p.lastSeen) / 60);
  return [m < 60 ? `Last seen ${m} min ago` : m < 48 * 60 ? `Last seen ${Math.round(m / 60)} h ago` : `Last seen ${Math.round(m / 1440)} days ago`, "offline"];
}

/**
 * Pagina dei duelli online. join: codice di una stanza in cui entrare subito (invito di un amico accettato);
 * tab: scheda da aprire ("match", "manual", "social"; valgono anche i nomi vecchi).
 */
export function showOnline(app, { join = null, tab = null } = {}) {
  const decks = loadDecks();
  if (!decks.length) return alertModal("No Decks", "Create a Deck in the Deck Editor.");
  const root = clear(app.root);
  // con gli username on-chain il nome è lo username (si cambia in Settings → Profile → Username)
  const name = h("input.input", { value: settings.name, maxLength: 24, readOnly: namesActive(), title: namesActive() ? "Your name is your username: change it in Settings → Profile" : "", oninput: (e) => (settings.name = e.target.value.trim() || "Duelist"), onchange: () => schedulePublish() });
  const deck = deckSelect(decks, settings.lastDeck);
  deck.addEventListener("change", () => (settings.lastDeck = deck.value));
  const opts = optionsForm();
  const rankedBox = h("input", { type: "checkbox", checked: !!settings.ranked, onchange: (e) => (settings.ranked = e.target.checked) });
  const status = h("div.status-box", "Choose how to connect to the other player.");
  // Schermata a tutto schermo del matchmaking (mm-scene.js), aperta da Find a Duel fino all'inizio del duello.
  let mmScene = null;
  const setStatus = (t, kind = "") => {
    status.textContent = t;
    status.className = `status-box ${kind}`;
    if (mmScene) kind === "error" ? mmScene.failed(t) : mmScene.status(t, kind);
  };
  let cancel = () => {};
  let gone = false; // pagina lasciata: i collegamenti che arrivano dopo si chiudono
  let active = null; // collegamento su cui si sta accordando o giocando la partita
  let guestLink = null;

  const getDeck = () => decks.find((d) => d.id === deck.value);

  // Dopo il collegamento WebRTC: accordo sul duello e avvio.
  // Un solo collegamento alla volta: quelli che arrivano mentre ce n'è già uno (o a pagina lasciata) si chiudono.
  const onConnected = async (link, host, room = false) => {
    if (gone || active) return link.close();
    active = link;
    const others = [hostLink, guestLink].filter((l) => l && l !== link);
    hostLink = guestLink = null;
    others.forEach((l) => l.close());
    if (!room) cancel();
    if (search) stopSearch("Search stopped.");
    if (!(await startOnline(link, host))) active = null;
  };
  /** true se la partita è cominciata. */
  const startOnline = async (link, host) => {
    stopWatch();
    invited = null;
    clearTimeout(inviteTimer);
    const mux = new LinkMux(link);
    const route = await link.routeInfo().catch(() => null);
    if (gone) return void link.close();
    const via = route?.local === "nostr" ? "through the Nostr relays (slower than P2P)" : route ? (route.local === "relay" || route.remote === "relay" ? "via TURN (relay)" : route.local === "host" && route.remote === "host" ? "over local network" : "direct P2P (STUN)") : "";
    setStatus(`Connected ${via}${route?.rtt != null ? `, ping ${route.rtt} ms` : ""}. Agreeing on rules...`, "ok");
    // Matchmaking: il collegamento P2P si vede formarsi, poi la schermata lascia il posto al duello.
    if (mmScene) {
      const sc = mmScene;
      sc.connected(route);
      await new Promise((r) => setTimeout(r, 1600));
      if (mmScene !== sc) return void link.close(); // annullato nel frattempo
      closeMmScene();
    }
    // Mazzo e regole restano quelli del primo accordo anche per le rivincite.
    const match = { mux, host, deck: getDeck(), options: host ? opts.read() : undefined };
    // Mazzo non valido (es. oltre il massimo di carte): non si gioca. L'host lo controlla con le sue regole,
    // l'ospite senza limiti (non conosce ancora le regole: il suo mazzo lo controlla l'host).
    const errors = validateDeck(match.deck, host && match.options.banlist ? banlistByName(match.options.banlist) : null, { allowUnofficial: host ? match.options.allowUnofficial : true, pointCap: host ? match.options.pointCap : undefined, noLimits: host ? match.options.noLimits : true });
    if (errors.length) {
      setStatus(`Your Deck cannot be used: ${errors.slice(0, 3).join(" · ")}`, "error");
      link.close();
      return;
    }
    try {
      await playMatch(app, match);
      return true;
    } catch (err) {
      console.error(err);
      setStatus(err.message, "error");
      mux.close();
    }
  };

  // --- Stanza online: sul server di segnalazione (codice di 6 caratteri) oppure decentralizzata sui relay Nostr
  // (8 caratteri), come scelto in Settings. Per entrare conta il codice: uno di 8 caratteri è sempre una stanza Nostr.
  const useNostr = settings.roomMode === "nostr";
  const roomInput = h("input.input.code", { placeholder: "CODE", maxLength: 12, oninput: (e) => (e.target.value = e.target.value.toUpperCase()) });
  const roomCode = h("div.room-code");
  const roomHint = h("p.muted.small.clip-hint");
  let usedRoom = null;
  // forceNostr: stanza decentralizzata anche se in Settings è scelto il server (inviti agli amici).
  // quiet: il codice non va negli appunti (lo riceve l'amico invitato). Restituisce il codice della stanza.
  const viaServer = async (room, { forceNostr = false, quiet = false } = {}) => {
    cancel();
    let current = true;
    cancel = () => (current = false);
    if (room === null && !checkDeck(getDeck(), opts.read())) return null;
    const nostr = room ? isNostrCode(room) : useNostr || forceNostr;
    let c;
    if (nostr) {
      setStatus("Preparing STUN/TURN...");
      const iceServers = await resolveIceServers();
      if (gone || !current) return null; // annullato nel frattempo
      c = connectViaNostr({ room, iceServers, forceRelay: settings.forceRelay, onStatus: (t) => setStatus(t) });
    } else c = connectViaServer({ room, onStatus: (t) => setStatus(t) });
    cancel = () => {
      current = false;
      c.cancel();
    };
    c.room.then(async (code) => {
      if (room || quiet || !current) return;
      roomCode.textContent = code;
      // Come per i codici invito: il codice della stanza va subito negli appunti, pronto da mandare.
      ownCodes.add(code);
      if (await copyText(code)) {
        watcher?.seen(code);
        setStatus(`Room ${code} created and copied to the clipboard: send it to your opponent and wait here.`, "ok");
      }
    });
    c.ready.then(({ link, host }) => (current ? onConnected(link, host, true) : link.close())).catch((e) => current && setStatus(e.message, "error"));
    return c.room;
  };

  // --- Codice invito (nessun server)
  const inviteOut = h("textarea.code-area", { readOnly: true, placeholder: "Your invite code will appear here" });
  const answerIn = h("textarea.code-area", { placeholder: "Paste the other player's response code here" });
  const inviteIn = h("textarea.code-area", { placeholder: "Paste the invite code you received here" });
  const answerOut = h("textarea.code-area", { readOnly: true, placeholder: "Your response code will appear here" });
  const clipHint = h("p.muted.small.clip-hint");
  let hostLink = null;
  const FAILED_HINT = "If it keeps failing, make sure both players use the published site (it has the Cloudflare TURN relay) and that TURN is set to \"Cloudflare\" in Settings.";
  // La connessione dell'host è fallita o è stata chiusa: si riparte da un invito nuovo.
  const resetHost = (why) => {
    hostLink?.close();
    hostLink = null;
    inviteOut.value = "";
    answerIn.value = "";
    setStatus(`${why}\nGenerate a new invite code and send it to the other player again.\n${FAILED_HINT}`, "error");
  };
  const copy = (ta) => {
    navigator.clipboard?.writeText(ta.value).then(() => {
      watcher?.seen(ta.value);
      toast("Copied to clipboard");
    }, () => ta.select());
  };

  // Codici generati da noi: negli appunti non vanno scambiati per quelli dell'altro giocatore.
  const ownCodes = new Set();
  let usedInvite = null;
  /** Copia subito il nostro codice e lo ricorda; restituisce il messaggio da mostrare. */
  const autoCopy = async (code, what) => {
    ownCodes.add(code);
    const ok = await copyText(code);
    if (ok) watcher?.seen(code);
    return ok ? `Your ${what} code was copied to the clipboard: send it to the other player.` : `Copy your ${what} code with the button below and send it to the other player.`;
  };

  // Contano solo l'ultimo invito e l'ultima risposta generati: gli altri si chiudono.
  let hostTry = 0;
  let guestTry = 0;
  const hostGenerate = async () => {
    if (!checkDeck(getDeck(), opts.read())) return;
    hostLink?.close();
    hostLink = null;
    const mine = ++hostTry;
    setStatus("Gathering ICE candidates (STUN/TURN)...");
    try {
      const { link, code } = await createInvite();
      if (gone || active || mine !== hostTry) return link.close();
      hostLink = link;
      inviteOut.value = code;
      answerIn.value = "";
      const msg = await autoCopy(code, "invite");
      setStatus(`${msg}\n${watcher ? "When you copy their response code, it will be pasted here automatically." : "Then paste their response below and press Connect."}`, "ok");
      waitOpen(link, 10 * 60 * 1000).then(() => onConnected(link, true)).catch((e) => hostLink === link && resetHost(e.message));
    } catch (e) {
      setStatus(e.message, "error");
    }
  };

  const hostConnect = async () => {
    if (!hostLink) return setStatus("Generate the invite code first", "error");
    if (hostLink.closed) return resetHost("This invite is no longer valid (the previous connection attempt failed).");
    if (hostLink.pc.signalingState === "stable") return setStatus("Already connecting with this invite: wait a few seconds.");
    try {
      await completeInvite(hostLink, answerIn.value);
      setStatus("Connecting...");
    } catch (e) {
      setStatus("Invalid response code: " + e.message, "error");
    }
  };

  const guestRespond = async () => {
    guestLink?.close();
    guestLink = null;
    const mine = ++guestTry;
    setStatus("Preparing response...");
    try {
      const invite = inviteIn.value.trim();
      const { link, code } = await acceptInvite(invite);
      if (gone || active || mine !== guestTry) return link.close();
      guestLink = link;
      usedInvite = invite;
      answerOut.value = code;
      const msg = await autoCopy(code, "response");
      setStatus(`${msg}\nThen wait for the host to connect.`, "ok");
      waitOpen(link, 10 * 60 * 1000).then(() => onConnected(link, false)).catch((e) => {
        link.close();
        if (guestLink === link && !active) setStatus(`${e.message}\nAsk the host for a new invite code and generate a new response.\n${FAILED_HINT}`, "error");
      });
    } catch (e) {
      setStatus("Invalid invite code: " + e.message, "error");
    }
  };

  /** Tipo di un codice negli appunti: "offer" (invito), "answer" (risposta) o null se non è un codice. */
  const codeKind = async (text) => {
    if (text.length < 80 || !/^[A-Za-z0-9_\-\s]+$/.test(text)) return null;
    try {
      return (await unpackSignal(text))?.sdp?.type ?? null;
    } catch {
      return null;
    }
  };

  // Lettura automatica degli appunti mentre la scheda del codice invito è aperta.
  let watcher = null;
  const stopWatch = () => {
    watcher?.stop();
    watcher = null;
  };
  const onClipboard = async (text, initial) => {
    if (ownCodes.has(text)) return;
    // Codice di una stanza (6 caratteri: server di segnalazione, 8: Nostr) copiato dall'avversario.
    if (ROOM_CODE.test(text) && paneHost.firstChild === manualBody) {
      if (text === usedRoom) return;
      roomInput.value = text;
      if (initial) {
        setStatus(`A Room code (${text}) was found in the clipboard and pasted: press "Join" to enter.`, "ok");
      } else {
        usedRoom = text;
        setStatus(`Room code ${text} found in the clipboard: joining...`, "ok");
        viaServer(text);
      }
      return;
    }
    const kind = await codeKind(text);
    if (kind === "answer" && hostLink && !hostLink.closed && hostLink.pc.signalingState !== "stable") {
      answerIn.value = text;
      setStatus("Response code found in the clipboard: connecting...", "ok");
      await hostConnect();
    } else if (kind === "offer" && !hostLink && text !== usedInvite) {
      inviteIn.value = text;
      if (initial) {
        // Era già negli appunti prima di aprire la scheda: potrebbe essere vecchio, si chiede conferma.
        setStatus("An invite code was found in the clipboard and pasted below: press \"Generate response\" to use it.", "ok");
      } else {
        setStatus("Invite code found in the clipboard: generating your response...", "ok");
        await guestRespond();
      }
    }
  };
  const startWatch = async () => {
    if (watcher) return;
    clipHint.textContent = "";
    if (!(await clipboardWatchable())) {
      clipHint.textContent = "Paste the codes manually (this browser does not allow reading the clipboard automatically).";
      return;
    }
    if (watcher) return;
    watcher = watchClipboard({
      onText: onClipboard,
      onDenied: () => {
        watcher = null;
        clipHint.textContent = "Clipboard access denied: paste the codes manually.";
      },
    });
    clipHint.textContent = "Codes are copied automatically, and the other player's code is pasted as soon as you copy it.";
    roomHint.textContent = "Your Room code is copied automatically; when you copy your opponent's code it is pasted here and you join by yourself.";
  };

  // Classifica ELO (dai relay Nostr): si carica aprendo la scheda.
  const rankBody = h("div.online-pane.ranking");
  const loadRanking = async () => {
    clear(rankBody).append(h("p.muted", "Loading the ranking from the Nostr relays…"));
    republishOutbox().catch(() => {});
    try {
      const { players, games } = await leaderboard();
      const me = identity().pk;
      const mine = players.find((p) => p.pk === me);
      // immagini dei primi 100: arrivano dopo e vanno al loro posto
      fetchProfiles(players.slice(0, 100).map((p) => p.pk)).then(async () => {
        await resolveNames(players.slice(0, 100).map((p) => p.pk)); // username verificati (registro on-chain)
        for (const b of rankBody.querySelectorAll("button.player-link")) {
          const pr = cachedProfile(b.dataset.pk);
          if (pr?.avatar) b.firstChild.replaceWith(avatarEl(b.dataset.pk, pr, pr.name, 22));
          const nm = b.querySelector(".pl-name");
          if (nm) nm.textContent = displayName(b.dataset.pk, nm.textContent);
        }
      }).catch(() => {});
      clear(rankBody).append(
        h("p.muted.small", "Ranked Duels are signed by both players and published on public Nostr relays; every client checks the signatures and computes the same ranking. Start: 1500, K = 32; the first 5 Duels against the same opponent count in full, then each one counts half of the one before (it goes back up as you both play other opponents). Leaving a ranked Duel (Leave, Surrender, closing the tab or the connection) counts as a loss. If the connection drops, the Duel goes on as soon as both are back: whoever does not come back within 10 minutes loses. The other gets full points if it was the missing player's turn, none otherwise; if both report the other and the signatures do not settle it, both lose."),
        h("div.rank-me", h("b", mine ? `Your rating: ${mine.rating}` : `Your rating: ${START_RATING} (no ranked Duels yet)`), mine ? h("span.muted", ` · ${mine.wins}W ${mine.losses}L ${mine.draws}D`) : null, h("span.muted.small", ` · key ${shortKey(me)}`)),
        players.length
          ? h("table.rank-table",
              h("tr", h("th", "#"), h("th", "Player"), h("th", "Rating"), h("th", "Duels"), h("th", "W / L / D"), h("th", { title: "Duels lost by leaving" }, "Left")),
              players.slice(0, 100).map((p, i) => h(`tr${p.pk === me ? ".me" : ""}`, h("td", i + 1), h("td", h("button.player-link", { dataset: { pk: p.pk }, title: `Open ${p.name}'s card`, onclick: () => openProfileCard(p.pk, { name: p.name }) }, avatarEl(p.pk, cachedProfile(p.pk), p.name, 22), h("span.pl-name", displayName(p.pk, p.name)), h("span.muted.small", ` ${shortKey(p.pk)}`))), h("td", h("b", p.rating)), h("td", p.games), h("td", `${p.wins} / ${p.losses} / ${p.draws}`), h("td", p.abandons))))
          : h("p.muted", "No ranked Duels yet."),
        h("p.muted.small", `${games.length} ranked Duels counted.`),
        h("button.btn", { onclick: loadRanking }, icon("refresh"), " Reload")
      );
    } catch (e) {
      clear(rankBody).append(h("p.status-box.error", `Ranking unavailable: ${e.message}`), h("button.btn", { onclick: loadRanking }, "Retry"));
    }
  };

  // --- Matchmaking con sconosciuti (src/net/matchmaking.js): coda per regole sui relay Nostr.
  const mmBody = h("div.online-pane.matchmaking");
  const mmStatus = h("p.mm-status.muted");
  const mmList = h("div.mm-queues");
  const mmBtn = h("button.btn.primary.mm-search");
  let search = null;
  let stopSeeks = null;
  const rulesNow = () => {
    const o = opts.read();
    // Banlist personalizzata: nella coda conta anche il contenuto (due liste con lo stesso nome possono differire).
    return { mode: o.mode, banlist: o.customBanlist ? `${o.banlist} #${banlistHash(o.customBanlist)}` : o.banlist || "", timer: o.timer, bestOf: o.bestOf, lp: o.lp, hand: o.hand, draw: o.draw, unofficial: o.allowUnofficial, ranked: !!settings.ranked, ...(o.noLimits ? { noLimits: true } : {}), ...(o.pointCap != null ? { pointCap: o.pointCap } : {}) };
  };
  const rulesText = (r) => [
    DUEL_MODES[r.mode]?.label ?? r.mode,
    r.banlist ? (r.pointCap != null ? `${r.banlist} (${r.pointCap} points)` : r.banlist) : "No banlist",
    TIMER_PRESETS[r.timer]?.label ?? "No timer",
    r.bestOf > 1 ? `best of ${r.bestOf}` : null,
    r.lp !== 8000 || r.hand !== 5 || r.draw !== 1 ? `${r.lp} LP, hand ${r.hand}, draw ${r.draw}` : null,
    r.unofficial ? "unofficial cards" : null,
    r.noLimits ? "no Deck building limits" : null,
    r.ranked ? "Ranked" : null,
  ].filter(Boolean).join(" · ");
  const drawMmButton = () => {
    mmBtn.replaceChildren(icon(search ? "close" : "search"), search ? " Stop searching" : " Find a Duel");
    mmBtn.className = `btn ${search ? "" : "primary "}mm-search`;
  };
  let relayTimer = 0;
  let joinTimer = 0;
  const closeMmScene = () => {
    clearInterval(relayTimer);
    clearTimeout(joinTimer);
    mmScene?.close();
    mmScene = null;
  };
  /** Annulla dalla schermata: la ricerca o, dopo l'abbinamento, la connessione in corso. */
  const cancelFromScene = () => {
    const searching = !!search;
    closeMmScene();
    if (searching) stopSearch("Search stopped.");
    else {
      cancel();
      mmStatus.textContent = "Cancelled.";
      setStatus("Choose how to connect to the other player.");
    }
  };
  const openMmScene = async (rules) => {
    const { openMatchScene } = await import("./mm-scene.js");
    if (gone || active) return; // pagina lasciata o partita già cominciata durante il caricamento
    mmScene = openMatchScene({ name: settings.name, rules: rulesText(rules), onCancel: cancelFromScene });
    const relays = () => mmScene?.relays(relayStatus());
    relays();
    relayTimer = setInterval(relays, 2000);
  };
  const stopSearch = (why) => {
    closeMmScene();
    search?.stop();
    search = null;
    drawMmButton();
    if (why) mmStatus.textContent = why;
  };
  let starting = false; // clic ripetuto mentre si entra nella coda: partirebbe una seconda ricerca
  mmBtn.addEventListener("click", async () => {
    if (search) return stopSearch("Search stopped.");
    if (starting) return;
    starting = true;
    try {
      await startSearch();
    } catch (e) {
      console.error(e);
      stopSearch(`Search not started: ${e.message}`);
    } finally {
      starting = false;
    }
  });
  const startSearch = async () => {
    const o = opts.read();
    if (!checkDeck(getDeck(), o)) return;
    withdrawInvite();
    cancel();
    const rules = rulesNow();
    mmStatus.textContent = "Joining the queue…";
    await openMmScene(rules);
    if (!mmScene) return;
    let lastRelay = null;
    const s = await findMatch({
      rules,
      data: db.manifest?.version ?? "?",
      name: settings.name,
      onStatus: (t) => {
        mmStatus.textContent = t;
        mmScene?.status(t);
      },
      onEvent: (e) => {
        if (e.t === "recv") lastRelay = e.relay;
        mmScene?.event(e);
      },
      // La stanza la crea chi propone, con le regole della coda.
      createRoom: async () => {
        opts.set(rules);
        const code = await viaServer(null, { forceNostr: true, quiet: true });
        if (!code) throw new Error("the Room was cancelled or your Deck is invalid");
        return code;
      },
      onMatch: ({ room, host, opponent }) => {
        search = null;
        drawMmButton();
        mmStatus.textContent = `Matched with ${opponent.name}!`;
        mmScene?.matched(opponent, lastRelay);
        // Se l'altro client non arriva nella stanza, non si aspetta per sempre.
        joinTimer = setTimeout(() => {
          if (!mmScene) return;
          cancel();
          setStatus(`${opponent.name} did not connect. Press Back and search again.`, "error");
        }, 45000);
        setStatus(host ? `Matched with ${opponent.name}: waiting for them in Room ${room}…` : `Matched with ${opponent.name}: joining their Room…`, "ok");
        if (!host) viaServer(room);
      },
    });
    search = s;
    drawMmButton();
    // Annullato mentre si entrava nella coda.
    if (!mmScene) stopSearch("Search stopped.");
  };
  const drawQueues = async (list) => {
    if (!mmBody.isConnected) return;
    const mine = await queueOf(rulesNow(), db.manifest?.version ?? "?");
    const me = identity().pk;
    const groups = new Map();
    for (const s of list) {
      if (s.pk === me) continue;
      if (!groups.has(s.queue)) groups.set(s.queue, { rules: s.rules, data: s.data, players: [] });
      groups.get(s.queue).players.push(s);
    }
    const sameData = (g) => g.data === (db.manifest?.version ?? "?");
    const rows = [...groups.entries()].sort((a, b) => b[1].players.length - a[1].players.length);
    clear(mmList).append(
      h("h3", "Searching now"),
      rows.length
        ? h("ul.friend-list", rows.map(([q, g]) => h("li.friend-row",
            h(`span.presence-dot.${q === mine ? "online" : "offline"}`),
            h("div.friend-info", { title: g.players.map((p) => p.name + (p.proto === MM_PROTO ? "" : p.proto < MM_PROTO ? " (older Helios: needs to reload)" : " (newer Helios: reload to play with them)")).join(", ") }, h("b", `${g.players.length} player${g.players.length === 1 ? "" : "s"}`), h("span.muted.small", ` ${rulesText(g.rules)}${sameData(g) ? "" : " · other data version"}${g.players.some((p) => p.proto !== MM_PROTO) ? " · other Helios version" : ""}`)),
            q === mine
              ? h("span.muted.small", "Your rules")
              : h("button.btn.small", { disabled: !sameData(g) || !!search, title: sameData(g) ? "Use these rules (the Ranked checkbox too)" : "They use another version of the card data", onclick: () => { opts.set(g.rules); settings.ranked = g.rules.ranked; rankedBox.checked = g.rules.ranked; toast("Rules set: press Find a Duel"); watchQueues(); } }, "Use these rules"))))
        : h("p.muted.small", "Nobody else is searching right now. Start searching: whoever opens this tab sees you here.")
    );
  };
  let lastSeeks = [];
  const watchQueues = () => {
    stopSeeks ??= watchSeeks((list) => drawQueues((lastSeeks = list)));
    drawQueues(lastSeeks);
  };
  // Regole cambiate: la coda è un'altra (si smette di cercare in quella vecchia).
  const rulesChanged = () => {
    if (search) stopSearch("Rules changed: press Find a Duel again to search with the new ones.");
    drawQueues(lastSeeks);
  };
  opts.el.addEventListener("change", rulesChanged);
  rankedBox.addEventListener("change", rulesChanged);
  drawMmButton();
  mmBody.append(
    h("p.muted", "Play against anyone looking for a Duel right now, with the same rules as you (left panel). No server: players meet on public Nostr relays, then the Duel runs peer-to-peer. Your name and player key are visible to the other players searching."),
    h("div.card-box.mm-box", mmBtn, mmStatus),
    mmList
  );

  // --- Amici (src/net/social.js): richieste, chi è online, inviti in una stanza Nostr.
  const friendsBody = h("div.online-pane.friends");
  let invited = null; // invito mandato in attesa di risposta: { pk, id, name }
  let inviteTimer = 0;
  const withdrawInvite = () => {
    if (!invited) return;
    cancelInvite(invited.pk, invited.id);
    invited = null;
    clearTimeout(inviteTimer);
  };
  const inviteFriend = async (f) => {
    const o = opts.read();
    if (!checkDeck(getDeck(), o)) return;
    withdrawInvite();
    setStatus(`Creating a Room for ${f.name}…`);
    const code = await viaServer(null, { forceNostr: true, quiet: true });
    if (!code || gone) return;
    const rules = {
      mode: DUEL_MODES[o.mode]?.label ?? o.mode,
      banlist: o.banlist ? (o.pointCap != null ? `${o.banlist} (${o.pointCap} points)` : o.banlist) : o.noLimits ? "No Deck building limits" : "No banlist",
      timer: TIMER_PRESETS[o.timer]?.label ?? "No timer",
      bestOf: o.bestOf,
      ranked: !!settings.ranked,
    };
    try {
      const id = await sendInvite(f.pk, code, rules);
      invited = { pk: f.pk, id, name: f.name };
      setStatus(`Invite sent to ${f.name}: waiting for an answer…`, "ok");
      clearTimeout(inviteTimer);
      inviteTimer = setTimeout(() => {
        if (invited?.id !== id) return;
        withdrawInvite();
        cancel();
        setStatus(`${f.name} did not answer the invite.`, "error");
      }, INVITE_SECONDS * 1000);
    } catch (e) {
      cancel();
      setStatus(e.message, "error");
    }
  };
  const offReply = onInviteReply((r) => {
    if (!invited || r.id !== invited.id || r.from !== invited.pk) return;
    if (r.accept) return setStatus(`${invited.name} accepted: connecting…`, "ok");
    const who = invited.name;
    invited = null;
    clearTimeout(inviteTimer);
    cancel();
    setStatus(`${who} declined the invite${r.reason ? ` (${r.reason})` : ""}.`, "error");
  });
  const friendCode = () => npubOf(identity().pk);
  const addInput = h("input.input.mono", { placeholder: "Friend code (npub1…)", onkeydown: (e) => e.key === "Enter" && addBtn.click() });
  const addBtn = h("button.btn.primary", {
    onclick: async () => {
      const pk = pubkeyFrom(addInput.value);
      if (!pk) return toast("Paste your friend's code: it starts with npub1", { kind: "error" });
      try {
        await addFriend(pk);
        addInput.value = "";
        toast("Friend request sent");
      } catch (e) {
        toast(e.message, { kind: "error" });
      }
    },
  }, icon("person_add"), " Add");
  const friendRow = (f) => {
    const [label, dot] = presenceLabel(f);
    const canInvite = dot === "online";
    // In duello (contro la CPU o online), se lo permette: lo si guarda e se ne segnalano gli errori.
    const watch = dot === "duel" ? presenceOf(f).watch : null;
    return h("li.friend-row",
      h(`span.presence-dot.${dot}`, { title: label }),
      cardLink(f.pk, f.name),
      h("div.friend-info.clickable", { title: `Open ${f.name}'s card`, onclick: () => openProfileCard(f.pk, { name: f.name }) }, h("b", nameOf(f)), h("span.muted.small", { title: f.pk }, ` ${shortKey(f.pk)} · ${label}`)),
      watch ? h("button.btn.small", { title: COACHING ? `Watch ${f.name}'s Duel and report their mistakes` : `Watch ${f.name}'s Duel`, onclick: () => watchFriend(app, f, watch) }, icon("visibility"), " Watch") : null,
      f.status === "friend" ? h("button.btn.small.primary", { disabled: !canInvite, title: canInvite ? "Invite to a Duel with the rules on the left" : "You can invite a friend when they are online", onclick: () => inviteFriend(f) }, icon("swords"), " Invite") : null,
      h("button.btn.small.ghost", { title: "Rename", onclick: async () => { const n = await promptModal("Rename friend", "Name", f.name); if (n?.trim()) renameFriend(f.pk, n); } }, icon("edit")),
      h("button.btn.small.ghost", { title: "Remove from friends", onclick: async () => { if (await confirmModal("Remove friend", `Remove ${f.name} from your friends? They will no longer see when you are online.`, "Remove", "Cancel", { danger: true })) removeFriend(f.pk); } }, icon("person_remove"))
    );
  };
  // immagine del giocatore che apre la sua scheda
  const cardLink = (pk, nm) => h("button.avatar-btn", { title: `Open ${nm}'s card`, onclick: () => openProfileCard(pk, { name: nm }) }, avatarEl(pk, cachedProfile(pk), nm, 32));
  let pics = false;
  // con gli username on-chain si mostra il nome verificato (o Duelist-xxxxxx), altrimenti quello salvato
  const nameOf = (x) => (namesActive() ? displayName(x.pk, x.name) : x.name);
  const drawFriends = () => {
    const { friends, requests, recent } = socialState();
    // le immagini dei profili arrivano dopo: una richiesta sola, poi la lista si ridisegna
    if (!pics) {
      pics = true;
      fetchProfiles([...friends, ...requests, ...recent].map((x) => x.pk))
        .then(() => resolveNames([...friends, ...requests, ...recent].map((x) => x.pk)))
        .then(() => friendsBody.isConnected && drawFriends())
        .catch(() => {});
    }
    const order = { online: 0, duel: 1, offline: 2, pending: 3 };
    const sorted = [...friends].sort((a, b) => order[presenceLabel(a)[1]] - order[presenceLabel(b)[1]] || a.name.localeCompare(b.name));
    clear(friendsBody).append(...[
      h("p.muted", "Add friends with their friend code, see when they are online and invite them to a Duel. No server and no account: your friends list is encrypted and saved on the Nostr relays with your player key (Settings → Profile), only friends can see when you are online."),
      h("div.card-box.friend-code",
        h("h3", "Your friend code"),
        h("div.row", h("code.mono.friend-npub", { title: friendCode() }, friendCode()), h("button.btn.small", { onclick: () => copyText(friendCode()).then((ok) => toast(ok ? "Friend code copied" : "Copy failed")) }, icon("content_copy"), " Copy")),
        h("div.row", addInput, addBtn)
      ),
      requests.length
        ? h("div.card-box", h("h3", `Friend requests (${requests.length})`),
            h("ul.friend-list", requests.map((r) => h("li.friend-row",
              h("span.presence-dot.pending"),
              cardLink(r.pk, r.name),
              h("div.friend-info.clickable", { title: `Open ${r.name}'s card`, onclick: () => openProfileCard(r.pk, { name: r.name }) }, h("b", nameOf(r)), h("span.muted.small", { title: r.pk }, ` ${shortKey(r.pk)}`)),
              h("button.btn.small.primary", { onclick: () => acceptRequest(r.pk) }, icon("check"), " Accept"),
              h("button.btn.small.ghost", { onclick: () => declineRequest(r.pk) }, icon("close"), " Decline")))))
        : null,
      h("div.card-box", h("h3", `Friends (${friends.filter((f) => f.status === "friend").length})`),
        sorted.length ? h("ul.friend-list", sorted.map(friendRow)) : h("p.muted.small", "No friends yet: send your friend code to someone, or add a recent opponent below.")),
      COACHING ? reportsBox() : null,
      nameRequests().length
        ? h("div.card-box", h("h3", `Asked to pay (${nameRequests().length})`),
            h("ul.friend-list", nameRequests().map((x) => h("li.friend-row",
              cardLink(x.from, x.name),
              h("div.friend-info", h("b", x.name), h("span.muted.small", x.req.kind === "register" ? ` · username "${x.req.name}"` : " · on-chain card")),
              h("button.btn.small.primary", { onclick: () => payRequest(x, drawFriends) }, icon("payments"), " Pay"),
              h("button.btn.small.ghost", { onclick: () => { declineNameRequest(x); drawFriends(); } }, icon("close"), " Decline")))))
        : null,
      recent.length
        ? h("div.card-box", h("h3", "Recent opponents"),
            h("ul.friend-list", recent.map((r) => h("li.friend-row",
              h("span.presence-dot.offline"),
              cardLink(r.pk, r.name),
              h("div.friend-info.clickable", { title: `Open ${r.name}'s card`, onclick: () => openProfileCard(r.pk, { name: r.name }) }, h("b", nameOf(r)), h("span.muted.small", { title: r.pk }, ` ${shortKey(r.pk)}`)),
              h("button.btn.small", { onclick: () => addFriend(r.pk, r.name).then(() => toast("Friend request sent"), (e) => toast(e.message, { kind: "error" })) }, icon("person_add"), " Add friend")))))
        : null,
    ].filter(Boolean));
  };
  // La lista si ridisegna quando cambia (richieste, presenza), ma non mentre si scrive il codice di un amico.
  const offNames = onNameRequests(() => friendsBody.isConnected && drawFriends());
  const offSocial = onSocialChange(() => {
    if (friendsBody.isConnected && document.activeElement !== addInput) drawFriends();
  });

  // Scheda "Manual matchmaking": stanza con codice e codice invito, una sotto l'altra.
  const roomPane = h(
    "section.online-pane",
    h("h3.pane-head", "Online Room (no server)"),
    h("p.muted", "Create a Room and send the code to your opponent: the connection info is exchanged automatically and the Duel runs directly between the two browsers (peer-to-peer). No game server is involved: the Room is only used to meet. 8-character codes are serverless Rooms on public Nostr relays; 6-character codes use a signaling server. Choose where new Rooms are created in Settings."),
    roomHint,
    h("div.row-group",
      h("div.card-box", h("h3", "Create a Room"), h("p.muted.small", "Get a code to give to your opponent. You set the rules."), h("button.btn.primary", { onclick: () => viaServer(null) }, "Create Room"), roomCode),
      h("div.card-box", h("h3", "Join a Room"), roomInput, h("button.btn.primary", { onclick: () => roomInput.value.trim() && viaServer(roomInput.value.trim()) }, "Join"))
    )
  );
  const manualBody = h(
    "div.online-manual",
    roomPane,
    h(
      "section.online-pane",
      h("h3.pane-head", "Invite code (no server)"),
      h("p.muted", "Also peer-to-peer and serverless: instead of a Room you exchange two long codes (e.g. via chat). Paste them quickly: the connection may fail if the exchange takes more than about a minute."),
      clipHint,
      h("div.row-group",
        h("div.card-box",
          h("h3", "1. You host"),
          h("button.btn.primary", { onclick: hostGenerate }, "Generate invite code"),
          inviteOut,
          h("button.btn", { onclick: () => copy(inviteOut) }, "Copy invite"),
          answerIn,
          h("button.btn.primary", { onclick: hostConnect }, "Connect")
        ),
        h("div.card-box",
          h("h3", "2. You're invited"),
          inviteIn,
          h("button.btn.primary", { onclick: guestRespond }, "Generate response"),
          answerOut,
          h("button.btn", { onclick: () => copy(answerOut) }, "Copy response")
        )
      )
    )
  );
  // Scheda "Friends & Ranking": amici, poi la classifica ELO.
  const socialBody = h("div.online-social", friendsBody, h("h3.pane-head", "Ranking (ELO)"), rankBody);
  const tabs = [
    { id: "match", label: "Find a Duel", body: mmBody, onShow: watchQueues },
    { id: "manual", label: "Manual matchmaking", body: manualBody },
    { id: "social", label: "Friends & Ranking", body: socialBody, onShow: () => { drawFriends(); syncProfile().catch(() => {}); loadRanking(); } },
  ];
  const tabBar = h("div.tabs.big");
  const paneHost = h("div");
  const show = (id) => {
    tabBar.querySelectorAll(".tab").forEach((t) => t.classList.toggle("on", t.dataset.tab === id));
    clear(paneHost).append(tabs.find((t) => t.id === id).body);
    tabs.find((t) => t.id === id).onShow?.();
    // Gli appunti si osservano in entrambe le schede: codici stanza e codici invito si incollano da soli.
    startWatch();
  };
  for (const t of tabs) tabBar.append(h("button.tab", { dataset: { tab: t.id }, onclick: () => show(t.id) }, t.label));
  // Nomi vecchi delle schede (link e chiamate di prima).
  const alias = { server: "manual", invite: "manual", friends: "social", ranking: "social" };
  tab = alias[tab] ?? tab;
  show(tabs.some((t) => t.id === tab) ? tab : "match");
  // Server di segnalazione scelto ma irraggiungibile (es. sito su GitHub Pages): si propongono le alternative.
  if (!useNostr) {
    signalingAvailable().then((ok) => {
      if (ok) return;
      roomPane.prepend(h("div.status-box.error", "No signaling server found, so you can only join decentralized Rooms (8-character codes). To create Rooms without a server, choose \"Nostr relays\" for Online Rooms in Settings, or use the invite code."));
    });
  }

  root.append(
    h(
      "div.page.online",
      h("div.page-head", h("button.btn.ghost.round.page-back", { title: "Menu (right-click)", onclick: () => { stopSearch(); stopSeeks?.(); withdrawInvite(); cancel(); stopWatch(); hostLink?.close(); app.home("duel"); } }, icon("chevron_left")), h("h1", "Constructed")),
      h("div.online-grid",
        h("div.card-box",
          h("h3", "Your Profile"),
          h("label.field", h("span", "Name"), name),
          h("label.field", h("span", "Deck"), deck),
          h("label.check", { title: "The Duel counts for the ELO ranking only if both players enable this" },
            rankedBox, "Ranked Duel (ELO)"),
          h("p.muted.small", "Ranked: the result, your name and your player key are published on public Nostr relays (see Settings → Profile)."),
          h("h3", "Rules (set by the host)"),
          opts.el,
          h("p.muted.small", `Data: ${db.manifest?.version ?? "?"} · Both players must have the same data version.`)
        ),
        h("div", tabBar, paneHost, status)
      )
    )
  );
  app.onLeave = () => {
    gone = true;
    for (const l of [active, hostLink, guestLink]) l?.close();
    stopSearch();
    stopSeeks?.();
    withdrawInvite();
    offReply();
    offSocial();
    offNames();
    cancel();
    stopWatch();
  };
  // Invito di un amico accettato: si entra subito nella sua stanza.
  if (join) {
    show("manual");
    roomInput.value = join;
    usedRoom = join;
    viaServer(join);
  }
}

export { confirmModal };
