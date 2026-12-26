// Identità del giocatore (classifica ELO, amici, inviti): una chiave Nostr (schnorr secp256k1) creata nel
// browser, senza account né password. La chiave pubblica è il "nome" del giocatore; quella segreta firma i
// risultati e resta solo qui. Dalla 1.0.15 la chiave nasce da 12 parole (seed NIP-06, come i wallet): con le
// parole, la chiave nsec (NIP-19) o il backup con password (ncryptsec, NIP-49) il profilo si riporta su un
// altro browser. Le identità create prima non hanno parole: si esportano con nsec.
import "../data/first-run.js"; // prima di scrivere: vedi il file
import { schnorr } from "@noble/secp256k1";
import { generateSeedWords, privateKeyFromSeedWords, validateWords } from "nostr-tools/nip06";
import * as nip19 from "nostr-tools/nip19";
import * as nip49 from "nostr-tools/nip49";
import { entropyToMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";

const KEY = "ygoweb.identity";
const DAMAGED = "ygoweb.identity.damaged"; // copia di un profilo salvato che non si legge più: non si butta via
const HEX64 = /^[0-9a-f]{64}$/;

export const toHex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
export const fromHex = (hex) => Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16));

export async function sha256Hex(text) {
  return toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
}

/** Testo canonico di un oggetto (chiavi in ordine): stesso hash su tutti i client. */
export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}

/** La chiave (esadecimale) delle parole, o null se le parole non sono valide. */
function keyOfWords(seed) {
  try {
    return typeof seed === "string" && validateWords(seed) ? toHex(privateKeyFromSeedWords(seed)) : null;
  } catch {
    return null;
  }
}
const publicKey = (sk) => toHex(schnorr.getPublicKey(fromHex(sk)));

/** Quello che c'è salvato si sta per ignorare o sostituire anche se può contenere le parole: se ne tiene una copia. */
function keepDamaged(raw) {
  try {
    for (let i = 0; raw && i < 10; i++) {
      const k = i ? `${DAMAGED}.${i}` : DAMAGED;
      const v = localStorage.getItem(k);
      if (v === raw) return;
      if (v === null) return localStorage.setItem(k, raw);
    }
  } catch {
    /* storage non disponibile */
  }
}

function read() {
  let raw = null;
  try {
    raw = localStorage.getItem(KEY);
    const v = JSON.parse(raw || "null");
    if (!v) return null;
    const fromWords = v.seed ? keyOfWords(v.seed) : null;
    // chiave rovinata ma parole buone: la chiave si ricava da quelle
    const usable = (sk) => { try { return HEX64.test(sk ?? "") && !!publicKey(sk); } catch { return false; } };
    if (fromWords && !usable(v.sk)) v.sk = fromWords;
    if (!usable(v.sk)) throw new Error("damaged profile");
    v.pk = publicKey(v.sk);
    // Le parole valgono solo se danno proprio questa chiave.
    if (v.seed && fromWords !== v.sk) {
      keepDamaged(raw);
      delete v.seed;
    }
    return v;
  } catch {
    keepDamaged(raw);
    return null;
  }
}

/** Salva l'identità e controlla che ci sia davvero. false: il browser non la conserva (sparisce ricaricando). */
function store(v) {
  try {
    const text = JSON.stringify(v);
    localStorage.setItem(KEY, text);
    return localStorage.getItem(KEY) === text;
  } catch {
    return false;
  }
}

// made: la chiave è nata in questo browser (net/relay-read.js: senza copie sui relay di cui non si sa niente)
const build = (sk, seed = null, made = false) => ({ sk, pk: publicKey(sk), ...(seed ? { seed } : {}), ...(made ? { made: true } : {}) });

/**
 * Nuova identità da 12 parole nuove. entropy: 16 byte del generatore di rumore fisico (net/trng.js), mescolati in XOR
 * con quelli del browser: il risultato è casuale almeno quanto la migliore delle due fonti.
 */
function fromNewSeed(entropy = null) {
  let seed;
  if (entropy) {
    if (entropy.length !== 16) throw new Error("16 bytes of entropy are needed");
    const mix = crypto.getRandomValues(new Uint8Array(16));
    for (let i = 0; i < 16; i++) mix[i] ^= entropy[i];
    seed = entropyToMnemonic(mix, wordlist);
    mix.fill(0);
  } else seed = generateSeedWords();
  return build(toHex(privateKeyFromSeedWords(seed)), seed, true);
}

let current = null;
let stored = true;
/** L'identità del giocatore ({ sk, pk, seed? } in esadecimale), creata al primo uso. */
export function identity() {
  if (!current && !(current = read())) {
    current = fromNewSeed();
    stored = store(current);
  }
  return current;
}

/**
 * false se il browser non conserva il profilo (storage bloccato o pieno): chiave e wallet spariscono ricaricando la
 * pagina, quindi la UI lo dice. A ogni chiamata si riprova a salvarlo.
 */
