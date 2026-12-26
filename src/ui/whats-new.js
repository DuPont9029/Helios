// "What's new": al primo avvio di una versione nuova, nella home, una finestra con le novità (data/release-notes.js).
// Si spegne in Settings → General e da lì si riapre quando si vuole.
import { version } from "../../package.json";
import CHANGELOG from "../../CHANGELOG.md?raw";
import { returning } from "../data/first-run.js";
import { settings } from "../data/settings.js";
import { cleanVersion, compareVersions, fetchReleases, notesBetween, parseChangelog } from "../data/release-notes.js";
import { h } from "./dom.js";
import { renderMarkdown } from "./markdown.js";
import { openModal } from "./modal.js";

const KEY = "ygoweb.seenVersion";
const BEFORE_NOTES = "1.0.85"; // ultima versione senza questa finestra

function lastSeen() {
  try {
    return cleanVersion(localStorage.getItem(KEY));
  } catch {
    return version; // storage non disponibile: se no la finestra tornerebbe a ogni avvio
  }
}

/** Qui si era già aperta una versione più nuova di questa: il gateway ha dato una copia vecchia (ui/update-bar.js). */
export const olderThanSeen = () => compareVersions(lastSeen() ?? version, version) > 0;

function markSeen() {
  try {
    const seen = cleanVersion(localStorage.getItem(KEY));
    // Un server rimasto indietro può riaprire una versione vecchia: le novità già viste non tornano.
    if (!seen || compareVersions(version, seen) > 0) localStorage.setItem(KEY, version);
  } catch {
    /* storage non disponibile */
  }
}

/** Le novità dopo `from` (null = solo questa versione): da GitHub, o da quelle incorporate. */
async function loadNotes(from) {
  const releases = await fetchReleases().catch(() => []);
  return notesBetween(from, version, releases, parseChangelog(CHANGELOG));
}

/** Il testo passa da renderMarkdown, che toglie ogni HTML: quello di GitHub resta un testo di fuori. */
function markdown(notes) {
  const el = h("div.md");
  el.innerHTML = renderMarkdown(notes);
  return el;
}

function openNotes(list) {
  return openModal({
    title: "What's new in Helios",
    className: "whats-new",
    body: [
      h("div.wn-list", list.map(({ version: v, notes }) => h("section.wn-version", h("span.wn-tag", `v${v}`), markdown(notes)))),
      h("label.check.wn-toggle", h("input", { type: "checkbox", checked: settings.whatsNew, onchange: (e) => (settings.whatsNew = e.target.checked) }), "Show this after every update"),
    ],
    actions: [{ label: "Got it", primary: true, value: true }],
  });
}

let state = "idle"; // idle → loading → idle (rimandata) o done
let settle;
/** Si risolve quando la finestra è stata chiusa, rimandata o non serve: le altre finestre dell'avvio aspettano qui. */
export const whatsNewSettled = new Promise((r) => (settle = r));

/** La home è sullo schermo: se la versione è nuova si mostrano le novità. atHome() = la home è ancora aperta. */
export async function maybeWhatsNew(atHome) {
  if (state !== "idle") return;
  const seen = lastSeen();
  if (!settings.whatsNew || (!seen && !returning) || (seen && compareVersions(version, seen) <= 0)) {
    markSeen();
    state = "done";
    return settle();
  }
  state = "loading";
  // Nessun segno ma già utente: arriva da una versione di prima di questa finestra, quindi non ha visto nessuna novità.
  const list = await loadNotes(seen ?? BEFORE_NOTES);
  // Intanto si è andati altrove: alla prossima home. Un'altra finestra aperta: si aspetta che si chiuda.
  while (atHome() && document.querySelector(".modal-backdrop, .side-editor-layer")) await new Promise((r) => setTimeout(r, 400));
  if (!atHome()) {
    state = "idle";
    return settle();
  }
  state = "done";
  markSeen();
  if (list.length) await openNotes(list).result;
  settle();
}

/** Settings: le novità di questa versione, sempre. */
export async function showWhatsNew() {
  const list = await loadNotes(null);
  return openNotes(list.length ? list : [{ version, notes: "No notes for this version." }]);
}
