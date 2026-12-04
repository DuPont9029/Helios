// Carte sul campo in uno stato di partenza (Combo Trainer, Vs CPU e Test Duel): zona, posizione e materiali Xyz.
// Una carta sul campo è { code, zone, pos, mats? }: zone "m0".."m6" (m5/m6 = Zone Mostri Extra), "s0".."s4", "f";
// pos "atk" (scoperta, in Attacco per i mostri), "def" (mostro scoperto in Difesa), "set" (coperta).
import { getCard } from "../data/db.js";
import { TYPE, LOC, POS } from "../core/constants.js";

export const ZONES = [
  ...[0, 1, 2, 3, 4].map((i) => [`m${i}`, `Main Monster Zone ${i + 1}`]),
  ["m5", "Extra Monster Zone (left)"],
  ["m6", "Extra Monster Zone (right)"],
  ...[0, 1, 2, 3, 4].map((i) => [`s${i}`, `Spell & Trap Zone ${i + 1}${i === 0 ? " / left Pendulum Zone" : i === 4 ? " / right Pendulum Zone" : ""}`]),
  ["f", "Field Zone"],
];
export const POSITIONS = [["atk", "Face-up Attack / face-up"], ["def", "Face-up Defense"], ["set", "Face-down (Set)"]];
const ZONE_IDS = new Set(ZONES.map(([z]) => z));
const POS_IDS = new Set(POSITIONS.map(([p]) => p));

const type = (code) => getCard(code)?.type ?? 0;
export const isMonster = (code) => (type(code) & TYPE.MONSTER) !== 0;
export const isFieldSpell = (code) => (type(code) & TYPE.FIELD) !== 0;
export const isPendulum = (code) => (type(code) & TYPE.PENDULUM) !== 0;
export const isXyz = (code) => (type(code) & TYPE.XYZ) !== 0;

/** Zona più adatta libera per una carta (mostri nelle zone mostri, magie di terreno nella Field Zone...). */
export function freeZone(list, code) {
  const taken = new Set(list.map((x) => x.zone));
  const pref = isFieldSpell(code) ? ["f"] : isMonster(code) ? ["m2", "m1", "m3", "m0", "m4", "m5", "m6"] : ["s2", "s1", "s3", "s0", "s4"];
  return pref.find((z) => !taken.has(z)) ?? ZONES.map(([z]) => z).find((z) => !taken.has(z)) ?? null;
}

/**
 * Carte sul campo dopo una scelta nel deck builder: quelle che c'erano tengono zona, posizione e materiali, le nuove
 * vanno in una zona libera. Restituisce { field, dropped } (dropped = carte rimaste fuori: zone tutte occupate).
 */
export function fieldFrom(old, codes) {
  const left = [...old];
  const field = [];
  const fresh = [];
  for (const code of codes) {
    const i = left.findIndex((x) => x.code === code);
    if (i >= 0) field.push(left.splice(i, 1)[0]);
    else fresh.push(code);
  }
  let dropped = 0;
  for (const code of fresh) {
    const zone = freeZone(field, code);
    if (!zone) dropped++;
    else field.push({ code, zone, pos: isMonster(code) || isFieldSpell(code) ? "atk" : "set" });
  }
  return { field, dropped };
}

/** Carte sul campo lette da dati salvati (anche il formato vecchio: solo i codici, zone scelte in automatico). */
export function cleanField(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const x of list) {
    const code = typeof x === "number" ? x : x?.code;
    if (!Number.isInteger(code) || code <= 0) continue;
    const zone = ZONE_IDS.has(x?.zone) && !out.some((y) => y.zone === x.zone) ? x.zone : freeZone(out, code);
    if (!zone) continue;
    const item = { code, zone, pos: POS_IDS.has(x?.pos) ? x.pos : isMonster(code) || isFieldSpell(code) ? "atk" : "set" };
    const mats = Array.isArray(x?.mats) ? x.mats.filter((c) => Number.isInteger(c) && c > 0) : [];
    if (mats.length) item.mats = mats;
    out.push(item);
  }
  return out;
}

/** Carte del campo per il motore (vedi DuelEngine.start, cfg.place), materiali Xyz compresi. */
export function placeField(player, field) {
  const out = [];
  for (const x of field ?? []) {
    // Mostro Pendulum scoperto nella prima o nell'ultima zona Magie/Trappole: è una scala (zona Pendulum).
    if ((x.zone === "s0" || x.zone === "s4") && x.pos !== "set" && isPendulum(x.code)) {
      out.push({ player, code: x.code, location: LOC.PZONE, sequence: x.zone === "s0" ? 0 : 1 });
      continue;
    }
    const location = x.zone[0] === "m" ? LOC.MZONE : LOC.SZONE;
    const sequence = x.zone === "f" ? 5 : +x.zone.slice(1);
    const monster = location === LOC.MZONE;
    const position = x.pos === "set" ? (monster ? POS.FACEDOWN_DEFENSE : POS.FACEDOWN) : x.pos === "def" && monster ? POS.FACEUP_DEFENSE : POS.FACEUP_ATTACK;
    out.push({ player, code: x.code, location, sequence, position });
    // materiali Xyz: sotto il mostro in quella zona (vedi DuelEngine.start)
    if (monster) for (const code of x.mats ?? []) out.push({ player, code, location: LOC.OVERLAY, sequence });
  }
  return out;
}
