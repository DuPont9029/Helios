// Schermata di caricamento del duello: copre il campo finché motore, carte, script e campo non sono pronti.
// Progettata con Google Stitch (progetto "YGO Web", schermata "HELIOS - Duel Loading Screen").
import { h, clear } from "../dom.js";

// Passi con il loro peso nella percentuale.
const STEPS = {
  engine: { label: "Engine", title: "Starting the engine", weight: 3 },
  cards: { label: "Card data", title: "Loading card data", weight: 2 },
  scripts: { label: "Card scripts", title: "Loading card scripts", weight: 3 },
  replay: { label: "Replay", title: "Preparing the replay", weight: 3 },
  field: { label: "Field", title: "Loading the field", weight: 2 },
};
const SEGMENTS = 24;
// Il campo 3D può essere un file grande da scaricare: oltre questo tempo il duello parte e il campo arriva dopo.
const FIELD_WAIT_MS = 5000;

export class DuelLoading {
  /** opts: { names: [a sinistra, a destra], replay: passo "Replay" in più, field: Promise del campo 3D, onLeave() } */
  constructor({ names, replay = false, field = null, onLeave }) {
    this.onLeave = onLeave;
    this.closed = false;
    this.values = {};
    for (const id of Object.keys(STEPS)) if (id !== "replay" || replay) this.values[id] = 0;
    this.field = Promise.resolve(field).catch(() => {}).then(() => this.set("field", 1));

    this.titleEl = h("span.dl-title");
    this.percentEl = h("b.dl-percent");
    this.segments = Array.from({ length: SEGMENTS }, () => h("i"));
    this.bar = h("div.dl-bar", { role: "progressbar", "aria-label": "Duel loading", "aria-valuemin": "0", "aria-valuemax": "100" }, this.segments);
    this.stepEls = Object.fromEntries(Object.keys(this.values).map((id) => [id, h("div.dl-step", h("i"), h("span", STEPS[id].label))]));
    this.panel = h("div.dl-panel-in", h("div.dl-head", this.titleEl, this.percentEl), this.bar, h("div.dl-steps", Object.values(this.stepEls)));
    this.actions = h("div.dl-actions", this.leaveButton());
    this.el = h(
      "div.duel-loading",
      h("div.dl-emblem", { "aria-hidden": "true" }, h("i.dl-brackets"), h("i.dl-outer"), h("i.dl-mid"), h("i.dl-core")),
      h("div.dl-match", h("div.dl-player.left", h("span", names[0])), h("b.dl-vs", "VS"), h("div.dl-player.right", h("span", names[1]))),
      h("div.dl-panel", this.panel),
      this.actions
    );
    // I clic non arrivano al campo e ai suoi menu.
    this.el.addEventListener("click", (e) => e.stopPropagation());
    this.paint();
  }

  leaveButton() {
    return h("button.btn.ghost.dl-leave", { onclick: () => this.onLeave?.() }, "Leave");
  }

  /** Avanzamento di un passo (0..1): non torna mai indietro. */
  set(step, value) {
    if (this.closed || this.failed || !(step in this.values)) return;
    this.values[step] = Math.max(this.values[step], Math.min(1, value));
    this.paint();
  }

  paint() {
    const ids = Object.keys(this.values);
    const total = ids.reduce((n, id) => n + STEPS[id].weight, 0);
    const pct = Math.floor((ids.reduce((n, id) => n + STEPS[id].weight * this.values[id], 0) / total) * 100 + 1e-6);
    const active = ids.find((id) => this.values[id] < 1);
    this.titleEl.textContent = active ? STEPS[active].title : "Ready";
    this.percentEl.textContent = `${pct}%`;
    this.bar.setAttribute("aria-valuenow", pct);
    const on = Math.round((pct / 100) * SEGMENTS);
    this.segments.forEach((s, i) => (s.className = i < on ? (i === on - 1 ? "on head" : "on") : ""));
    for (const id of ids) this.stepEls[id].className = `dl-step${this.values[id] >= 1 ? " done" : id === active ? " active" : ""}`;
  }

  /** Tutto pronto: si aspetta il campo (entro un limite) e si scopre il duello. */
  async finish() {
    for (const id of Object.keys(this.values)) if (id !== "field") this.set(id, 1);
    let timer;
    await Promise.race([this.field, new Promise((r) => (timer = setTimeout(r, FIELD_WAIT_MS)))]);
    clearTimeout(timer);
    this.close();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.el.classList.add("closing");
    setTimeout(() => this.el.remove(), 260);
  }

  /** Avvio non riuscito: il motivo resta sullo schermo, con i pulsanti per ricaricare o uscire. */
  fail(message) {
    if (this.closed) return;
    this.failed = true;
    this.el.classList.add("failed");
    clear(this.panel).append(h("div.dl-head", h("span.dl-title", "Unable to start")), h("p.dl-error", { role: "alert" }, message));
    clear(this.actions).append(this.leaveButton(), h("button.btn.primary", { onclick: () => location.reload() }, "Reload the page"));
  }
}
