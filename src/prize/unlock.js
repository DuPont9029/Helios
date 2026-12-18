// Tornei a premi (Monero): opzione nascosta. Si sblocca scrivendo la parola giusta in una casella di testo delle
// impostazioni, tranne il nome del duellante, le password e lo username (sono pubblici o segreti per altro: la parola
// finirebbe sui relay o sulla blockchain). La parola si toglie dalla casella prima che la casella la salvi, così non
// finisce nemmeno nel profilo pubblico (es. "About you"). Lo sblocco vale solo per questo browser.
// Non è una protezione: il codice è pubblico. I soldi li proteggono le multifirme e gli arbitri.
const WORD = "DuPont9029";
const KEY = "ygoweb.enigma";

export const prizeUnlocked = () => {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
};

/** Toglie lo sblocco (dalle impostazioni a premi). */
export function lockPrize() {
  localStorage.removeItem(KEY);
}

/**
 * Ascolta le caselle di testo dentro root (le impostazioni). Le caselle con data-no-unlock, le password e quelle in
 * sola lettura non contano. Alla parola giusta: la toglie dalla casella, sblocca e chiama onUnlock().
 */
export function watchUnlock(root, onUnlock) {
  const check = (e) => {
    const el = e.target;
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return;
    if (el instanceof HTMLInputElement && !["text", "search", "url", ""].includes(el.type)) return;
    if (el.readOnly || el.closest("[data-no-unlock]")) return;
    if (!el.value.includes(WORD)) return;
    // Fase di cattura: la casella non ha ancora salvato il valore; lo salva senza la parola.
    el.value = el.value.split(WORD).join("");
    if (prizeUnlocked()) return;
    try {
      localStorage.setItem(KEY, "1");
    } catch {
      return;
    }
    onUnlock?.();
  };
  root.addEventListener("input", check, true);
  root.addEventListener("change", check, true);
}
