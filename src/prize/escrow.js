// Depositi dei tornei a premi: la quota di ogni giocatore sta in un suo portafoglio multifirma di Monero (il
// giocatore e gli arbitri; servono `threshold` firme: 2 con 3 arbitri, 3 con 4 o 5). Il motore non sa niente del
// browser: riceve il torneo e i suoi record, un "backend" che apre i portafogli (monero-ts: nel browser il portafoglio
// WASM, nelle prove i portafogli ufficiali su una blockchain locale), e pubblica record. Ogni passo si può ripetere
// senza danni: si riparte dai record (che restano sui relay) e dallo stato salvato del portafoglio.
//
// Passi per il portafoglio del giocatore p (partecipanti: p, poi gli arbitri nell'ordine del sorteggio):
//   1. creazione (kex): giri di messaggi tra tutti, cifrati per ognuno (contengono pezzi di chiavi segrete);
//      alla fine ognuno pubblica l'indirizzo, che deve essere lo stesso per tutti → indirizzo del deposito.
//   2. deposito: chi vede la quota confermata (1 conferma) lo pubblica; vale se lo dicono almeno `threshold` arbitri.
//   3. rimborso pre-firmato ("pre"): appena le monete si possono spendere (10 blocchi), il primo arbitro crea il
//      rimborso di tutto al giocatore e lo firma, gli altri arbitri che servono firmano dopo di lui; manca solo la
//      firma del giocatore. Lo tiene l'organizzatore (e l'ultimo arbitro che ha firmato): lo danno al giocatore solo
//      se serve un rimborso (torneo annullato, giocatore escluso, troppi arbitri spariti). Senza la sua firma il
//      giocatore non può prenderselo da solo.
//   4. pagamento ("pay") a torneo finito: gli arbitri rimasti firmano la divisione della quota (premi, fee degli
//      arbitri, l'eccedenza torna al giocatore). Chi firma dopo il primo controlla destinatari e importi.
// Per ogni firma servono le informazioni multifirma (nonce) degli altri: ognuno le esporta di nuovo a ogni sessione,
// così un nonce non serve mai per due transazioni diverse.

export const CONFIRMATIONS = 1;
// Commissione di rete più alta accettata (la paga la destinazione più grande).
export const MAX_FEE = 10000000000n; // 0,01 XMR
const SYNC_MS = 20000;
const SAVE_SYNC_MS = 15 * 60 * 1000;
const ATOMIC = 1000000000000n;

export const toAtomic = (xmr) => {
  const [i, f = ""] = String(xmr).split(".");
  return BigInt(i || "0") * ATOMIC + BigInt((f + "000000000000").slice(0, 12));
};
export const fromAtomic = (a) => {
  const v = BigInt(a);
  const f = (v % ATOMIC).toString().padStart(12, "0").replace(/0+$/, "");
  return `${v / ATOMIC}${f ? `.${f}` : ""}`;
};

/**
 * Divisione della quota di un portafoglio a fine torneo: [{ address, amount (BigInt) }]. balance: tutto quello che c'è;
 * entry: la quota; split: percentuali dei premi in ordine; feePct: fee degli arbitri; places: indirizzi dei
 * piazzati in ordine; arbiters: indirizzi degli arbitri rimasti fino alla fine; own: indirizzo del giocatore.
 * Destinatari uguali si sommano. Premi senza piazzato (pochi giocatori) e resti di arrotondamento vanno al primo.
 */
export function payoutPlan({ balance, entry, split, feePct, places, arbiters, own }) {
  const bal = BigInt(balance);
  const e = bal < BigInt(entry) ? bal : BigInt(entry);
  const bp = BigInt(Math.round(feePct * 100));
  const fee = arbiters.length ? (e * bp) / 10000n : 0n;
  const prize = e - fee;
  const out = new Map();
  const add = (addr, amt) => amt > 0n && out.set(addr, (out.get(addr) ?? 0n) + amt);
  let given = 0n;
  split.forEach((pct, i) => {
    const amt = (prize * BigInt(pct)) / 100n;
    given += amt;
    add(places[i] ?? places[0], amt);
  });
  add(places[0], prize - given);
  if (arbiters.length) {
    const each = fee / BigInt(arbiters.length);
    arbiters.forEach((a) => add(a, each));
    add(places[0], fee - each * BigInt(arbiters.length));
  }
  add(own, bal - e);
  return [...out].map(([address, amount]) => ({ address, amount }));
}

