// Avviso "Update available" nella home del file singolo (data/app-update.js). Non ricarica mai da solo: si aggiorna
// quando lo chiede il giocatore, e solo se a download finito è ancora nella home senza finestre aperte.
import { version } from "../../package.json";
import { downloadUpdate, findUpdate, openUpdate, pageUrl, settleUpdate, updateFailed, updateMode, updateTarget } from "../data/app-update.js";
import { compareVersions, fetchReleases } from "../data/release-notes.js";
import { h, icon } from "./dom.js";
import { olderThanSeen } from "./whats-new.js";

const EVERY = 15 * 60 * 1000;
const GITHUB_EVERY = 6 * 60 * 60 * 1000; // una copia sul computer chiede a GitHub, che ha un limite di richieste

const mode = updateMode(location);
const url = pageUrl();
// phase: none | available | downloading | ready | error
const MARGIN = 10 * 1000; // la copia deve valere ancora un po' quando la si apre
let copy = null; // copia scaricata: { target, version, freshUntil }
const state = { phase: "none", version: null, download: null, progress: 0, message: "", hidden: null };
let checkedAt = -Infinity;
let checking = null;
let isHome = () => false;
const bar = h("div.update-bar", { role: "status" });

function paint() {
  const show = state.phase !== "none" && (state.phase !== "available" || state.hidden !== state.version);
  bar.hidden = !show;
  if (!show) return;
  const later = h("button.btn.small.ghost", { onclick: () => { state.hidden = state.version; state.phase = "available"; paint(); } }, "Later");
  const text = (title, sub) => h("div.ub-text", h("b", title), h("span", sub));
  const pct = Math.round(state.progress * 100);
  const views = {
    available: () => mode === "file"
      ? [text(`Helios ${state.version} is available`, "This copy can't update itself: download the new file"), later, h("a.btn.small.primary", { href: state.download, target: "_blank", rel: "noopener noreferrer" }, "Download")]
      : [text(`Helios ${state.version} is available`, updateFailed(version) || olderThanSeen() ? "The server opened an old copy: update again" : "Your Decks and profile stay as they are"), later, h("button.btn.small.primary", { onclick: install }, "Update")],
    downloading: () => [text(`Downloading Helios ${state.version}`, state.progress ? `${pct}%` : "Connecting…"), h("i.ub-progress", { style: { width: `${pct}%` } })],
    ready: () => [text(`Helios ${state.version} is ready`, "Restart to use it"), h("button.btn.small.primary", { onclick: restart }, "Restart")],
    error: () => [text("The update did not work", state.message), later, h("button.btn.small.primary", { onclick: install }, "Try again")],
  };
  bar.replaceChildren(icon("system_update_alt"), ...views[state.phase]());
}

const free = () => isHome() && !document.querySelector(".modal-backdrop, .side-editor-layer");

/** Scarica (o, con cache "no-cache", conferma) la copia da aprire. */
async function download(target, cache) {
  copy = {
    target,
    ...(await downloadUpdate(target, version, {
      cache,
      onProgress: (p) => {
        if (p && p < 1 && p >= state.progress && p - state.progress < 0.01) return;
        state.progress = p;
        paint();
      },
    })),
  };
  state.version = copy.version;
}

const install = () => run(() => download(updateTarget(url, state.version, version), "reload"));
const restart = () => run(async () => {});

/** Prepara la copia e la apre, se il giocatore è ancora nella home; se no resta pronta (Restart). */
async function run(prepare) {
  if (state.phase === "downloading") return;
  Object.assign(state, { phase: "downloading", progress: 0 });
  paint();
  try {
    await prepare();
    // Copia scaduta (download lento, Restart premuto dopo un duello): aprendola il browser chiederebbe a un server
    // qualunque, anche rimasto indietro. Prima si conferma; di solito il file non si riscarica.
    for (let i = 0; i < 3 && free() && copy.freshUntil < performance.now() + MARGIN; i++) await download(copy.target, "no-cache");
    state.phase = "ready";
    paint();
    if (free()) openUpdate(copy.target, copy.version);
  } catch (e) {
    console.warn("Update:", e);
    const why = e instanceof TypeError ? "The connection dropped" : e.message;
    Object.assign(state, { phase: "error", message: `${why}. Wait a few minutes and try again` });
    paint();
  }
}

/** Cerca una versione nuova. Restituisce la versione o null; errore se non si è potuto chiedere. */
export function checkForUpdate() {
  checking ??= (async () => {
    checkedAt = Date.now();
    let found = null;
    if (mode === "web") found = await findUpdate(url, version);
    else {
      const r = (await fetchReleases()).find((x) => x.download);
      if (r && compareVersions(r.version, version) > 0) {
        found = r.version;
        state.download = r.download;
      }
    }
    if (found && ["none", "available", "error"].includes(state.phase)) {
      Object.assign(state, { phase: "available", version: found });
      paint();
    }
    return found;
  })().finally(() => (checking = null));
  return checking;
}

/** Settings → "Check for updates": un avviso rimandato con Later torna a vedersi. */
export async function checkNow() {
  const found = await checkForUpdate();
  if (found) {
    state.hidden = null;
    paint();
  }
  return found;
}

const checkIfDue = () => {
  if (document.hidden || Date.now() - checkedAt < (mode === "web" ? EVERY : GITHUB_EVERY)) return;
  checkForUpdate().catch(() => {}); // senza rete: si riprova al prossimo giro
};

/** All'avvio. atHome() = la home è sullo schermo. */
export function startUpdates(atHome) {
  isHome = atHome;
  settleUpdate(version);
  checkIfDue();
  setInterval(checkIfDue, 60 * 1000);
  document.addEventListener("visibilitychange", checkIfDue);
}

/** L'avviso, da mettere nella home. */
export function updateBar() {
  paint();
  return bar;
}