export function identitySaved() {
  const me = identity();
  if (!stored) stored = store(me);
  return stored;
}

/** Sostituisce l'identità: se il browser non la salva resta quella di prima (niente profili che spariscono). */
function replace(v) {
  if (!store(v)) throw new Error("This browser did not save the profile (its storage is full or blocked): nothing changed. Free some space or allow site data, then try again");
  current = v;
  stored = true;
  return changed();
}

/** Cambio di identità (import, profilo nuovo): chi usa la chiave (amici, presenza) riparte. */
function changed() {
  window.dispatchEvent(new CustomEvent("helios-identity", { detail: current }));
  return current;
}

/** Normalizza le parole di un seed (spazi, maiuscole, a capo). */
const words = (text) => String(text ?? "").trim().toLowerCase().split(/\s+/).join(" ");

/** Che cosa è il testo di un profilo esportato: "seed", "nsec", "ncryptsec", "hex" o null. */
export function profileKind(text) {
  const t = String(text ?? "").trim();
  if (/^ncryptsec1[02-9ac-hj-np-z]+$/i.test(t)) return "ncryptsec";
  if (/^nsec1[02-9ac-hj-np-z]+$/i.test(t)) return "nsec";
  if (HEX64.test(t.toLowerCase())) return "hex";
  const w = words(t);
  if ([12, 24].includes(w.split(" ").length) && validateWords(w)) return "seed";
  return null;
}

/**
 * Sostituisce l'identità con un profilo esportato prima: 12/24 parole (NIP-06), nsec1…, ncryptsec1… (con
 * la password) o 64 caratteri esadecimali.
 */
export function importIdentity(text, password = "") {
  const kind = profileKind(text);
  const t = String(text ?? "").trim();
  let sk;
  let seed = null;
  if (kind === "seed") {
    seed = words(t);
    sk = toHex(privateKeyFromSeedWords(seed));
  } else if (kind === "nsec") {
    const d = nip19.decode(t.toLowerCase());
    if (d.type !== "nsec") throw new Error("Not a valid nsec key");
    sk = toHex(d.data);
  } else if (kind === "ncryptsec") {
    try {
      sk = toHex(nip49.decrypt(t, password));
    } catch {
      throw new Error("Wrong password, or the backup is damaged");
    }
  } else if (kind === "hex") sk = t.toLowerCase();
  else throw new Error("Paste your 12 seed words, an nsec1… key, a password backup (ncryptsec1…) or a 64-character hexadecimal key");
  publicKey(sk); // lancia se la chiave non è valida
  // Stessa chiave di adesso (nsec, hex o backup, che non contengono le parole): le parole che la danno si tengono.
  const now = identity();
  if (now.sk === sk) {
    if (!seed && keyOfWords(now.seed) === sk) seed = now.seed;
    return replace(build(sk, seed, now.made));
  }
  return replace(build(sk, seed));
}

/** Profilo nuovo (parole nuove, dal rumore fisico se c'è entropy): quello di prima si perde se non è stato esportato. */
export function newIdentity(entropy = null) {
  return replace(fromNewSeed(entropy));
}

/** Chiave pubblica (npub1…) e segreta (nsec1…) nel formato NIP-19, usato da tutti i client Nostr. */
export const npubOf = (pk) => nip19.npubEncode(pk);
export const nsec = () => nip19.nsecEncode(fromHex(identity().sk));

/** Backup del profilo protetto da password (NIP-49): senza la password non serve a niente. */
export const passwordBackup = (password) => nip49.encrypt(fromHex(identity().sk), password);

/** Chiave pubblica esadecimale da npub1… o da 64 caratteri esadecimali, o null. */
export function pubkeyFrom(text) {
  const t = String(text ?? "").trim().replace(/^nostr:/i, "");
  if (HEX64.test(t.toLowerCase())) return t.toLowerCase();
  if (/^npub1/i.test(t)) {
    try {
      const d = nip19.decode(t.toLowerCase());
      if (d.type === "npub") return d.data;
    } catch { /* non valida */ }
  }
  return null;
}

/** Firma dell'hash (64 caratteri esadecimali) con la chiave del giocatore. */
export async function signHash(hash) {
  return toHex(await schnorr.signAsync(fromHex(hash), fromHex(identity().sk)));
}

/** true se `sig` è la firma di `pk` sull'hash. */
export async function verifyHash(sig, hash, pk) {
  try {
    return /^[0-9a-f]{128}$/.test(sig) && HEX64.test(pk) && HEX64.test(hash) && (await schnorr.verifyAsync(fromHex(sig), fromHex(hash), fromHex(pk)));
  } catch {
    return false;
  }
}

/** Forma breve della chiave pubblica da mostrare (es. "a1b2c3…f9e8"). */
export const shortKey = (pk) => `${pk.slice(0, 6)}…${pk.slice(-4)}`;