/** Indice della destinazione che paga la commissione di rete: la più grande (la prima a pari importo). */
export const feePayer = (plan) => plan.reduce((best, d, i) => (BigInt(d.amount) > BigInt(plan[best].amount) ? i : best), 0);

/** Rimborso: tutto al giocatore. */
export const refundPlan = ({ balance, own }) => [{ address: own, amount: BigInt(balance) }];

/**
 * Il motore di un partecipante. deps:
 *   me: chiave del partecipante; backend: { create(id), open(id), save(id, w), stateOf(id), setState(id, s) }, con i
 *   portafogli nella forma di xmr-wallet.js (wrapWallet);
 *   publish(rec) → Promise; box(to, obj) → string (cifrato per `to`); unbox(from, str) → obj; log(...).
 */
export class EscrowEngine {
  constructor(deps) {
    Object.assign(this, deps);
    this.queue = Promise.resolve();
    this.wallets = new Map(); // id → portafoglio aperto
    this.synced = new Map(); // id → ultima sincronizzazione (ms)
    this.savedAt = new Map(); // id → ultimo salvataggio dopo una sincronizzazione (ms)
    this.status = new Map(); // p → stato da mostrare
  }

  /** Un giro su tutti i portafogli di cui sono partecipante (in coda: mai due giri insieme). */
  step(view) {
    this.queue = this.queue.then(() => this.run(view)).catch((e) => this.log?.("escrow:", e?.message ?? e));
    return this.queue;
  }

  async run(view) {
    if (!view?.arbiters) return;
    // L'organizzatore tiene i rimborsi pre-firmati: li dà al giocatore quando il rimborso serve.
    if (view.host === this.me) {
      for (const p of view.escrowPlayers) {
        if (!view.refund(p) || p === this.me) continue;
        const done = view.records.some((r) => r.type === "esc-done" && r.p === p);
        const given = view.records.some((r) => r.type === "esc-rel" && r.p === p && r.pk === this.me);
        const hex = this.recs(view, "esc-pre", (x) => x.p === p).map((r) => this.opened(r)?.hex).find(Boolean);
        if (!done && !given && hex) await this.publish({ type: "esc-rel", id: `rel:${p}`, p, to: p, box: this.box(p, { hex }) }).catch(() => {});
      }
    }
    for (const p of view.escrowPlayers) {
      const parts = [p, ...view.arbiters.list.map((a) => a.pk)];
      if (!parts.includes(this.me)) continue;
      try {
        await this.wallet(view, p, parts);
      } catch (e) {
        this.log?.(`escrow ${p.slice(0, 8)}:`, e?.message ?? e);
      }
    }
  }

  // ------------------------------------------------------------ record

  recs(view, type, pred = () => true) {
    return view.records.filter((r) => r.type === type && pred(r));
  }
  opened(r) {
    try {
      const box = r.boxes?.[this.me] ?? (r.to === this.me ? r.box : null);
      return box ? this.unbox(r.pk, box) : null;
    } catch {
      return null;
    }
  }
  async send(type, id, data, to) {
    const boxes = {};
    for (const pk of to) boxes[pk] = this.box(pk, data);
    await this.publish({ type, id, ...data.pub, boxes });
  }

  // ------------------------------------------------------------ un portafoglio

