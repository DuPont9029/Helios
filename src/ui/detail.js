// Pannello laterale con i dettagli di una carta (immagine grande + testo).
import { h, clear, icon } from "./dom.js";
import { cardFace, regionBadge } from "./card.js";
import { getCard, typeLine, statLine, setName } from "../data/db.js";
import { relatedCards } from "../data/related.js";
import { settings } from "../data/settings.js";
import { toast } from "./modal.js";
import { copyText } from "../net/clipboard.js";

const RELATED_MAX = 18;

// Frecce su/giù (e Pagina su/giù): scorrono il testo della carta mostrata, senza dover portare il mouse sul pannello.
const SCROLL_KEYS = { ArrowDown: 1, ArrowUp: -1, PageDown: 4, PageUp: -4 };
document.addEventListener("keydown", (e) => {
  const dir = SCROLL_KEYS[e.key];
  if (!dir || e.ctrlKey || e.metaKey || e.altKey) return;
  // Nei campi di testo su una riga (es. la ricerca) le frecce su/giù non servono: scorrono la carta.
  if (e.target.closest?.("textarea, select, [contenteditable], input:not([type=search], [type=text], :not([type]))")) return;
  const box = [...document.querySelectorAll(".detail-panel .detail-scroll")].find((x) => x.offsetParent);
  if (!box || box.scrollHeight <= box.clientHeight) return;
  e.preventDefault();
  box.scrollTop += dir * 48;
});

/**
 * @param opts { face(code) → l'immagine grande, se non è quella normale (es. con la rarità, in duello),
 *   actions(code) → nodi da mostrare sotto l'immagine (es. pulsanti "+ Main"),
 *   related: mostra le carte collegate (come in Master Duel), che si aprono cliccandole e si trascinano nel mazzo }
 */
export function createDetailPanel(opts = {}) {
  const el = h("aside.detail-panel", h("div.detail-empty", "Hover over a card to see its details"));
  let current = null;
  const panel = {
    el,
    show(code, extra = {}) {
      if (!code || code === current) return;
      const c = getCard(code);
      if (!c) return;
      current = code;
      const archetypes = c.setcodes.map(setName).filter(Boolean);
      const only = (nodes) => nodes.filter((n) => n instanceof Node);
      // Immagine e pulsanti restano fermi: scorre solo il testo.
      clear(el).append(
        ...only([
          h("div.detail-card", (opts.face ?? cardFace)(code)),
          opts.actions && h("div.detail-actions", opts.actions(code)),
          h(
            "div.detail-scroll",
            only([
              h("div.detail-name", c.name, regionBadge(code)),
              h("div.detail-type", typeLine(c)),
              statLine(c) && h("div.detail-stats", statLine(c)),
              extra.status && h("div.detail-status", extra.status),
              archetypes.length > 0 && h("div.detail-sets", archetypes.join(" · ")),
              h("div.detail-desc", c.desc),
              h("div.detail-code", `#${c.code}${c.source === 1 ? " · unofficial" : c.source === 2 ? " · pre-release" : ""}`,
                // testo della carta da incollare altrove (es. in una carta personalizzata): selezionabile o tutto con un clic
                h("button.detail-copy", { title: "Copy the name and text of this card", onclick: () => copyText(`${c.name}\n${c.desc}`).then((ok) => toast(ok ? "Card text copied" : "Could not copy", { kind: ok ? "info" : "error" })) }, icon("content_copy"), " Copy text")),
              opts.related && relatedSection(code, (x) => panel.show(x)),
            ])
          ),
        ])
      );
    },
    clear() {
      current = null;
    },
  };
  return panel;
}

/**
 * Carte collegate: quelle che la carta nomina, quelle che la nominano, i suoi archetipi. Chiuse di default (si
 * apre con un clic e resta aperta per le carte successive): le immagini si caricano solo quando servono.
 */
function relatedSection(code, open) {
  const r = relatedCards(code);
  const groups = [
    ["Mentions", r.mentions],
    ["Mentioned by", r.mentionedBy],
    ...r.archetypes.map((a) => [`"${a.name}"`, a.codes]),
  ].filter(([, codes]) => codes.length);
  const total = new Set(groups.flatMap(([, codes]) => codes)).size;
  if (!total) return null;
  const body = h("div.related-body");
  const paint = () => {
    clear(body);
    if (!settings.detailRelated) return;
    for (const [label, codes] of groups) {
      body.append(
        h("div.related-label", label, h("span.muted", ` ${codes.length}`)),
        h(
          "div.related-cards",
          codes.slice(0, RELATED_MAX).map((x) => {
            const t = h("button.related-card", { title: getCard(x)?.name ?? "", draggable: true, onclick: () => open(x) }, cardFace(x));
            // Trascinata nel mazzo (deck builder) si aggiunge come una carta della ricerca.
            t.addEventListener("dragstart", (e) => e.dataTransfer.setData("text/plain", JSON.stringify({ code: x })));
            return t;
          }),
          codes.length > RELATED_MAX ? h("span.related-more.muted.small", `+${codes.length - RELATED_MAX}`) : null
        )
      );
    }
  };
  const head = h(
    "button.related-head",
    {
      onclick: () => {
        settings.detailRelated = !settings.detailRelated;
        head.classList.toggle("open", !!settings.detailRelated);
        paint();
      },
    },
    icon("hub"),
    ` Related cards (${total})`,
    icon("expand_more")
  );
  head.classList.toggle("open", !!settings.detailRelated);
  paint();
  return h("div.detail-related", head, body);
}
