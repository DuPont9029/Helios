// Il giocatore in una partita eseguita dall'arbitro (tornei a premi): per ogni duello l'accordo con l'arbitro, la
// solita schermata del duello con il motore remoto (arbiter-duel.js), poi il Side Deck. A fine partita arrivano
// dall'arbitro i replay di tutti i duelli e la sua parte di ogni seed: si controlla che corrisponda all'impegno
// preso prima del duello e i replay restano tra i replay.
import { h, clear } from "../ui/dom.js";
import { openModal, alertModal } from "../ui/modal.js";
import { openSideEditor } from "../ui/editor.js";
import { settings } from "../data/settings.js";
import { validSleeve } from "../data/sleeve.js";
import { pendulumIcons } from "../data/pendulum.js";
import { moaiConfig } from "../data/moai.js";
import { saveReplay } from "../data/replays.js";
import { customCardsForSending, getCustomCard } from "../data/custom-cards.js";
import { DuelSession } from "../duel/session.js";
import { newSeries } from "../duel/series.js";
import { deckList, sideErrors } from "../net/tcg-tour.js";
import { ArbLink, RemoteEngine, joinArbiter, checkSeed, commitOf, dec } from "./arbiter-duel.js";

const WHY = {
  time: (won) => (won ? "Your opponent ran out of time" : "You ran out of time"),
  surrender: (won) => (won ? "Your opponent surrendered" : "You surrendered"),
  left: (won) => (won ? "Your opponent left the Match" : "You left the Match"),
  away: (won) => (won ? "Your opponent did not come back in time" : "You were disconnected for too long"),
  noshow: (won) => (won ? "Your opponent did not show up" : "You did not show up"),
  round: () => "The round time is over",
  match: (won) => (won ? "You won the Match with a card effect" : "Your opponent won the Match with a card effect"),
};

// Impegni dell'arbitro presi prima di ogni duello (impegno → parti dei giocatori): restano nel browser, così il
// controllo vale anche se si torna nella partita con "Play the Match" o con un altro arbitro.
const PROOFS_KEY = "helios.prize.seedProofs";
const loadProofs = () => {
  try {
    return JSON.parse(localStorage.getItem(PROOFS_KEY) ?? "{}") ?? {};
  } catch {
    return {};
  }
};
function saveProof(p) {
  const all = loadProofs();
  all[p.commit] = { rands: p.rands, at: Date.now() };
  const keep = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, 300);
  localStorage.setItem(PROOFS_KEY, JSON.stringify(Object.fromEntries(keep)));
}

/** Carte personalizzate del replay, con l'artwork che ho (mie o ricevute), se ci sta. */
function replayCards(list) {
  const cards = (Array.isArray(list) ? list : []).map((c) => {
    const have = getCustomCard(c?.code);
    return have?.art && have.script === c.script ? { ...c, art: have.art } : c;
  });
  return JSON.stringify(cards).length <= 250_000 ? cards : cards.map((c) => ({ ...c, art: null }));
}

const matchTitle = (m) => (m.won ? "Match won" : m.score && m.score[0] === m.score[1] ? "Match drawn" : "Match lost");

/**
 * Fine della partita: controllo del seed di ogni duello (la parte dell'arbitro deve corrispondere a un impegno
 * preso prima del duello, e il seed del replay deve venire da lì) e replay. Se un seed non torna lo si dice:
 * l'arbitro potrebbe aver scelto il suo dopo aver visto le parti dei giocatori.
 */
export async function closeMatch(m, bestOf) {
  const games = Array.isArray(m?.games) ? m.games : [];
  const proofs = loadProofs();
  const bad = [];
  for (const [k, g] of games.entries()) {
    let duel;
    try {
      duel = dec(g.replay.duel);
    } catch {
      continue;
    }
    const proof = typeof g.rand === "string" ? proofs[await commitOf(g.rand)] : null;
    if (!(await checkSeed(proof && { commit: await commitOf(g.rand), rands: proof.rands }, g.rand, duel))) bad.push(k + 1);
    try {
      const winner = g.winner === 0 || g.winner === 1 ? g.winner : null;
      saveReplay({ custom: replayCards(g.replay.custom), mode: "Prize", names: g.replay.names, me: g.me, duel, history: g.replay.history.map(dec), winner, result: winner === g.me ? "Victory" : winner == null ? "Draw" : "Defeat", game: bestOf > 1 ? k + 1 : undefined });
    } catch (e) {
      console.warn("replay not saved", e);
    }
  }
  if (bad.length) await alertModal("Seed check failed", `The arbiter's part of the seed of Game ${bad.join(", ")} does not match the commitment it made before the Duel: the arbiter may have cheated. The replays are saved: keep them as proof.`);
}

const chooseFirst = () =>
  openModal({
    title: "You won the coin toss!",
    dismissable: false,
    body: [h("p", "Do you want to go first or second?")],
    actions: [
      { label: "Go second", value: false },
      { label: "Go first", value: true, primary: true },
    ],
  }).result;