  async wallet(view, p, parts) {
    const id = `${view.code}:${p}`;
    const st = (await this.backend.stateOf(id)) ?? { round: -1 };
    const save = async () => {
      if (this.wallets.get(id)) await this.backend.save(id, this.wallets.get(id));
      await this.backend.setState(id, st);
    };
    const others = parts.filter((x) => x !== this.me);
    const T = view.arbiters.threshold;
    const reg = view.regs.get(p);
    if (!reg?.payout) return;

    // 1. creazione
    let w = this.wallets.get(id) ?? (st.round >= 0 ? await this.backend.open(id) : null);
    if (!w) {
      w = await this.backend.create(id);
      this.wallets.set(id, w);
      const msg = await w.prepare();
      st.round = 0;
      st.ready = false;
      await save();
      await this.send("esc", `kex:${p}:0:${this.me}`, { pub: { p, r: 0 }, msg }, others);
    }
    this.wallets.set(id, w);
    while (!st.ready) {
      const r = st.round;
      const got = new Map();
      for (const rec of this.recs(view, "esc", (x) => x.p === p && x.r === r && others.includes(x.pk))) {
        const o = this.opened(rec);
        if (o?.msg) got.set(rec.pk, o.msg);
      }
      if (got.size < others.length) {
        this.status.set(p, { phase: "setup", round: r });
        return;
      }
      const msgs = others.map((x) => got.get(x));
      let next;
      next = r === 0 ? await w.make(msgs, T) : await w.exchange(msgs);
      st.ready = await w.isReady();
      st.round = r + 1;
      await save();
      if (next) await this.send("esc", `kex:${p}:${r + 1}:${this.me}`, { pub: { p, r: r + 1 }, msg: next }, others);
      if (st.ready) {
        st.address = await w.address();
        await save();
        await this.publish({ type: "esc-addr", id: `addr:${p}`, p, address: st.address });
      }
    }

    // 2. deposito
    if (Date.now() - (this.synced.get(id) ?? 0) > SYNC_MS) {
      await w.sync();
      this.synced.set(id, Date.now());
      // Dopo una sincronizzazione basta salvare ogni tanto (il portafoglio di stagenet pesa decine di MB): al
      // peggio si rilegge qualche blocco. Le chiavi e le firme si salvano subito (save()).
      if (Date.now() - (this.savedAt.get(id) ?? 0) > SAVE_SYNC_MS) {
        await this.backend.save(id, w);
        this.savedAt.set(id, Date.now());
      }
    }
    const height = await w.height();
    const incoming = (await w.incoming()).filter((tx) => tx.confirmed && height - tx.height >= CONFIRMATIONS);
    const confirmed = incoming.reduce((a, tx) => a + BigInt(tx.amount), 0n);
    const bals = await w.balances();
    const balance = BigInt(bals.balance);
    const unlocked = BigInt(bals.unlocked);
    const isArb = this.me !== p;
    if (confirmed > 0n && st.depReported !== confirmed.toString()) {
      st.depReported = confirmed.toString();
      await save();
      await this.publish({ type: "esc-dep", id: `dep:${p}`, p, amount: confirmed.toString(), height });
    }
    this.status.set(p, { phase: confirmed >= view.entry ? "deposited" : "waiting", address: st.address, confirmed, balance, unlocked });
    if (confirmed === 0n) return;

    // Informazioni multifirma di una sessione: le mie (una volta) e quelle degli altri membri.
    const shareInfo = async (s, members) => {
      if (st[`info:${s}`]) return;
      const hex = await w.exportInfo();
      st[`info:${s}`] = true;
      await save();
      await this.send("esc-info", `info:${p}:${s}:${this.me}`, { pub: { p, s }, hex }, members.filter((x) => x !== this.me));
    };
    const infosOf = (s, from) => {
      const out = [];
      for (const rec of this.recs(view, "esc-info", (x) => x.p === p && x.s === s && from.includes(x.pk) && x.pk !== this.me)) {
        const o = this.opened(rec);
        if (o?.hex) out.push({ pk: rec.pk, hex: o.hex });
      }
      return out;
    };
    const importInfos = async (s, from) => {
      const list = infosOf(s, from);
      if (list.length) await w.importInfo(list.map((x) => x.hex));
      return list.length;
    };

    // Firme a catena: chain[0] crea e firma, gli altri firmano in ordine; plan: destinatari attesi.
    const chainStep = async (s, chain, plan, onDone) => {
      const k = chain.indexOf(this.me);
      if (k < 0) return;
      if (st[`signed:${s}`]) return;
      const need = new Set(chain.filter((x) => x !== this.me));
      if (k === 0) {
        if (unlocked < balance || unlocked === 0n) return; // monete non ancora spendibili
        if (infosOf(s, [...need]).length < need.size) return;
        await importInfos(s, parts);
        const destinations = plan(unlocked).map((d) => ({ address: d.address, amount: d.amount }));
        const hex = await w.createTx(destinations, feePayer(destinations));
        st[`signed:${s}`] = true;
        await save();
        return onDone(hex, 1, chain);
      }
      // Il mio turno: la transazione firmata da chi mi precede, indirizzata a me.
      const rec = this.recs(view, "esc-tx", (x) => x.p === p && x.s === s && x.to === this.me && x.pk === chain[k - 1]).sort((a, b) => b.at - a.at)[0];
      const o = rec && this.opened(rec);
      if (!o?.hex) return;
      await importInfos(s, parts);
      if (!(await this.checkTx(w, o.hex, plan(unlocked || balance)))) {
        this.log?.(`escrow ${p.slice(0, 8)} ${s}: the transaction does not match the plan, not signed`);
        st[`signed:${s}`] = "refused";
        await save();
        return;
      }
      const signed = await w.sign(o.hex);
      st[`signed:${s}`] = true;
      await save();
      return onDone(signed, k + 1, chain);
    };
    const passOn = async (s, hex, n, chain, last) => {
      if (n < chain.length) return this.publish({ type: "esc-tx", id: `tx:${p}:${s}:${this.me}`, p, s, to: chain[n], box: this.box(chain[n], { hex }) });
      return last(hex);
    };
    const done = (s) => this.recs(view, "esc-done", (x) => x.p === p && x.s === s).length > 0;

    // 3. rimborso pre-firmato
    const arbs = view.arbiters.list.map((a) => a.pk);
    if (!done("pay") && !done("ref")) {
      await shareInfo("pre", parts);
      const withInfo = arbs.filter((a) => a === this.me || infosOf("pre", [a]).length);
      const chain = withInfo.slice(0, T - 1);
      const own = reg.payout;
      if (isArb && chain.length === T - 1 && (this.me === chain[0] || chain.includes(this.me)) && infosOf("pre", [p]).length) {
        await chainStep("pre", chain, (bal) => refundPlan({ balance: bal, own }), async (hex, n) =>
          passOn("pre", hex, n, chain, async (final) => {
            st.preHex = final;
            await save();
            // All'organizzatore (e al giocatore se il rimborso serve già).
            const to = [view.host, ...(view.refund(p) ? [p] : [])].filter((x, i, a) => x && a.indexOf(x) === i && x !== this.me);
            await this.send("esc-pre", `pre:${p}`, { pub: { p }, hex: final }, to);
          })
        );
      }
    }
    // Rimborso: chi tiene il rimborso pre-firmato lo dà al giocatore quando serve.
    if (view.refund(p) && !done("ref") && !done("pay")) {
      const mine = st.preHex ?? this.recs(view, "esc-pre", (x) => x.p === p).map((r) => this.opened(r)?.hex).find(Boolean);
      if (this.me !== p && mine && !st.released) {
        st.released = true;
        await save();
        await this.publish({ type: "esc-rel", id: `rel:${p}`, p, to: p, box: this.box(p, { hex: mine }) });
      }
      if (this.me === p && !st.refunded) {
        const rel = this.recs(view, "esc-rel", (x) => x.p === p && x.to === p).map((r) => this.opened(r)?.hex).find(Boolean) ?? mine;
        if (rel) await importInfos("pre", parts);
        if (rel && (await this.checkTx(w, rel, refundPlan({ balance: unlocked || balance, own: reg.payout })))) {
          const txid = await w.submit(await w.sign(rel));
          st.refunded = true;
          await save();
          await this.publish({ type: "esc-done", id: `done:${p}:ref`, p, s: "ref", txid });
        }
      }
    }

    // 4. pagamento a torneo finito
    if (view.done && !view.refund(p) && view.players.includes(p) && !done("pay") && isArb) {
      const alive = arbs.filter((a) => view.stayed.has(a));
      if (alive.length >= T) {
        await shareInfo("pay", alive);
        const chain = alive.filter((a) => a === this.me || infosOf("pay", [a]).length).slice(0, T);
        if (chain.length === T) {
          const plan = (bal) =>
            payoutPlan({ balance: bal, entry: view.entry, split: view.split, feePct: view.feePct, places: view.places.map((x) => view.regs.get(x)?.payout).filter(Boolean), arbiters: alive.map((a) => view.arbAddr.get(a)).filter(Boolean), own: reg.payout });
          await chainStep("pay", chain, plan, async (hex, n) =>
            passOn("pay", hex, n, chain, async (final) => {
              const txid = await w.submit(final);
              await this.publish({ type: "esc-done", id: `done:${p}:pay`, p, s: "pay", txid });
            })
          );
        }
      }
    }
  }

