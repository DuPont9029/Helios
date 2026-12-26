// Questo browser aveva già usato Helios prima di questo avvio? Si guarda PRIMA che il profilo e le impostazioni nascano:
// per questo lo importano i moduli che scrivono quelle chiavi (settings.js, identity.js, deck.js). Importarlo solo in
// main.js non basta: nel build del sito i moduli sono divisi in più file e gli altri possono partire prima.
// Niente import qui dentro.
export const returning = (() => {
  try {
    return ["ygoweb.settings", "ygoweb.identity", "ygoweb.decks"].some((k) => localStorage.getItem(k) !== null);
  } catch {
    return false; // storage non disponibile: come un browser nuovo
  }
})();
