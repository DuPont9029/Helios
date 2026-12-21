// Markdown in stile GitHub (la parte che serve per delle note): titoli, grassetto, corsivo, barrato, codice in riga e
// a blocchi, link, elenchi (anche numerati e di attività "- [ ]"), citazioni, tabelle e righe orizzontali.
// Il testo viene sempre "escapato": niente HTML scritto a mano, i link solo http(s) e mailto.

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function inline(text) {
  // Il codice e i tag dei link già fatti escono dal testo (al loro posto \0numero\0) e tornano alla fine: le regole
  // dopo non li toccano. Se no un indirizzo dentro un altro (es. "https://a(https://b") chiuderebbe l'attributo href.
  const done = [];
  const keep = (html) => `\u0000${done.push(html) - 1}\u0000`;
  const open = (url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">`;
  let s = esc(text.replace(/\u0000/g, "")).replace(/`([^`]+)`/g, (_, c) => keep(`<code>${c}</code>`));
  s = s
    .replace(/!?\[([^\]]*)\]\(([^)\s\u0000]+)\)/g, (m, label, url) => (/^(https?:|mailto:)/i.test(url) ? `${keep(open(url))}${label}</a>` : m))
    .replace(/(^|[\s(])(https?:\/\/[^\s<)\u0000]+)/g, (_, pre, url) => `${pre}${keep(`${open(url)}${url}</a>`)}`)
    .replace(/\*\*(.+?)\*\*|__(.+?)__/g, (_, a, b) => `<strong>${a ?? b}</strong>`)
    .replace(/(^|[^*\w])\*(?!\s)(.+?)\*(?!\w)/g, "$1<em>$2</em>")
    .replace(/(^|[^_\w])_(?!\s)(.+?)_(?!\w)/g, "$1<em>$2</em>")
    .replace(/~~(.+?)~~/g, "<del>$1</del>");
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => done[i]);
}

const cells = (line) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

/** HTML (sicuro) da un testo Markdown. */
export function renderMarkdown(src) {
  const lines = String(src ?? "").replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    // blocco di codice
    const fence = line.match(/^\s*(```|~~~)/);
    if (fence) {
      const body = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++) body.push(lines[i]);
      i++;
      out.push(`<pre><code>${esc(body.join("\n"))}</code></pre>`);
      continue;
    }
    if (!line.trim()) { i++; continue; }
    const head = line.match(/^(#{1,6})\s+(.*?)\s*#*$/);
    if (head) { out.push(`<h${head[1].length}>${inline(head[2])}</h${head[1].length}>`); i++; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push("<hr>"); i++; continue; }
    // tabella: riga di intestazione e riga di separazione
    if (line.includes("|") && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[i + 1] ?? "")) {
      const headCells = cells(line);
      const rows = [];
      for (i += 2; i < lines.length && lines[i].includes("|") && lines[i].trim(); i++) rows.push(cells(lines[i]));
      out.push(`<table><thead><tr>${headCells.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`);
      continue;
    }
    if (/^\s*>/.test(line)) {
      const body = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) body.push(lines[i].replace(/^\s*>\s?/, ""));
      out.push(`<blockquote>${renderMarkdown(body.join("\n"))}</blockquote>`);
      continue;
    }
    const item = /^\s*([-*+]|\d+[.)])\s+(.*)$/;
    if (item.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const items = [];
      for (; i < lines.length && item.test(lines[i]); i++) {
        const text = lines[i].match(item)[2];
        const task = text.match(/^\[([ xX])\]\s+(.*)$/);
        items.push(task ? `<li class="md-task"><input type="checkbox" disabled${task[1] === " " ? "" : " checked"}> ${inline(task[2])}</li>` : `<li>${inline(text)}</li>`);
      }
      out.push(ordered ? `<ol>${items.join("")}</ol>` : `<ul>${items.join("")}</ul>`);
      continue;
    }
    // paragrafo: righe di seguito fino a una vuota o a un altro blocco
    const para = [];
    for (; i < lines.length && lines[i].trim() && !/^\s*(#{1,6}\s|```|~~~|>|([-*+]|\d+[.)])\s)/.test(lines[i]); i++) para.push(inline(lines[i]));
    if (!para.length) { out.push(`<p>${inline(lines[i])}</p>`); i++; continue; }
    out.push(`<p>${para.join("<br>")}</p>`);
  }
  return out.join("\n");
}
