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
//      Se manca l'indirizzo di un premiato o di un arbitro non si paga nessuno finché non arriva (la sua parte non va
//      ad altri). L'ultima firma si salva prima dell'invio: se l'invio non riesce si rimanda sempre la stessa
//      transazione, mai una nuova.
//
// Annullamento e ultimo risultato (cancelled in buildView): vale quello che è successo prima, visto dagli arbitri.
//   - torneo non finito: annullato; i rimborsi escono dopo SETTLE_S, così un ultimo risultato già in viaggio arriva;
//   - torneo finito: l'annullamento conta solo se ha una data precedente all'ultimo risultato e se prima di quel
//     risultato l'aveva visto un arbitro diverso da chi annulla (record cancel-ack), oppure se gli arbitri rimasti non
//     bastano per firmare i premi. Così chi annulla non può scrivere una data vecchia dopo aver perso.
//   Un arbitro che ha visto l'annullamento non firma altri risultati, e anche i premi partono dopo SETTLE_S.
// Chi firma: la catena la sceglie chi crea la transazione (i primi arbitri di cui ha le informazioni) e viaggia con lei;
// gli altri firmano quella che ricevono anche se dai loro record ne avrebbero scelta un'altra, se no si aspetterebbero a
// vicenda. L'ordine è sempre quello del sorteggio e ognuno firma una volta sola per sessione, quindi una catena arriva
// sempre in fondo. Se non succede (un arbitro spento, o calcoli diversi perché mancavano record) dopo ROUND_S comincia
// una sessione di pagamento nuova ("pay:1", "pay:2"...) con informazioni nuove. Due transazioni complete non pagano due
// volte: spendono le stesse monete e la rete ne accetta una sola.
// Per ogni firma servono le informazioni multifirma (nonce) degli altri: ognuno le esporta di nuovo a ogni sessione,
// così un nonce non serve mai per due transazioni diverse.

export const CONFIRMATIONS = 1;
// Commissione di rete più alta accettata (la paga la destinazione più grande).
export const MAX_FEE = 10000000000n; // 0,01 XMR
const SYNC_MS = 20000;
const SAVE_SYNC_MS = 15 * 60 * 1000;
const RETRY_MS = 60 * 1000; // tra un invio non riuscito (o una transazione rifiutata) e il tentativo dopo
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
 * Un indirizzo che manca è un errore: la parte di qualcuno non passa mai a un altro.
 */