  /**
   * La transazione da firmare manda le monete dove dice il piano: stessi destinatari e importi, tranne quello che
   * paga la commissione di rete (la destinazione più grande), che può avere al massimo MAX_FEE in meno.
   */
  async checkTx(w, hex, plan) {
    try {
      const dest = await w.describe(hex);
      const payer = plan[feePayer(plan)]?.address;
      const want = new Map(plan.map((d) => [d.address, BigInt(d.amount)]));
      if (dest.length !== want.size) return false;
      for (const d of dest) {
        const exp = want.get(d.address);
        const amt = BigInt(d.amount);
        if (exp == null || amt > exp) return false;
        if (exp - amt > (d.address === payer ? MAX_FEE : 0n)) return false;
        want.delete(d.address);
      }
      return want.size === 0;
    } catch (e) {
      this.log?.("check:", e?.message ?? e);
      return false;
    }
  }
}

// ---------------------------------------------------------------- dal torneo al motore

export const ARBITER_GONE_S = 10 * 60;

/**
 * Cosa serve al motore, dal torneo (net/tcg-tour.js: deriveTour) e dai suoi record. prize: { entry (XMR), split,
 * feePct }; places: ordine finale (tour/logic.js: placements). nowS: secondi.
 */
export function buildView({ code, tour, records, prize, places = [], nowS = Math.floor(Date.now() / 1000) }) {
  const arbiters = tour?.arbiters;
  if (!arbiters || !prize) return null;
  const T = arbiters.threshold;
  const arbs = arbiters.list.map((a) => a.pk);
  const entry = toAtomic(prize.entry);
  // Iscritti (anche chi si è tolto o è stato tolto: va rimborsato), con l'indirizzo per premi e rimborsi.
  const regs = new Map();
  for (const r of records.filter((x) => x.type === "reg" && x.pk && !arbs.includes(x.pk)).sort((a, b) => a.at - b.at)) if (typeof r.payout === "string" && r.payout.length > 90) regs.set(r.pk, { payout: r.payout });
  const escrowPlayers = [...regs.keys()];
  const aliveAt = (pk) => Math.max(0, ...records.filter((r) => r.type === "alive" && r.pk === pk).map((r) => r.created));
  const endAt = Math.max(0, ...records.filter((r) => r.type === "result" || r.type === "decide").map((r) => r.created));
  const done = !!tour.state?.done;
  const stayed = new Set(arbs.filter((a) => aliveAt(a) >= (done ? endAt : nowS) - ARBITER_GONE_S));
  // Annullato: dall'organizzatore, o da chiunque quando gli arbitri collegati non bastano più per firmare.
  const cancel = records.find((r) => r.type === "cancel" && (r.pk === tour.host || (arbs.includes(r.pk) && r.why === "arbiters")));
  const cancelled = !!cancel && !done;
  const players = tour.start ? tour.players : [];
  const refund = (p) => cancelled || (!!tour.start && !players.includes(p)) || (!tour.start && !tour.regs.has(p));
  // Deposito confermato: lo dicono almeno T arbitri.
  const depOk = (p) => records.filter((r) => r.type === "esc-dep" && r.p === p && arbs.includes(r.pk) && BigInt(r.amount ?? 0) >= entry).length >= T;
  const address = (p) => {
    const list = records.filter((r) => r.type === "esc-addr" && r.p === p).map((r) => r.address);
    return list.length === arbs.length + 1 && list.every((a) => a === list[0]) ? list[0] : null;
  };
  return {
    code,
    host: tour.host,
    arbiters,
    // Indirizzi degli arbitri per la fee (record esc-me, l'ultimo di ognuno).
    arbAddr: new Map(records.filter((r) => r.type === "esc-me" && arbs.includes(r.pk) && typeof r.address === "string").sort((a, b) => a.at - b.at).map((r) => [r.pk, r.address])),
    threshold: T,
    records,
    regs,
    escrowPlayers,
    entry,
    split: prize.split,
    feePct: prize.feePct,
    players,
    places: places.filter((p) => players.includes(p)),
    done,
    stayed,
    cancelled,
    arbitersShort: !done && arbs.filter((a) => aliveAt(a) >= nowS - ARBITER_GONE_S).length < T,
    refund,
    depOk,
    address,
  };
}
