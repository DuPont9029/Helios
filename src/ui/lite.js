// Dispositivi lenti: tutto il sito si alleggerisce (classe "lite" su <html>: animazioni di sfondo, sfocature e foil delle
// carte). In duello la qualità automatica può aggiungere "foil-lite" se i fotogrammi non bastano (duel/view.js).
import { settings } from "../data/settings.js";
import { Governor, LEVELS } from "../field3d/quality.js";

/** Livello grafico di partenza: la scelta in Settings → Field o, su "auto", quello che dice il dispositivo. */
export const startLevel = () =>
  LEVELS[new Governor(settings.graphics, { cores: navigator.hardwareConcurrency || undefined, memory: navigator.deviceMemory || undefined }).level];

export const applyLite = () => document.documentElement.classList.toggle("lite", startLevel().lite);