export function payoutPlan({ balance, entry, split, feePct, places, arbiters, own }) {
  if (!places.length || !own || [...split.map((_, i) => i).filter((i) => i < places.length).map((i) => places[i]), ...arbiters].some((a) => !a)) throw new Error("payout: an address is missing");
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

/** Sessione di pagamento del giro n ("pay" il primo). */
const paySession = (n) => (n ? `pay:${n}` : "pay");
const baseOf = (s) => s.split(":")[0];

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
    this.waitUntil = new Map(); // id + sessione → quando riprovare (ms)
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
        if (!view.refundNow(p) || p === this.me) continue;
        const done = view.closed(p);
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
      // Dopo una sincronizzazione basta salvare ogni tanto (un portafoglio può pesare decine di MB): al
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
      await this.send("esc-info", `info:${p}:${baseOf(s)}:${this.me}`, { pub: { p, s }, hex }, members.filter((x) => x !== this.me));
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

    // Al massimo un tentativo ogni RETRY_MS per sessione.
    const waiting = (s) => Date.now() < (this.waitUntil.get(`${id}:${s}`) ?? 0);
    const retryLater = (s) => this.waitUntil.set(`${id}:${s}`, Date.now() + RETRY_MS);

    // Firme a catena: chain[0] crea e firma, gli altri firmano in ordine; plan: destinatari attesi (size firme). Quello che ho
    // firmato resta salvato (hold) prima di consegnarlo: se la consegna non riesce si ripete con la stessa transazione.
    const chainStep = async (s, chain, size, plan, onDone) => {
      const hold = st[`hold:${s}`];
      if (hold) return onDone(hold.hex ?? st.preHex, hold.n, hold.chain);
      if (st[`signed:${s}`] === true || waiting(s)) return;
      const signedAs = async (hex, n, chain) => {
        st[`signed:${s}`] = true;
        if (baseOf(s) === "pay") st.paySigned = true;
        st[`hold:${s}`] = { hex, n, chain };
        await save();
        return onDone(hex, n, chain);
      };
      // Il mio turno: una transazione firmata da chi mi precede, indirizzata a me, con la catena scelta da chi l'ha creata.
      let refused = false;
      for (const rec of this.recs(view, "esc-tx", (x) => x.p === p && x.s === s && x.to === this.me).sort((a, b) => b.at - a.at || b.created - a.created || (a.pk < b.pk ? -1 : 1))) {
        const o = this.opened(rec);
        const c = Array.isArray(o?.chain) ? o.chain : chain; // le versioni di prima non la mandano
        const k = c.indexOf(this.me);
        const order = c.map((x) => arbs.indexOf(x));
        if (!o?.hex || c.length !== size || k < 1 || c[k - 1] !== rec.pk || order.some((x, i) => x < 0 || (i && x <= order[i - 1]))) continue;
        const others = c.filter((x) => x !== this.me);
        if (infosOf(s, others).length < others.length) continue; // non sono ancora arrivate qui
        await importInfos(s, parts);
        if (await this.checkTx(w, o.hex, plan(unlocked || balance))) return signedAs(await w.sign(o.hex), k + 1, c);
        refused = true;
      }
      if (refused) {
        this.log?.(`escrow ${p.slice(0, 8)} ${s}: the transaction does not match the plan, not signed`);
        // Non firmata, quindi nessun nonce usato: si ricontrolla più tardi (può mancare ancora un record).
        retryLater(s);
      }
      if (chain[0] === this.me && chain.length === size) {
        const need = new Set(chain.filter((x) => x !== this.me));
        if (unlocked < balance || unlocked === 0n) return; // monete non ancora spendibili
        if (infosOf(s, [...need]).length < need.size) return;
        await importInfos(s, parts);
        const destinations = plan(unlocked).map((d) => ({ address: d.address, amount: d.amount }));
        return signedAs(await w.createTx(destinations, feePayer(destinations)), 1, chain);
      }
    };
    const passOn = async (s, hex, n, chain, last) => {
      if (n < chain.length) return this.recs(view, "esc-tx", (x) => x.p === p && x.s === s && x.to === chain[n] && x.pk === this.me).length ? null : this.publish({ type: "esc-tx", id: `tx:${p}:${baseOf(s)}:${this.me}`, p, s, to: chain[n], box: this.box(chain[n], { hex, chain }) });
      return last(hex);
    };
    const done = (s) => view.closed(p, s);
    // Transazioni tenute per ripetere la consegna: non servono più quando la sessione è andata avanti.
    for (const s of Object.keys(st).filter((k) => /^hold:p/.test(k)).map((k) => k.slice(5))) {
      const hold = st[`hold:${s}`];
      const next = hold && hold.chain[hold.n]; // chi la doveva firmare dopo di me
      if (hold && (done("pay") || done("ref") || (next && this.recs(view, s === "pre" ? "esc-pre" : "esc-tx", (x) => x.p === p && x.pk === next && (s === "pre" || x.s === s)).length))) {
        delete st[`hold:${s}`];
        await this.backend.setState(id, st);
      }
    }
    /**
     * Invio alla rete della transazione completa di una sessione, già salvata: sempre la stessa, finché riesce. Se il
     * nodo ce l'ha già (l'invio era riuscito e si è persa la risposta) la accetta di nuovo. Se dice che le monete sono
     * già spese non si dichiara niente: le ha spese un'altra transazione, e chi l'ha mandata pubblica la fine.
     */
    const submitFinal = async (s, hex, key = s) => {
      if (!st[`txid:${s}`]) {
        if (waiting(`send:${key}`)) return;
        retryLater(`send:${key}`);
        try {
          st[`txid:${s}`] = await w.submit(hex);
        } catch (e) {
          this.log?.(`escrow ${p.slice(0, 8)} ${s}: not sent, the same transaction will be sent again:`, e?.message ?? e);
          return;
        }
        if (s === "ref") st.refunded = true;
        await save();
      }
      await this.publish({ type: "esc-done", id: `done:${p}:${s}`, p, s, txid: st[`txid:${s}`] });
    };

    // 3. rimborso pre-firmato
    const arbs = view.arbiters.list.map((a) => a.pk);
    // Iniziato il pagamento le mie informazioni di "pre" non valgono più (quelle nuove le hanno sostituite): non si firma.
    if (!st.payInfo && !done("pay") && !done("ref")) {
      await shareInfo("pre", parts);
      const withInfo = arbs.filter((a) => a === this.me || infosOf("pre", [a]).length);
      const chain = withInfo.slice(0, T - 1);
      const own = reg.payout;
      if (isArb && T > 1 && infosOf("pre", [p]).length) {
        await chainStep("pre", chain, T - 1, (bal) => refundPlan({ balance: bal, own }), async (hex, n, c) =>
          passOn("pre", hex, n, c, async (final) => {
            if (st.preHex !== final) {
              st.preHex = final;
              st["hold:pre"].hex = null; // è la stessa di preHex: una copia sola
              await save();
            }
            if (this.recs(view, "esc-pre", (x) => x.p === p && x.pk === this.me).length) return;
            // All'organizzatore (e al giocatore se il rimborso serve già).
            const to = [view.host, ...(view.refundNow(p) ? [p] : [])].filter((x, i, a) => x && a.indexOf(x) === i && x !== this.me);
            await this.send("esc-pre", `pre:${p}`, { pub: { p }, hex: final }, to);
          })
        );
      }
    }
    // Rimborso: chi tiene il rimborso pre-firmato lo dà al giocatore quando serve.
    if (view.refundNow(p) && !done("ref") && !done("pay")) {
      const mine = st.preHex ?? this.recs(view, "esc-pre", (x) => x.p === p).map((r) => this.opened(r)?.hex).find(Boolean);
      // Chi ha già firmato il pagamento non dà anche il rimborso (e viceversa, sotto).
      if (this.me !== p && mine && !st.released && !st.paySigned && st["signed:pay"] !== true) {
        st.released = true;
        await save();
        await this.publish({ type: "esc-rel", id: `rel:${p}`, p, to: p, box: this.box(p, { hex: mine }) });
      }
      if (this.me === p && st["hold:ref"]) await submitFinal("ref", st["hold:ref"].hex);
      else if (this.me === p && !st.refunded) {
        const rel = this.recs(view, "esc-rel", (x) => x.p === p && x.to === p).map((r) => this.opened(r)?.hex).find(Boolean) ?? mine;
        if (rel) await importInfos("pre", parts);
        if (rel && (await this.checkTx(w, rel, refundPlan({ balance: unlocked || balance, own: reg.payout })))) {
          st["hold:ref"] = { hex: await w.sign(rel) };
          await save();
          await submitFinal("ref", st["hold:ref"].hex);
        }
      }
    }

    // 4. pagamento a torneo finito
    if (view.payNow && !view.refund(p) && view.players.includes(p) && !done("pay") && !done("ref") && isArb && !st.released) {
      const alive = arbs.filter((a) => view.stayed.has(a));
      // Transazioni complete ma non ancora accettate dalla rete: sempre le stesse, anche mentre un altro giro ne prepara
      // una (la prima può essere arrivata senza che si sia avuta la risposta).
      for (const hex of st.finals ?? []) if (!st["txid:pay"]) await submitFinal("pay", hex, `pay:${hex.slice(0, 40)}:${hex.length}`);
      if (st["txid:pay"]) return submitFinal("pay");
      const s = paySession(view.payRound);
      // Giri vecchi: le loro informazioni non valgono più.
      for (const k of Object.keys(st)) if (/^(info|signed|hold):pay/.test(k) && k.slice(k.indexOf(":") + 1) !== s) delete st[k];
      if (view.missing.length && !st[`hold:${s}`]) this.log?.(`escrow ${p.slice(0, 8)} pay: waiting for the address of ${view.missing.map((x) => x.pk.slice(0, 8)).join(", ")}`);
      else if (alive.length >= T || st[`hold:${s}`]) {
        st.payInfo = true;
        await shareInfo(s, arbs);
        const chain = alive.filter((a) => a === this.me || infosOf(s, [a]).length).slice(0, T);
        const plan = (bal) =>
          payoutPlan({ balance: bal, entry: view.entry, split: view.split, feePct: view.feePct, places: view.places.map((x) => view.regs.get(x)?.payout), arbiters: view.feePct > 0 ? alive.map((a) => view.arbAddr.get(a)) : [], own: reg.payout });
        await chainStep(s, chain, T, plan, (hex, n, c) => passOn(s, hex, n, c, async (final) => {
          st.finals = [...(st.finals ?? []), final].slice(-3);
          delete st[`hold:${s}`]; // resta in finals
          await save();
          await submitFinal("pay", final, `pay:${final.slice(0, 40)}:${final.length}`);
        }));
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
// Dopo l'annullamento (rimborsi) o l'ultimo risultato (premi) si aspetta che arrivino a tutti gli ultimi record.
export const SETTLE_S = 10 * 60;
// Dopo quanto un pagamento non riuscito ricomincia con informazioni nuove (vedi il commento in cima).
export const ROUND_S = 30 * 60;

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
  const done = !!tour.state?.done;
  // Fine del torneo: l'ultimo risultato valido (non un record qualsiasi, che può mandare chiunque).
  const endAt = done ? tour.endAt ?? 0 : 0;
  // Arbitri rimasti fino alla fine: un "alive" vicino alla fine. Chi torna molto dopo non cambia i compensi, tranne
  // quando gli altri non bastano per firmare.
  const since = (done ? endAt : nowS) - ARBITER_GONE_S;
  const toEnd = arbs.filter((a) => aliveAt(a) >= since && (!done || aliveAt(a) <= endAt + ARBITER_GONE_S));
  const stayed = new Set(toEnd.length >= T ? toEnd : arbs.filter((a) => aliveAt(a) >= since));
  // Annullamento: la regola è nel commento in cima.
  const cancel = tour.cancel ?? null;
  const acks = cancel ? records.filter((r) => r.type === "cancel-ack" && arbs.includes(r.pk) && r.pk !== cancel.pk && r.of === cancel.pk).map((r) => r.created) : [];
  const cancelled = !!cancel && (!done || (cancel.created < endAt && (acks.some((at) => at <= endAt) || toEnd.length < T)));
  const players = tour.start ? tour.players : [];
  const refund = (p) => cancelled || (!!tour.start && !players.includes(p)) || (!tour.start && !tour.regs.has(p));
  // I rimborsi di un torneo già partito aspettano SETTLE_S dopo l'annullamento (e dopo che un arbitro l'ha visto).
  const refundNow = (p) => refund(p) && (!tour.start || !players.includes(p) || nowS >= Math.max(cancel.created, acks.length ? Math.min(...acks) : 0) + SETTLE_S);
  // Deposito già pagato ("pay", lo dice un arbitro) o rimborsato ("ref", lo dice il giocatore); senza s: uno dei due.
  const closed = (p, s = null) => records.some((r) => r.type === "esc-done" && r.p === p && (!s || r.s === s) && (r.s === "pay" ? arbs.includes(r.pk) : r.pk === p));
  // Indirizzi degli arbitri per la fee (record esc-me, l'ultimo di ognuno).
  const arbAddr = new Map(records.filter((r) => r.type === "esc-me" && arbs.includes(r.pk) && typeof r.address === "string" && r.address).sort((a, b) => a.at - b.at).map((r) => [r.pk, r.address]));
  const ranked = places.filter((p) => players.includes(p));
  // Chi deve ricevere e non ha un indirizzo: finché manca non si paga nessuno.
  const missing = done
    ? [
        ...ranked.slice(0, prize.split.length).filter((p) => !regs.has(p)).map((pk) => ({ pk, arbiter: false })),
        ...(prize.feePct > 0 ? arbs.filter((a) => stayed.has(a) && !arbAddr.has(a)).map((pk) => ({ pk, arbiter: true })) : []),
      ]
    : [];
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
    arbAddr,
    missing,
    threshold: T,
    records,
    regs,
    escrowPlayers,
    entry,
    split: prize.split,
    feePct: prize.feePct,
    players,
    places: ranked,
    done,
    payNow: done && !cancelled && nowS >= endAt + SETTLE_S,
    payRound: done ? Math.max(0, Math.floor((nowS - endAt - SETTLE_S) / ROUND_S)) : 0,
    stayed,
    cancelled,
    cancelLate: !!cancel && !cancelled,
    arbitersShort: !done && arbs.filter((a) => aliveAt(a) >= nowS - ARBITER_GONE_S).length < T,
    refund,
    refundNow,
    closed,
    depOk,
    address,
  };
}
