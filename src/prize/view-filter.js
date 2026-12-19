// Vista di un giocatore nei duelli eseguiti dall'arbitro (tornei a premi): dal passo completo del motore (messaggi,
// richiesta, fotografia del campo) si toglie quello che il giocatore non deve sapere, come fa il server di EDOPro.
// Una carta si vede se è scoperta (campo, Extra Deck scoperto, banditi scoperti), nel Cimitero o tra i materiali,
// oppure è del giocatore e non è nel Deck; la mano dell'avversario solo se rivelata. Le richieste vanno solo a chi
// deve rispondere (nelle sue richieste vede anche le carte del proprio Deck, es. una ricerca).
import { MSG, LOC, POS, PROMPT_MSGS } from "../core/constants.js";

const FIELD = LOC.MZONE | LOC.SZONE;

/** La carta (controller, location, position, isPublic) è visibile al giocatore p? */
export function visibleTo(p, c, { prompt = false } = {}) {
  if (!c) return false;
  const loc = c.location ?? 0;
  const mine = c.controller === p;
  const faceup = c.position != null && (c.position & POS.FACEUP) !== 0;
  if (loc & (LOC.GRAVE | LOC.OVERLAY)) return true;
  if (loc & LOC.DECK) return prompt && mine;
  if (loc & LOC.HAND) return mine || !!c.isPublic;
  if (loc & (FIELD | LOC.REMOVED | LOC.EXTRA)) return mine || faceup;
  return mine;
}

// Posizione di una carta (controller, location, sequence) dalla fotografia completa: per le carte delle richieste
// che non la portano.
function positionOf(full, c) {
  const pl = full?.players?.[c.controller];
  if (!pl) return undefined;
  const list = c.location & LOC.MZONE ? pl.mzone : c.location & LOC.SZONE ? pl.szone : c.location & LOC.REMOVED ? pl.removed : c.location & LOC.EXTRA ? pl.extra : c.location & LOC.HAND ? pl.hand : null;
  const card = list?.[c.sequence];
  return card ? { position: card.position, isPublic: card.isPublic } : undefined;
}

// Codici delle carte nascoste a p in un oggetto qualsiasi (rete di sicurezza per i messaggi senza regola propria).
function scrub(p, v, full, prompt, depth = 0) {
  if (!v || typeof v !== "object" || depth > 6) return v;
  if (Array.isArray(v)) return v.map((x) => scrub(p, x, full, prompt, depth + 1));
  const out = {};
  for (const [k, x] of Object.entries(v)) out[k] = typeof x === "object" && x !== null && typeof x !== "bigint" ? scrub(p, x, full, prompt, depth + 1) : x;
  if ("code" in out && "controller" in out && "location" in out) {
    const c = out.position == null ? { ...out, ...positionOf(full, out) } : out;
    if (!visibleTo(p, c, { prompt })) out.code = 0;
  }
  return out;
}

/** Un messaggio del motore come lo vede p, o null (non gli arriva). full: fotografia completa dopo il passo. */
export function filterMessage(p, m, full) {
  const other = (q) => q !== p;
  switch (m.type) {
    case MSG.DRAW:
      return other(m.player) ? { ...m, drawn: m.drawn.map((d) => ((d.position & POS.FACEUP) !== 0 ? d : { ...d, code: 0 })) } : m;
    case MSG.MOVE: {
      // Il codice si vede se la carta arriva dove p la può vedere (o se era già scoperta e va nel Cimitero).
      const to = { ...m.to };
      return visibleTo(p, to) ? m : { ...m, card: 0 };
    }
    case MSG.SET:
      return other(m.controller) ? { ...m, code: 0 } : m;
    case MSG.SUMMONING:
    case MSG.SPSUMMONING:
      return other(m.controller) && (m.position & POS.FACEDOWN) ? { ...m, code: 0 } : m;
    case MSG.POS_CHANGE:
      return other(m.controller) && m.position & POS.FACEDOWN && m.prev_position & POS.FACEDOWN ? { ...m, code: 0 } : m;
    case MSG.SHUFFLE_HAND:
    case MSG.SHUFFLE_EXTRA:
      return other(m.player) ? { ...m, cards: m.cards.map(() => 0) } : m;
    case MSG.CONFIRM_CARDS:
      // Carte del Deck mostrate: solo a chi le guarda; le altre (es. una mano rivelata) a tutti.
      if (m.cards.some((c) => c.location & LOC.DECK) && other(m.player)) return null;
      return m;
    case MSG.CONFIRM_DECKTOP:
    case MSG.CONFIRM_EXTRATOP:
    case MSG.DECK_TOP:
      return m;
    case MSG.SWAP:
      return scrub(p, m, full, false);
    default:
      if (PROMPT_MSGS.has(m.type)) return m.player === p ? scrub(p, m, full, true) : null;
      return scrub(p, m, full, false);
  }
}

// Carta nascosta nella fotografia: resta il posto (e la posizione), niente codice né dati.
const hidden = (c) => (c ? { code: 0, position: c.position, hidden: true } : c);

/** Fotografia del campo come la vede p. */
export function filterSnapshot(p, s) {
  if (!s) return s;
  const players = s.players.map((pl, q) => {
    if (q === p) return pl;
    const loc = (location, list) => list.map((c) => (c && !visibleTo(p, { ...c, controller: q, location }) ? hidden(c) : c));
    return { ...pl, hand: loc(LOC.HAND, pl.hand), mzone: loc(LOC.MZONE, pl.mzone), szone: loc(LOC.SZONE, pl.szone), removed: loc(LOC.REMOVED, pl.removed), extra: loc(LOC.EXTRA, pl.extra) };
  });
  return { ...s, players };
}

/**
 * Passo del motore ({ messages, prompt, ended, snapshot }) come lo vede p: la richiesta solo se tocca a lui (waiting:
 * tocca all'avversario). Niente checksum né log degli script (dicono qualcosa delle carte nascoste).
 */
export function filterStep(p, step) {
  const full = step.snapshot;
  const messages = step.messages.map((m) => filterMessage(p, m, full)).filter(Boolean);
  const mine = step.prompt && step.prompt.player === p;
  return {
    messages,
    prompt: mine ? filterMessage(p, step.prompt, full) : null,
    waiting: !!step.prompt && !mine,
    ended: step.ended,
    snapshot: filterSnapshot(p, full),
  };
}
