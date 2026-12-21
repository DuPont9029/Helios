// Salvataggio automatico di una carta personalizzata aperta in un editor (ui/custom-cards.js, ui/script-editor.js).
// Si salva una copia della carta com'è in quel momento e si scrive solo se è cambiata: quello che si scrive durante un
// salvataggio non va perso, e guardare una carta non la rende "più recente" di quella modificata su un altro browser.
import { toast } from "./modal.js";
import { saveCustomCard, storedCustomCard, newCustomCode } from "../data/custom-cards.js";

/**
 * card: la carta aperta (si modifica sul posto, poi touch()). status(testo): cosa mostrare. Restituisce
 *  - touch(): la carta è cambiata, si salva tra poco;
 *  - flush(): salva subito quello che manca; false se non riesce (il motivo è già sullo schermo);
 *  - dirty(): ci sono modifiche da salvare;  - drop(): non si salva più (carta chiusa o cancellata).
 */
export function cardSaver(card, { status, onSaved = null, wait = 500 }) {
  let edits = 0;
  let saved = 0;
  let timer = 0;
  let dropped = false;
  let base = card.updated ?? 0; // versione da cui partono le modifiche
  let chain = Promise.resolve();

  const write = async () => {
    while (!dropped && saved < edits) {
      const n = edits;
      const snap = structuredClone(card);
      // Cambiata intanto altrove (backup del profilo, un'altra scheda): quella versione resta come carta a parte.
      const now = await storedCustomCard(snap.code);
      if (now && now.updated !== base) {
        const copy = await saveCustomCard({ ...now, code: newCustomCode(), name: `${now.name.slice(0, 44)} (other version)` });
        base = now.updated;
        toast(`"${now.name}" was also changed elsewhere: that version is kept as "${copy.name}"`, { kind: "error", ms: 7000 });
      }
      const out = await saveCustomCard(snap);
      base = card.updated = out.updated;
      saved = n;
    }
    if (dropped) return;
    status("Saved");
    onSaved?.();
  };
  const run = () => {
    clearTimeout(timer);
    return (chain = chain.catch(() => {}).then(write));
  };
  return {
    touch() {
      edits++;
      status("Saving…");
      clearTimeout(timer);
      timer = setTimeout(() => run().catch((e) => status(e.message)), wait);
    },
    async flush() {
      try {
        await run();
        return true;
      } catch (e) {
        status(e.message);
        toast(e.message, { kind: "error", ms: 6000 });
        return false;
      }
    },
    dirty: () => saved < edits,
    drop() {
      dropped = true;
      clearTimeout(timer);
    },
  };
}
