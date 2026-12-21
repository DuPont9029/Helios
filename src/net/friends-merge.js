// Lista amici sincronizzata tra i browser dello stesso profilo (net/social.js): unione di quella di questo browser con
// quelle trovate sui relay. Non vince l'elenco più recente per intero: un browser nuovo, o rimasto indietro, coprirebbe
// amici aggiunti altrove. Ogni amico resta se in almeno un elenco c'è e nessuno l'ha tolto dopo (removed, declined:
// { pk, at } in ms). Gli elenchi delle versioni prima non dicono chi è stato tolto: nel dubbio l'amico resta.
import { schnorr } from "@noble/secp256k1";
import { fromHex } from "./identity.js";

const HEX64 = /^[0-9a-f]{64}$/;
const MAX_GONE = 100;
export const MAX_REQUESTS = 30;

export const cleanName = (n) => String(n ?? "").replace(/\s+/g, " ").trim().slice(0, 40) || "Duelist";

/** Chiave segreta di presenza che si può usare davvero (64 cifre dentro la curva: non tutti zeri né tutti f), o null. */
export function presenceKeyOf(v) {
  if (typeof v !== "string" || !HEX64.test(v)) return null;
  try {
    schnorr.getPublicKey(fromHex(v));
    return v;
  } catch {
    return null;
  }
}

const cleanGone = (list) => (Array.isArray(list) ? list : []).filter((x) => HEX64.test(x?.pk ?? "") && Number.isFinite(x.at)).map((x) => ({ pk: x.pk, at: x.at }));

/** La parte sincronizzata, ripulita (localStorage di versioni vecchie o rovinato, copie sui relay). me: la propria chiave. */
export function cleanSynced(v, me) {
  const ok = (f) => HEX64.test(f?.pk ?? "") && f.pk !== me;
  return {
    updated: Number(v?.updated) || 0,
    presenceSk: presenceKeyOf(v?.presenceSk),
    presenceSkAt: Number(v?.presenceSkAt) || 0,
    friends: (Array.isArray(v?.friends) ? v.friends : []).filter(ok).map((f) => ({
      pk: f.pk, name: cleanName(f.name), status: f.status === "sent" ? "sent" : "friend", presence: presenceKeyOf(f.presence), presenceAt: Number(f.presenceAt) || 0, since: Number(f.since) || 0,
    })),
    requests: (Array.isArray(v?.requests) ? v.requests : []).filter(ok).map((f) => ({ pk: f.pk, name: cleanName(f.name), presence: presenceKeyOf(f.presence), at: Number(f.at) || 0 })),
    removed: cleanGone(v?.removed),
    declined: cleanGone(v?.declined),
  };
}

function lastOf(lists) {
  const by = new Map();
  for (const x of lists.flat()) by.set(x.pk, Math.max(by.get(x.pk) ?? 0, x.at));
  return by;
}
const goneList = (map) => [...map].map(([pk, at]) => ({ pk, at })).sort((a, b) => b.at - a.at || a.pk.localeCompare(b.pk)).slice(0, MAX_GONE);

/**
 * Unisce la lista di questo browser (local) con quelle dei relay (docs), tutte passate da cleanSynced. synced: questo
 * browser ha già letto almeno una volta quella dei relay (se no la sua chiave di presenza, appena creata, non la conosce
 * nessuno e vale quella dei relay). updated non lo decide: lo fa chi chiama.
 */
export function mergeSynced(local, docs, synced) {
  const all = [...docs].sort((a, b) => a.updated - b.updated);
  const at = synced ? all.findIndex((d) => d.updated > local.updated) : 0;
  all.splice(at < 0 ? all.length : at, 0, local); // dal più vecchio al più recente; mai letto: il nostro è il più vecchio
  const removed = lastOf(all.map((d) => d.removed));
  const declined = lastOf(all.map((d) => d.declined));
  const friends = new Map();
  const requests = new Map();
  let key = null;
  for (const d of all) {
    if (d.presenceSk && (!key || d.presenceSkAt >= key.at)) key = { sk: d.presenceSk, at: d.presenceSkAt };
    for (const f of d.friends) {
      if (removed.has(f.pk) && f.since <= removed.get(f.pk)) continue;
      const old = friends.get(f.pk);
      if (!old) {
        friends.set(f.pk, { ...f });
        continue;
      }
      if (f.presence && (!old.presence || f.presenceAt >= old.presenceAt)) Object.assign(old, { presence: f.presence, presenceAt: f.presenceAt });
      old.name = f.name;
      old.since = Math.max(old.since, f.since);
      if (f.status === "friend") old.status = "friend";
    }
    for (const r of d.requests) {
      if (declined.has(r.pk) && r.at * 1000 <= declined.get(r.pk)) continue;
      if (!requests.has(r.pk) || requests.get(r.pk).at < r.at) requests.set(r.pk, { ...r });
    }
  }
  const byPk = (a, b) => a.pk.localeCompare(b.pk);
  return {
    presenceSk: key?.sk ?? null,
    presenceSkAt: key?.at ?? 0,
    friends: [...friends.values()].sort((a, b) => a.since - b.since || byPk(a, b)),
    requests: [...requests.values()].filter((r) => friends.get(r.pk)?.status !== "friend").sort((a, b) => b.at - a.at || byPk(a, b)).slice(0, MAX_REQUESTS),
    removed: goneList(removed),
    declined: goneList(declined),
  };
}
