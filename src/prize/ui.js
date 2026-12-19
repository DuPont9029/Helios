// Interfaccia dei tornei a premi (nascosta finché non si sblocca, vedi unlock.js): sezione delle impostazioni,
// campi nella creazione del torneo, sorteggio degli arbitri, invito per l'arbitro, riquadro nella pagina del torneo.
// Monero veri (mainnet): il nodo lo sceglie ognuno nelle impostazioni (deve permettere le richieste dal browser).
import { h, icon } from "../ui/dom.js";
import { openModal, toast } from "../ui/modal.js";
import { settings } from "../data/settings.js";
import { identity } from "../net/identity.js";
import { prizeUnlocked, lockPrize } from "./unlock.js";
import { startArbiter, stopArbiter, onArbiterInvite, drawArbiters, arbiterScores, INVITE_S, hasUsername } from "./arbiters.js";

export const NEED_NAME = "Prize tournaments need a username (Settings → Profile → Username): it keeps fake accounts out.";
export const NEED_NODE = "Prize tournaments need a Monero node that allows browser requests (CORS): set it in Settings → Prize tournaments.";
/** Nodo Monero delle impostazioni (nessun nodo predefinito). */
export const prizeNode = () => String(settings.xmrPrizeNode ?? "").trim();
import { saveMyTour } from "../net/tcg-tour.js";
import { addDuty } from "./duty.js";

export const PRIZE_NET = "mainnet";
export const SPLITS = {
  all: { label: "Winner takes all", split: [100] },
  "70-30": { label: "70% / 30%", split: [70, 30] },
  "50-30-20": { label: "50% / 30% / 20%", split: [50, 30, 20] },
  "40-25-20-15": { label: "40% / 25% / 20% / 15% (top 4)", split: [40, 25, 20, 15] },
};
const MAX_FEE = 10;

/** Quota in XMR ("0.05"): stringa pulita con al massimo 12 decimali, o null. */
export function cleanXmr(v) {
  const s = String(v ?? "").trim().replace(",", ".");
  if (!/^\d{1,6}(\.\d{1,12})?$/.test(s) || !(+s > 0)) return null;
  return s.replace(/^0+(?=\d)/, "");
}

/** Premio di un torneo dall'info (pulito) o null. */
export function prizeOf(info) {
  const p = info?.prize;
  if (!p || typeof p !== "object") return null;
  const entry = cleanXmr(p.entry);
  const split = Array.isArray(p.split) && p.split.length <= 8 && p.split.every((x) => Number.isInteger(x) && x > 0) && p.split.reduce((a, b) => a + b, 0) === 100 ? p.split : null;
  if (!entry || !split || p.net !== PRIZE_NET) return null;
  return { net: p.net, entry, split, feePct: Math.max(0, Math.min(MAX_FEE, +p.feePct || 0)), minScore: Math.max(0, Math.min(100, Math.round(+p.minScore) || 0)) };
}

const xmr = (n) => `${(Math.round(n * 1e6) / 1e6).toString()} XMR`;

// ---------------------------------------------------------------- impostazioni

/** Sezione delle impostazioni (solo se sbloccato). redraw: ridisegna la pagina. */
export function prizeSettingsBox(redraw) {
  if (!prizeUnlocked()) return null;
  const score = h("span.muted", "…");
  arbiterScores([identity().pk]).then((m) => (score.textContent = `${m.get(identity().pk) ?? 0}/100`)).catch(() => (score.textContent = "unavailable"));
  return h(
    "section.card-box.prize-box",
    h("h3", icon("toll"), " Prize tournaments"),
    h("p.muted.small", `Tournaments with a Monero prize pot (real XMR). You choose it when you create a tournament.`),
    hasUsername() ? null : h("p.prize-warn", icon("badge"), ` ${NEED_NAME}`),
    prizeNode() ? null : h("p.prize-warn", icon("dns"), ` ${NEED_NODE}`),
    h(
      "label.check",
      h("input", {
        type: "checkbox",
        disabled: !hasUsername(),
        checked: settings.arbiterAvailable === true && hasUsername() && !!prizeNode(),
        onchange: (e) => {
          if (e.target.checked && !prizeNode()) {
            e.target.checked = false;
            return toast(NEED_NODE, { kind: "error" });
          }
          settings.arbiterAvailable = e.target.checked;
          startArbiter();
        },
      }),
      "Available as arbiter while Helios is open"
    ),
    h("p.muted.small", "Arbiters are drawn at random among the available ones. You can always decline an invitation; once you accept, stay connected until the end of the tournament. Arbiters who stay get a share of the pot (the fee set by the organizer)."),
    h("div.prize-row", h("span", "Your arbiter score"), score),
    h(
      "label.field",
      h("span", "Monero node"),
      h("input.input", { value: settings.xmrPrizeNode ?? "", placeholder: "A node that allows browser requests (CORS), e.g. your own", "data-no-unlock": "", oninput: (e) => (settings.xmrPrizeNode = e.target.value.trim()) })
    ),
    h(
      "label.field",
      h("span", "Monero address for prizes, refunds and arbiter fees"),
      h("input.input", { value: settings.xmrPrizePayout ?? "", placeholder: "Empty = the address from your profile words", "data-no-unlock": "", oninput: (e) => (settings.xmrPrizePayout = e.target.value.trim()) })
    ),
    h(
      "button.btn.small.ghost",
      {
        onclick: () => {
          settings.arbiterAvailable = false;
          stopArbiter();
          lockPrize();
          redraw();
        },
      },
      icon("lock"),
      " Hide prize tournaments"
    )
  );
}

