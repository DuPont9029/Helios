// Funzioni del client che si possono spegnere: il codice resta, l'interfaccia non le mostra.

// Coaching: chi guarda il duello di un amico ne segnala gli errori (scheda "Coach"), il report a fine partita con
// statistiche, duello rigiocato sul campo, giocate di prova e PDF (ui/coaching.js, ui/coach-review.js,
// duel/duel-stats.js). Spento finché non lo rivediamo: guardare i duelli degli amici resta. Con true tornano la
// scheda Coach dello spettatore, il pulsante del report a fine duello e i report nella pagina Amici.
export const COACHING = false;

// Card Tools (Training): Get any card, Super Poly, Deck Restrictions, Hand traps / Dominus (ui/card-tools/,
// data/card-text.js e vicini), la voce "Restrictions…" del deck builder e il proxy del meta nelle impostazioni.
// Nascosti finché non li riprendiamo: con true tornano tutti.
export const CARD_TOOLS = false;
