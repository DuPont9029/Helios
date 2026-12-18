// Servizio degli arbitri: per ogni torneo che arbitro, finché Helios è aperto, ogni due minuti un record "alive" nel
// torneo (sostituibile: resta l'ultimo). Alla fine del torneo i giocatori guardano l'ultimo "alive" di ogni arbitro:
// chi c'era fino alla fine (5 minuti di margine) è rimasto, gli altri se ne sono andati (recensioni, arbiters.js).
import { tourKeys, deriveTour, isTourHost } from "../net/tcg-tour.js";
import { publishRecord, fetchRecords } from "../net/tournament-store.js";
import { identity } from "../net/identity.js";
import { prizeUnlocked } from "./unlock.js";
import { publishReviews } from "./arbiters.js";

const KEY = "ygoweb.arbDuty";
const REVIEWED = "ygoweb.arbReviewed";
const EVERY_MS = 2 * 60 * 1000;
export const ALIVE_GRACE_S = 5 * 60;
const MAX_AGE_MS = 7 * 24 * 3600 * 1000;
const ANYONE = { has: () => true };

const load = (k) => {
  try {
    const v = JSON.parse(localStorage.getItem(k) || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};
const save = (k, v) => localStorage.setItem(k, JSON.stringify(v.slice(-200)));

let timer = 0;

/** Comincia ad arbitrare il torneo code (dopo aver accettato l'invito). */
export function addDuty(code) {
  save(KEY, [...load(KEY).filter((d) => d.code !== code), { code, at: Date.now() }]);
  startDuty();
  beat({ code });
}

export const myDuties = () => load(KEY).map((d) => d.code);

async function beat(d) {
  const keys = await tourKeys(d.code);
  const recs = await fetchRecords(keys, ANYONE);
  let host = null;
  for (const pk of new Set(recs.filter((r) => r.type === "info").map((r) => r.pk))) if (await isTourHost(d.code, pk)) host = pk;
  const t = host ? deriveTour(recs, d.code, host) : null;
  const me = identity().pk;
  // Non sono (più) tra gli arbitri, o il torneo è finito: il servizio finisce.
  const listed = t?.arbiters?.list.some((a) => a.pk === me);
  const stale = Date.now() - d.at > 15 * 60 * 1000;
  if (t?.state?.done || (t?.arbiters && !listed) || (!t?.arbiters && stale)) {
    if (t?.state?.done && listed) await publishRecord(keys, { type: "alive", id: "me" });
    save(KEY, load(KEY).filter((x) => x.code !== d.code));
    return;
  }
  await publishRecord(keys, { type: "alive", id: "me" });
}

/** All'avvio (se sbloccato): riprende i tornei da arbitrare. */
export function startDuty() {
  if (timer || !prizeUnlocked()) return;
  const run = () => {
    const list = load(KEY).filter((d) => Date.now() - d.at < MAX_AGE_MS);
    save(KEY, list);
    if (!list.length) {
      clearInterval(timer);
      timer = 0;
      return;
    }
    for (const d of list) beat(d).catch(() => {});
  };
  timer = setInterval(run, EVERY_MS);
  run();
}

/**
 * Torneo a premi finito e io giocatore: recensioni degli arbitri (una volta sola). t: il torneo (deriveTour),
 * records: i suoi record.
 */
export async function reviewArbiters(code, t, records) {
  const me = identity().pk;
  if (!t?.state?.done || !t.arbiters || !t.players.includes(me) || load(REVIEWED).includes(code)) return;
  save(REVIEWED, [...load(REVIEWED), code]);
  const endAt = Math.max(0, ...records.filter((r) => r.type === "result" || r.type === "decide").map((r) => r.created));
  const aliveAt = (pk) => Math.max(0, ...records.filter((r) => r.type === "alive" && r.pk === pk).map((r) => r.created));
  await publishReviews(code, t.arbiters.list.map((a) => ({ arbiter: a.pk, stayed: aliveAt(a.pk) >= endAt - ALIVE_GRACE_S })));
}