// ---------------------------------------------------------------- invito all'arbitro

/** Da chiamare all'avvio: inviti degli organizzatori (modale con il conto alla rovescia). */
export function setupArbiterInvites() {
  onArbiterInvite(
    (inv) =>
      new Promise((resolve) => {
        const left = h("b", `${INVITE_S - 5}`);
        let n = INVITE_S - 5;
        const tick = setInterval(() => {
          n--;
          left.textContent = `${n}`;
          if (n <= 0) m.close(false);
        }, 1000);
        const pot = (+inv.entry || 0) * inv.maxPlayers;
        const m = openModal({
          title: "You were drawn as arbiter",
          dismissable: false,
          body: [
            h("p", h("b", inv.fromName || "An organizer"), ` asks you to arbitrate the prize tournament `, h("b", inv.tour || inv.code), "."),
            h("p.muted.small", `Entry ${inv.entry} XMR, up to ${inv.maxPlayers} players (pot up to ${xmr(pot)}). Arbiter fee: ${inv.feePct}% of the pot, split among the ${inv.count} arbiters who stay to the end.`),
            h("p.prize-warn", icon("warning"), " If you accept, do not close Helios until the tournament ends: you sign the payouts and the refunds, and leaving lowers your arbiter score."),
            h("p.muted.small", "Answer within ", left, " seconds."),
          ],
          actions: [
            { label: "Decline", value: false },
            { label: "Accept", primary: true, value: true },
          ],
        });
        m.result.then((v) => {
          clearInterval(tick);
          if (v) {
            saveMyTour({ code: inv.code, name: inv.tour, host: false, arbiter: true, joined: Date.now() });
            addDuty(inv.code);
            toast(`You arbitrate ${inv.tour || "the tournament"}: keep Helios open`);
          }
          resolve(!!v);
        });
      })
  );
  startArbiter();
  // Chi chiude Helios non è più un arbitro collegato: si ritira l'annuncio (se il browser fa in tempo).
  window.addEventListener("pagehide", () => stopArbiter());
}

// ---------------------------------------------------------------- creazione

/** Campi del premio nella creazione del torneo: { el, read() → prize | null }. Spenti all'inizio. */
export function prizeCreateFields() {
  if (!prizeUnlocked()) return { el: null, read: () => null };
  const on = h("input", { type: "checkbox", disabled: !hasUsername(), title: hasUsername() ? "" : NEED_NAME });
  const entry = h("input.input", { value: "0.01", inputMode: "decimal", "data-no-unlock": "" });
  const split = h("select.select", Object.entries(SPLITS).map(([k, v]) => h("option", { value: k }, v.label)));
  const fee = h("input.input", { type: "number", min: 0, max: MAX_FEE, step: 0.5, value: 2 });
  const minScore = h("input.input", { type: "number", min: 0, max: 100, value: 0 });
  const box = h(
    "div.prize-fields",
    { hidden: true },
    h("div.form-grid", h("label.field", h("span", "Entry fee (XMR)"), entry), h("label.field", h("span", "Prize split"), split), h("label.field", h("span", "Arbiter fee (% of the pot)"), fee), h("label.field", h("span", "Minimum arbiter score (0-100)"), minScore)),
    h("p.muted.small", `Real XMR. Each entry stays in its own multisig wallet (the player and the arbiters) until the end; 3 to 5 arbiters (2 signatures with 3 arbiters, 3 with more). If too many arbiters leave, the tournament ends and the entries are refunded.`)
  );
  on.onchange = () => (box.hidden = !on.checked);
  return {
    el: h("div.prize-create", h("label.check", on, icon("toll"), " Prize tournament (Monero)"), hasUsername() ? null : h("p.muted.small", NEED_NAME), box),
    read() {
      if (!on.checked) return null;
      if (!hasUsername()) throw new Error(NEED_NAME);
      if (!prizeNode()) throw new Error(NEED_NODE);
      const e = cleanXmr(entry.value);
      if (!e) throw new Error("The entry fee is not a valid amount of XMR");
      return { net: PRIZE_NET, entry: e, split: SPLITS[split.value].split, feePct: Math.max(0, Math.min(MAX_FEE, +fee.value || 0)), minScore: Math.max(0, Math.min(100, Math.round(+minScore.value) || 0)) };
    },
  };
}

