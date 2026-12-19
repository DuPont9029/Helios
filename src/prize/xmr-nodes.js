// Nodi Monero dei tornei a premi. Chi ne mette uno nelle impostazioni usa solo quello (più privato); gli altri usano
// un nodo pubblico che permette le richieste dal browser (CORS), scelto a caso da questo elenco e cambiato se non
// risponde. Elenco preso da monero.fail (web_compatible) e provato dal browser (sincronizzazione di un portafoglio).
import { settings } from "../data/settings.js";

export const XMR_NODES = [
  "https://xmr-node.cakewallet.com:18081",
  "https://node.monerosafe.com",
  "https://rpc.monerosafe.com",
  "https://xmr.cryptostorm.is",
  "https://node.mon3ro.com",
  "https://xmr.support:18089",
  "https://monero.econanon.com",
  "https://mainnet.xmr.kernal.eu:18089",
  "https://xmr.ducks.party",
  "https://xmr.surveillance.monster",
  "https://connect.xmr-node.org",
  "https://monero.konku.rs:18089",
  "https://xmr.visnova.pl",
  "https://xmr.unshakled.net",
  "https://node.xmr.surf",
  "https://kuk.fan",
];

/** Nodo delle impostazioni ("" = nodi pubblici). */
export const ownNode = () => String(settings.xmrPrizeNode ?? "").trim();

let current = "";
const failed = new Set();

/** Un nodo risponde ed è sincronizzato? */
async function healthy(url) {
  try {
    const r = await fetch(`${url.replace(/\/$/, "")}/json_rpc`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: "0", method: "get_info" }),
      signal: AbortSignal.timeout(8000),
    });
    const info = (await r.json())?.result;
    return !!info?.height && info.synchronized !== false && info.offline !== true;
  } catch {
    return false;
  }
}

/** Nodo da usare: quello delle impostazioni, o un nodo pubblico che risponde (a caso, saltando quelli falliti). */
export async function pickNode() {
  const own = ownNode();
  if (own) return (current = own);
  if (current && !failed.has(current)) return current;
  let list = XMR_NODES.filter((u) => !failed.has(u));
  if (!list.length) {
    failed.clear();
    list = [...XMR_NODES];
  }
  list.sort(() => Math.random() - 0.5);
  for (const u of list) {
    if (await healthy(u)) return (current = u);
    failed.add(u);
  }
  throw new Error("No Monero node answers: check the connection, or set a node in Settings → Prize tournaments");
}

/** Il nodo attuale non risponde: si passa a un altro (con un nodo proprio resta quello). */
export async function nextNode() {
  if (!ownNode() && current) failed.add(current);
  current = "";
  return pickNode();
}

/** URL del nodo per chiamate dirette (già scelto da pickNode). */
export const nodeUrl = () => current || ownNode();
