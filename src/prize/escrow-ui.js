// Interfaccia dei depositi dei tornei a premi: indirizzo per premi e rimborsi all'iscrizione, riquadro del deposito
// nella pagina del torneo (dove mandare la quota, a che punto è), annullamento dell'organizzatore.
import { h, icon } from "../ui/dom.js";
import { openModal, toast, confirmModal } from "../ui/modal.js";
import { copyText } from "../net/clipboard.js";
import { escrowOf, defaultPayout, isMoneroAddress, startEscrow } from "./escrow-run.js";
import { fromAtomic } from "./escrow.js";

/** Indirizzo per premi e rimborsi, scelto all'iscrizione (proposto: quello delle impostazioni o del profilo). */
export function askPayout(entry) {
  const input = h("input.input", { value: defaultPayout(), placeholder: "Your Monero address", "data-no-unlock": "", spellcheck: false });
  const m = openModal({
    title: "Where should prizes and refunds go?",
    body: [
      h("p", `The entry fee is `, h("b", `${entry} XMR`), `. After you register, the arbiters and you create a multisig wallet for your entry: Helios shows its address, and you send the entry there from any Monero wallet.`),
      h("label.field", h("span", "Your Monero address"), input),
      h("p.muted.small", "Prizes, refunds and any extra you send go to this address. Keep Helios open until your deposit address appears."),
    ],
    actions: [
      { label: "Cancel", value: null },
      { label: "Register", value: "ok", primary: true },
    ],
  });
  return m.result.then((v) => {
    if (v !== "ok") return null;
    const a = input.value.trim();
    if (!isMoneroAddress(a)) {
      toast("That is not a Monero address", { kind: "error" });
      return null;
    }
    return a;
  });
}

const xmr = (atomic) => `${fromAtomic(atomic)} XMR`;
const short = (s) => `${s.slice(0, 10)}…${s.slice(-6)}`;

/**
 * Riquadro dei depositi. t: il torneo; ctx: { code, me, isHost, cancel() }. Restituisce un elemento o null
 * (arbitri non ancora sorteggiati).
 */
export function escrowPanel(t, ctx) {
  if (!t.arbiters) return null;
  startEscrow();
  const e = escrowOf(ctx.code);
  if (!e) return h("div.prize-escrow", h("span.muted.small", icon("hourglass_top"), " Loading the deposits…"));
  const { view, status } = e;
  const out = [];
  const regs = view.escrowPlayers.filter((p) => !view.refund(p) || view.players.includes(p));
  const ok = regs.filter((p) => view.depOk(p));
  out.push(h("div.prize-row", h("span", "Confirmed deposits"), h("b", `${ok.length} of ${regs.length}`)));
  if (view.cancelled) out.push(h("p.prize-warn", icon("undo"), " The tournament was cancelled: every entry goes back to its player (the player signs the refund: keep Helios open)."));
  else if (view.done && !view.escrowPlayers.every((p) => view.closed(p))) {
    if (view.cancelLate) out.push(h("p.muted.small", "The cancellation came after the last result: the prizes are paid."));
    const who = (x) => (x.arbiter ? `arbiter ${t.arbiters.list.find((a) => a.pk === x.pk)?.name ?? ""}` : (t.names.get(x.pk) ?? "a player"));
    if (view.missing.length) out.push(h("p.prize-warn", icon("hourglass_top"), ` The prizes are waiting for the Monero address of ${view.missing.map(who).join(", ")}: nobody is paid until it arrives.`));
    else if (!view.payNow) out.push(h("p.muted.small", "The arbiters start paying the prizes 10 minutes after the last result."));
  }

  // Il mio deposito (giocatore).
  if (view.regs.has(ctx.me)) {
    const st = status.get(ctx.me);
    const address = view.address(ctx.me);
    const done = view.records.find((r) => r.type === "esc-done" && r.p === ctx.me && view.closed(ctx.me, r.s));
    if (done) out.push(h("p.prize-ok", icon("check_circle"), done.s === "ref" ? " Your entry was refunded." : " Your entry was paid out.", h("span.muted.small", ` tx ${short(done.txid ?? "")}`)));
    else if (!address) out.push(h("p", icon("hourglass_top"), ` Creating your deposit wallet with the arbiters${st?.round != null ? ` (step ${st.round + 1})` : ""}… keep Helios open.`));
    else {
      const confirmed = st?.confirmed ?? 0n;
      const need = view.entry;
      out.push(
        h(
          "div.prize-deposit",
          h("span.muted.small", view.depOk(ctx.me) ? "Your deposit is confirmed." : `Send exactly ${xmr(need)} to your deposit address:`),
          h("code.prize-address", address),
          h("button.btn.small", { onclick: () => copyText(address).then(() => toast("Address copied")) }, icon("content_copy"), " Copy"),
          st ? h("span.muted.small", `Received ${xmr(confirmed)}${st.balance > confirmed ? ` (+${xmr(st.balance - confirmed)} waiting for confirmation)` : ""}`) : null
        )
      );
    }
  }

  // Organizzatore: annullare (prima della fine) rimborsa tutti.
  if (ctx.isHost && !view.done && !view.cancelled) out.push(h("button.btn.small.ghost.danger", { onclick: ctx.cancel }, icon("undo"), " Cancel and refund everyone"));
  return h("div.prize-escrow", ...out);
}

/** L'organizzatore annulla il torneo a premi. publish: del torneo. */
export async function cancelPrizeTour(publish) {
  if (!(await confirmModal("Cancel the tournament?", "The tournament ends now and every entry goes back to its player.", "Cancel the tournament", "Keep it", { danger: true }))) return;
  await publish({ type: "cancel", id: "cancel", why: "host" });
  toast("Tournament cancelled: the entries are being refunded");
}