// ---------------------------------------------------------------- sorteggio

/**
 * Sorteggio degli arbitri con la finestra di avanzamento (l'organizzatore vede chi è sorteggiato, il suo punteggio,
 * chi accetta e chi rifiuta). Restituisce { arbiters, threshold } o null.
 */
export function runArbiterDraw({ code, info, exclude = [] }) {
  const prize = prizeOf(info);
  const log = h("div.prize-draw-log");
  const status = h("p", "Looking for the arbiters online…");
  const line = (c, what, cls = "") => log.append(h(`div.prize-draw-row${cls}`, h("b", c.name), h("span.muted", `score ${c.score}`), h("span", what)));
  const m = openModal({ title: "Drawing the arbiters", dismissable: false, body: [status, log], actions: [{ label: "Cancel", value: null }] });
  let cancelled = false;
  m.result.then(() => (cancelled = true));
  return drawArbiters({
    minScore: prize.minScore,
    exclude,
    invite: { code, tour: info.name, entry: prize.entry, maxPlayers: info.maxPlayers, feePct: prize.feePct },
    progress: (p) => {
      if (cancelled) throw new Error("cancelled");
      if (p.phase === "verify") status.textContent = "Checking the arbiters' usernames…";
      if (p.phase === "invite") status.textContent = `Waiting for ${p.candidate.name} (up to ${INVITE_S} seconds)… ${p.accepted.length} accepted so far.`;
      if (p.phase === "accepted") line(p.candidate, "accepted", ".ok");
      if (p.phase === "declined") line(p.candidate, "declined or did not answer", ".no");
    },
  }).then(
    (r) => {
      m.close(null);
      return r;
    },
    (e) => {
      if (!cancelled) toast(`Arbiters not drawn: ${e.message}`, { kind: "error", ms: 7000 });
      m.close(null);
      return null;
    }
  );
}

// ---------------------------------------------------------------- pagina del torneo

/** Riquadro del premio: montepremi, divisione, arbitri. ctx: { isHost, me, online(pk), draw() }. */
export function prizePanel(t, ctx) {
  const prize = prizeOf(t.info);
  if (!prize) return null;
  // iscritti che contano (a premi: solo con lo username verificato)
  const players = ctx.counted ?? (t.start ? t.players.length : t.regs.size);
  const pot = +prize.entry * players;
  const fee = (pot * prize.feePct) / 100;
  const arbs = t.arbiters;
  const iAmArbiter = arbs?.list.some((a) => a.pk === ctx.me);
  const hostNoName = ctx.verified?.(t.host) === null;
  return h(
    "div.prize-panel",
    h("div.prize-head", icon("toll"), h("b", `Prize pot ${xmr(pot)}`), h("span.muted.small", `${prize.entry} XMR × ${players} players · Monero`)),
    h("div.prize-split", prize.split.map((p, i) => h("span", `${i + 1}${["st", "nd", "rd"][i] ?? "th"}: ${p}% (${xmr(((pot - fee) * p) / 100)})`)), h("span.muted", `Arbiters: ${prize.feePct}% (${xmr(fee)})`)),
    arbs
      ? h(
          "div.prize-arbiters",
          h("span.muted.small", `Arbiters (${arbs.threshold} of ${arbs.list.length} signatures):`),
          arbs.list.map((a) => h("span.prize-arbiter", ctx.online(a.pk) ? h("span.tour-dot.on") : h("span.tour-dot"), h("b", a.name), h("span.muted.small", ` ${a.score}/100`)))
        )
      : h("div.prize-arbiters", h("span.tour-warn", icon("hourglass_top"), " The arbiters are not drawn yet: registration opens after the draw."), ctx.isHost ? h("button.btn.small.primary", { onclick: ctx.draw }, icon("casino"), " Draw the arbiters") : null),
    hostNoName ? h("p.prize-warn", icon("badge"), " The organizer has no verified username: this prize tournament is not valid.") : null,
    iAmArbiter ? h("p.prize-warn", icon("gavel"), " You are an arbiter of this tournament: keep Helios open until the end.") : null,
    ctx.escrow ?? null
  );
}
