// Impostazioni utente salvate in localStorage.
import "./first-run.js"; // prima di scrivere: vedi il file
import { customImages, customArts } from "./card-images.js";
import { SYNCED_SETTINGS, settingChanged } from "./sync-store.js";

const KEY = "ygoweb.settings";

export const DEFAULT_ICE = [
  { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
  { urls: "stun:stun.cloudflare.com:3478" },
];

const DEFAULTS = {
  name: "Duelist",
  // {code} viene sostituito con il codice della carta.
  imageUrl: "https://images.ygoprodeck.com/images/cards/{code}.jpg",
  artUrl: "https://images.ygoprodeck.com/images/cards_cropped/{code}.jpg",
  animSpeed: 1,
  chainMode: "auto", // auto | always | never
  autoPlace: false,
  stun: DEFAULT_ICE.flatMap((s) => [s.urls].flat()).join("\n"),
  turnUrl: "",
  // TURN da usare: "cloudflare" (predefinito del sito), "custom" (turnUrl/turnUser/turnPass) o "off" (solo STUN).
  turnMode: "cloudflare",
  turnUser: "",
  turnPass: "",
  forceRelay: false,
  signalUrl: "", // vuoto = stesso host (server/signal.mjs)
  // Online Rooms: "nostr" = stanze decentralizzate sui relay Nostr pubblici (src/net/nostr-room.js, codici di
  // 8 caratteri), "server" = server di segnalazione (codici di 6 caratteri).
  roomMode: "nostr",
  roomModeChosen: false, // l'utente ha scelto lui dove creare le stanze (Settings)
  lastDeck: null,
  lastBanlist: null,
  deckBanlists: {}, // deck builder: banlist scelta per ogni mazzo ({ id del mazzo: nome della banlist })
  lastTimer: "omega",
  editorHistory: [], // deck builder: ultime carte aggiunte, tolte o spostate (scheda History)
  ranked: false, // duelli online classificati (ELO): conta solo se lo attivano entrambi (vedi src/net/elo.js)
  eloRelays: "", // relay Nostr della classifica, uno per riga; vuoto = quelli predefiniti
  arbiterAvailable: false, // tornei a premi (nascosti): disponibile come arbitro mentre l'app è aperta (src/prize/arbiters.js)
  xmrPrizeNode: "", // tornei a premi: nodo Monero con CORS; vuoto = nodi pubblici (prize/xmr-nodes.js)
  xmrPrizePayout: "", // tornei a premi: indirizzo per premi, rimborsi e fee; vuoto = quello delle parole del profilo
  showOnline: true, // amici: mostrare quando si è online (src/net/social.js)
  allowSpectators: true, // amici: possono guardare i propri duelli (CPU e online) e segnalare gli errori (src/net/spectate.js)
  hiddenBaseDecks: [], // mazzi base cancellati dalla schermata Deck (nomi, vedi src/data/base-content.js)
  gamePresets: [], // preset delle impostazioni di gioco salvati: [{ name, values }] (src/ui/play.js)
  lastPreset: "", // ultimo preset scelto (nome di uno salvato o "b<i>" di uno già pronto)
  draftBinderMin: false, // draft: binder laterale ridotto a icona (src/ui/draft-table.js)
  lastRules: null, // regole dell'ultimo duello con il preset "Custom" (mano iniziale, Life Points, pescate...)
  lastBestOf: 1, // partita: 1 (duello singolo), 3 o 5 (al meglio di) // chiave di TIMER_PRESETS (src/duel/clock.js)
  sleeve: null, // immagine del dorso delle proprie carte (data URL JPEG, vedi src/data/sleeve.js)
  fieldsUrl: "", // cartella dei campi 3D su un sito esterno (vedi src/data/fields3d.js); vuoto = VITE_FIELDS_URL
  field3d: "helios", // campo 3D del duello: "" (campo 2D), "random" o l'id di un campo ("helios", "helios-sole" o es. "Mat_001")
  field3dFx: true, // campo 3D: particelle e bagliore
  graphics: "auto", // qualità grafica del duello: "auto" (si adatta al dispositivo), "high", "balanced" o "low" (field3d/quality.js)
  whatsNew: true, // novità al primo avvio di una versione nuova (ui/whats-new.js)
  rarities: false, // rarità delle proprie carte e sfide dei mazzi (data/challenges.js); quelle degli avversari si vedono comunque
  field3dTilt: false, // campo 3D: nel duello inclinato come in Master Duel (altrimenti visto dall'alto)
  pendulumIcon: null, // figura per le gemme delle zone Pendulum (data URL PNG con trasparenza)
  moai: null, // aspetto del proprio Moai sul campo 3D: { stone, eyes, flame, shape, drawing } (src/data/moai.js)
  testDrawOrder: "random", // Test Duel: "random" o "ordered" (entrambi i giocatori pescano nell'ordine del mazzo)
  testOpponent: "deck", // Test Duel: "deck" (il giocatore 2 ha un mazzo) o "none" (nessun mazzo, passa sempre il turno)
  lastDrawOrder: "random", // contro la CPU: "random" o "ordered" (si pesca nell'ordine del mazzo)
  localStart: null, // Vs CPU e Test Duel: mano e board di partenza scelte (ui/start-state.js), null = partenza normale
  bookmarks: [], // editor: codici delle carte salvate tra i preferiti (scheda "Bookmarks")
  bookmarksSeeded: [], // preferiti predefiniti già proposti (vedi src/data/bookmarks.js)
  // Card Tools: proxy CORS per riscaricare il meta da yugiohmeta.com dal browser ({url} = indirizzo codificato)
  // e la sua chiave privata (inviata come header X-API-Key, come vuole cors.lol). Vuoti = solo il meta del build.
  corsProxy: "https://api.cors.lol/?url={url}",
  corsProxyKey: "",
  metaFormat: "TCG", // Card Tools: meta TCG o OCG
  editorView: "grid", // editor: risultati della ricerca come carte ("grid") o come lista ("list")
  editorSort: "name", // editor: ordine dei risultati, "name", "popular" o "trending" (popolarità su YGOPRODeck)
  editorStaples: false, // editor: solo le staple (YGOPRODeck)
  detailRelated: false, // dettagli della carta: carte collegate aperte (src/ui/detail.js)
  fieldSelect: true, // duello: le carte chieste da summon ed effetti si scelgono cliccandole sul campo (se sono tutte lì)
  comboStrict: false, // Combo Trainer: modalità strict (le azioni diverse dalla combo vengono bloccate)
  trainerVideoLeft: "combo", // video del Trainer in auto-play: a sinistra "combo" (i passi), "log" o "none"
  replayLeft: "log", // replay: a sinistra "log" (il registro) o "none" (solo il campo)
  username: "", // username registrato sul registro on-chain (src/net/names.js); vuoto = "Duelist-xxxxxx"
  usernameWallet: "", // wallet a cui è intestato lo username
  usernameNumber: 0, // numero della registrazione (i primi 100 sono OG)
  usernameAsked: null, // nome chiesto a un amico: { name, owner, at } finché non lo paga
  avatar: "", // immagine del profilo pubblico (data URL WebP 160 px, src/net/public-profile.js)
  bio: "", // frase della scheda del giocatore
  profileShowDecks: true, // scheda: mostra i mazzi (scelti o giocati online)
  cardDecks: [], // scheda e card NFT: i mazzi scelti dal giocatore (al massimo 3; vuoto = i giocati online)
  profileShowWallets: false, // scheda: mostra l'indirizzo XMR (per ricevere Monero)
  cardColor: "#38c6ff", // scheda: colore scelto dal giocatore
  cardPattern: "rays", // scheda: motivo del fascione (CARD_PATTERNS in src/ui/profile-card.js)
  aiKey: "", // chiave dell'IA (Google AI Studio) per generare le carte personalizzate: solo in questo browser (src/net/ai.js)
  editorFilters: true, // editor: filtri della ricerca aperti (false = ridotti per avere più spazio per la lista)
};

// Impostazioni che sono dati del giocatore (quello che ha creato, raccolto o registrato): "Reset Settings" non le tocca.
const USER_DATA = [
  "name", "username", "usernameWallet", "usernameNumber", "usernameAsked", "avatar", "bio", "cardDecks",
  "bookmarks", "bookmarksSeeded", "gamePresets", "editorHistory", "deckBanlists", "hiddenBaseDecks", "lastDeck",
  "sleeve", "pendulumIcon", "moai", "xmrBirthdays", "xmrPrizePayout",
];

let savedText = null; // testo salvato già letto: se cambia, l'ha scritto un'altra scheda
let current = load();

/** Quello che c'è salvato adesso, così com'è ({} se manca o non si legge). */
function readSaved() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

function writeSaved(saved) {
  try {
    const text = JSON.stringify(saved);
    localStorage.setItem(KEY, text);
    savedText = text;
  } catch {
    /* storage non disponibile */
  }
}

// Impostazioni cambiate in un'altra scheda: valgono subito anche qui.
function refresh() {
  try {
    if (localStorage.getItem(KEY) !== savedText) current = load();
  } catch {
    /* storage non disponibile */
  }
}
if (typeof addEventListener === "function" && typeof document !== "undefined") {
  addEventListener("storage", (e) => (e.key === KEY || e.key === null) && refresh());
  document.addEventListener("visibilitychange", () => !document.hidden && refresh());
}

function load() {
  try {
    savedText = localStorage.getItem(KEY);
    const saved = JSON.parse(savedText || "{}");
    // Impostazioni salvate prima della scelta del TURN: chi aveva già un suo server continua a usarlo.
    if (!saved.turnMode && saved.turnUrl) saved.turnMode = "custom";
    // I relay Nostr sono il predefinito delle stanze: vale anche per chi aveva il vecchio predefinito salvato
    // (le impostazioni si salvano tutte), tranne se il server l'aveva scelto lui.
    if (!saved.roomModeChosen) delete saved.roomMode;
    // Il campo Helios è il predefinito anche per chi aveva salvato il vecchio predefinito ("random").
    if (!saved.field3dChosen) delete saved.field3d;
    return { ...DEFAULTS, ...saved };
  } catch {
    return { ...DEFAULTS };
  }
}

export const settings = new Proxy(
  {},
  {
    get: (_, k) => current[k],
    set: (_, k, v) => {
      const before = current[k];
      setSettingRaw(k, v);
      // sleeve, gemme Pendulum e Moai vanno anche nel backup sul profilo (net/profile-sync.js)
      if (SYNCED_SETTINGS.includes(k)) settingChanged(k, before, v);
      return true;
    },
  }
);

/** Imposta senza avvisare il backup sul profilo (per i valori che arrivano da lì). */
export function setSettingRaw(k, v) {
  refresh();
  current[k] = v;
  // Solo la chiave cambiata, sopra quello che c'è salvato adesso: riscrivendole tutte, una scheda rimasta aperta
  // annullava le modifiche fatte nelle altre.
  const saved = { ...readSaved(), [k]: v };
  // Senza la scelta del TURN un turnUrl salvato vale come "custom" (vedi load): si salva sempre anche quella.
  saved.turnMode ??= current.turnMode;
  writeSaved(saved);
}

/** Impostazioni ai valori predefiniti; i dati del giocatore (USER_DATA) restano. */
export function resetSettings() {
  refresh();
  const kept = Object.fromEntries(USER_DATA.filter((k) => k in current).map((k) => [k, current[k]]));
  current = { ...DEFAULTS, ...kept };
  writeSaved(kept);
}

// TURN predefinito del sito ("cloudflare" nelle impostazioni), scelto al momento della build
// (vedi .env.production). Di solito è VITE_ICE_SERVERS_URL: il Worker in cloudflare/turn-credentials,
// che restituisce credenziali temporanee del TURN di Cloudflare senza esporre il token.
// In alternativa credenziali fisse:
//   VITE_TURN_URLS="turn:host:3478?transport=udp turns:host:5349"  VITE_TURN_USERNAME  VITE_TURN_CREDENTIAL
// Attenzione: in un sito statico questi valori finiscono nel JavaScript pubblicato e chiunque può leggerli.
const ENV = import.meta.env ?? {};
export const BUILD_TURN = (() => {
  const urls = String(ENV.VITE_TURN_URLS || "").split(/\s+/).filter(Boolean);
  return urls.length ? { urls, username: ENV.VITE_TURN_USERNAME || undefined, credential: ENV.VITE_TURN_CREDENTIAL || undefined } : null;
})();
// URL che restituisce i server ICE (JSON: [{urls, username, credential}] oppure {iceServers: [...]}),
// per i provider che danno credenziali TURN temporanee (es. Metered).
export const BUILD_ICE_URL = ENV.VITE_ICE_SERVERS_URL || "";
// Server di segnalazione predefinito (stanze online con codice corto), es. lo stesso Worker di Cloudflare.
// Vuoto = stesso indirizzo della pagina (server/signal.mjs). Le Settings possono indicarne un altro.
export const BUILD_SIGNAL_URL = ENV.VITE_SIGNAL_URL || "";

/** true se il sito ha un TURN predefinito configurato nella build. */
export const hasDefaultTurn = () => !!(BUILD_TURN || BUILD_ICE_URL);

/** Server ICE dalle impostazioni locali (STUN + TURN scelto in turnMode). */
export function localIceServers() {
  const out = [];
  const stun = String(settings.stun || "")
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (stun.length) out.push({ urls: stun });
  if (settings.turnMode === "custom") {
    const turn = String(settings.turnUrl || "").split(/\s+/).filter(Boolean);
    if (turn.length) out.push({ urls: turn, username: settings.turnUser, credential: settings.turnPass });
  } else if (settings.turnMode !== "off" && BUILD_TURN) {
    out.push(BUILD_TURN);
  }
  return out;
}

export function imageUrl(code) {
  // Carte personalizzate: l'immagine disegnata dai loro dati.
  return customImages.get(+code) ?? settings.imageUrl.replace("{code}", code);
}

export function artUrl(code) {
  return customArts.get(+code) ?? customImages.get(+code) ?? settings.artUrl.replace("{code}", code);
}