/**
 * link: collegamento con l'arbitro. opts: { list (decklist registrata), salt, name, options (regole del torneo),
 * onDone(esito) } (esito: { score: [mie, sue], won } a partita finita, null se il collegamento si è perso).
 */
export async function playPrizeMatch(app, link, opts) {
  const al = new ArbLink(link);
  const o = opts.options ?? {};
  const series = newSeries(o.bestOf ?? 1);
  let deck = { main: [...opts.list.main], extra: [...opts.list.extra], side: [...opts.list.side] };
  // Le mie carte personalizzate, per l'arbitro (che le carica nel motore): se le regole le permettono.
  const custom = o.allowUnofficial ? await customCardsForSending([...opts.list.main, ...opts.list.extra, ...opts.list.side], 250_000).catch(() => []) : [];
  const finish = async (res, m) => {
    al.close();
    if (m) await closeMatch(m, series.bestOf);
    opts.onDone?.(res);
  };
  for (;;) {
    let start;
    try {
      start = await joinArbiter(al, { name: opts.name ?? settings.name, deck, list: opts.list, salt: opts.salt, custom, sleeve: validSleeve(settings.sleeve), pendulum: pendulumIcons(), moai: moaiConfig(), chooseFirst });
    } catch (e) {
      await alertModal("Match interrupted", al.closed ? "The connection to the arbiter was lost. Press Play the Match again to come back." : e.message);
      return finish(null);
    }
    // Partita finita senza giocare (assenza o resa dell'avversario).
    if (start.t === "end") {
      await alertModal(matchTitle(start), `${start.score?.join("–") ?? ""} · ${WHY[start.why]?.(start.won) ?? ""}`);
      return finish({ score: start.score, won: start.won }, start);
    }
    if (start.proof) saveProof(start.proof);
    // Punteggio dell'arbitro (conta anche per chi torna a partita iniziata).
    if (start.score) {
      series.wins = [...start.score];
      series.game = start.game ?? series.game;
    }
    const end = await playGame(app, al, start, series);
    if (!end) return finish(null);
    if (end.over) return finish({ score: end.score, won: end.score[0] > end.score[1] }, end);
    // Side Deck per il duello dopo (dalla decklist registrata). Arrendersi da qui perde la partita.
    const side = openSideEditor(deck, { banlist: o.banlist, allowUnofficial: o.allowUnofficial, pointCap: o.pointCap, game: series.game, check: (x) => sideErrors(x, deckList(opts.list)) });
    const stop = new AbortController();
    const d = await Promise.race([side, al.nextAny(["end"], 60 * 60 * 1000, stop.signal).then((m) => ({ ended: m }), () => (stop.signal.aborted ? null : { ended: null }))]);
    stop.abort();
    if (d?.ended !== undefined) {
      side.close?.(null);
      const m = d.ended;
      if (!m) return finish(null);
      await alertModal(matchTitle(m), `${m.score?.join("–") ?? ""} · ${WHY[m.why]?.(m.won) ?? ""}`);
      return finish({ score: m.score, won: m.won }, m);
    }
    if (d?.surrendered) {
      al.send({ t: "a-concede" });
      // La fine dell'arbitro porta i replay dei duelli giocati.
      const m = await al.next("end", 15000).catch(() => null);
      return finish({ score: [series.wins[0], Math.ceil(series.bestOf / 2)], won: false }, m);
    }
    deck = d ?? deck;
  }
}

/** Un duello: risolve con il messaggio "end" dell'arbitro quando si esce dalla schermata (null se è caduto). */
function playGame(app, al, start, series) {
  return new Promise((resolve) => {
    const engine = new RemoteEngine(al, start.id);
    const me = start.me;
    let end = null;
    const empty = { main: [], extra: [] };
    const session = new DuelSession({
      controllers: me === 0 ? ["local", "remote"] : ["remote", "local"],
      me,
      names: start.names,
      // Il motore è dall'arbitro: qui niente mazzi né seed (arrivano coi replay a fine partita).
      duel: { ...start.duel, seed: ["1", "0", "0", "0"], decks: [empty, empty] },
      timer: start.timer,
      sleeves: start.sleeves?.map(validSleeve),
      pendulums: start.pendulums,
      moais: start.moais,
      match: series.bestOf > 1 ? series : null,
      mux: al,
      arbiter: true,
      engine,
      noReplay: true,
      onExit: async () => {
        app.home?.();
        // Uscita prima che arrivi la fine firmata dall'arbitro (arriva subito dopo l'ultimo passo): la si aspetta.
        if (!end && !al.closed) {
          const m = await al.next("end", 20000).catch(() => null);
          if (m?.id === start.id) engine.onEnd(m);
        }
        resolve(end);
      },
    });
    engine.onEnd = (m) => {
      end = m;
      const text = WHY[m.why]?.(m.winner === me);
      if (!session.over && text) session.finish({ winner: m.winner, text });
      // Il punteggio della partita è quello dell'arbitro.
      if (m.score) {
        series.wins = [...m.score];
        series.over = !!m.over;
      }
    };
    app.current = session;
    session.start(clear(app.root));
  });
}
