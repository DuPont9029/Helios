// Qualità grafica del campo 3D: livelli dal più bello al più leggero e regolazione automatica in base ai fotogrammi
// che il dispositivo riesce davvero a disegnare. Niente three.js qui: solo numeri, così si prova anche in Node.

/**
 * Livelli: ratio = densità massima della tela, bloom = bagliore (0 spento, altrimenti la sua risoluzione rispetto alla
 * tela), particles = pulviscolo e scintille, fps = limite di fotogrammi (0 = quelli dello schermo), lite = anche gli
 * effetti CSS del duello (sfocature, bagliori animati) si alleggeriscono.
 */
export const LEVELS = [
  { ratio: 2, bloom: 1, particles: true, fps: 0, lite: false },
  { ratio: 1.5, bloom: 0.5, particles: true, fps: 0, lite: false },
  { ratio: 1, bloom: 0.5, particles: true, fps: 0, lite: true },
  { ratio: 1, bloom: 0, particles: false, fps: 30, lite: true },
  { ratio: 0.75, bloom: 0, particles: false, fps: 30, lite: true },
];

/** Scelte dell'utente (Settings → Field): livello fisso, o "auto". */
export const QUALITY = { auto: "Automatic", high: "High", balanced: "Balanced", low: "Low (slow devices)" };
const FIXED = { high: 0, balanced: 2, low: 3 };

const WINDOW = 1500; // ms di fotogrammi per ogni giudizio
const WARMUP = 2500; // ms ignorati all'inizio (shader, texture, prime carte) e dopo ogni cambio di livello, più brevi
const SETTLE = 500;
const SLOW = 1000 / 42; // sotto i 42 fps circa si scende
const FAST = 1000 / 56; // sopra i 56 circa si può provare a risalire
const RETRY = 30000; // quanto deve andare bene prima di riprovare il livello sopra
const STALL = 250; // un intervallo così lungo è un blocco isolato (o la scheda nascosta), non la grafica

// Livello trovato dalla regolazione automatica: vale anche per i duelli dopo, fino al ricaricamento della pagina.
let learned = null;
let gaveUp = false; // scendere non serviva a niente: non si riprova a ogni duello

/** Livello di partenza su "auto": dai dati del dispositivo, prudente solo quando sono chiaramente bassi. */
export function guessLevel({ cores = 8, memory = 8, gpu = "" } = {}) {
  if (/swiftshader|llvmpipe|software|basic render/i.test(gpu)) return 4;
  if (cores <= 2 || memory <= 2) return 3;
  if (cores <= 4 || memory <= 4) return 2;
  return 0;
}

/** Decide il livello guardando il tempo tra un fotogramma e l'altro. */
export class Governor {
  /** @param mode chiave di QUALITY; @param hint dati per guessLevel */
  constructor(mode = "auto", hint = {}) {
    const auto = !Object.hasOwn(FIXED, mode);
    this.level = auto ? (learned ?? guessLevel(hint)) : FIXED[mode];
    this.auto = auto && !gaveUp;
    this.skip = WARMUP;
    this.ceiling = 0; // non si risale sopra questo livello (già provato, troppo pesante)
    this.origin = null; // { level, ms } da dove è cominciata la discesa in corso
    this.reset();
  }

  reset() {
    this.sum = this.count = this.slowRuns = this.goodFor = 0;
  }

  set(level) {
    this.level = level;
    learned = level;
    this.skip = SETTLE;
    this.reset();
    return true;
  }

  /** Un fotogramma dello schermo, `ms` dopo il precedente. Restituisce true se il livello è cambiato. */
  tick(ms) {
    if (!this.auto || !(ms > 0) || ms > STALL) return false;
    if (this.skip > 0) {
      this.skip -= ms;
      return false;
    }
    this.sum += ms;
    this.count++;
    if (this.sum < WINDOW) return false;
    const avg = this.sum / this.count;
    this.sum = this.count = 0;
    if (avg > SLOW) {
      this.goodFor = 0;
      // Due giudizi di fila: un rallentamento momentaneo non abbassa la qualità.
      if (++this.slowRuns < 2) return false;
      this.origin ??= { level: this.level, ms: avg };
      if (this.level < LEVELS.length - 1) {
        this.ceiling = this.level + 1;
        return this.set(this.level + 1);
      }
      // Al minimo e non è servito: il limite non è la grafica (es. risparmio energetico a 30 fps). Si torna com'era.
      const from = this.origin;
      this.auto = false;
      gaveUp = true;
      return avg > from.ms * 0.85 && from.level !== this.level ? this.set(from.level) : false;
    }
    this.slowRuns = 0;
    this.origin = null;
    this.goodFor = avg < FAST ? this.goodFor + WINDOW : 0;
    if (this.goodFor < RETRY || this.level === 0) return false;
    if (this.level > this.ceiling) return this.set(this.level - 1);
    // Un solo nuovo tentativo sopra il limite trovato: magari il dispositivo era occupato con altro.
    if (this.retried) return false;
    this.retried = true;
    return this.set(this.level - 1);
  }
}

/** Solo per le prove: dimentica il livello imparato. */
export const forgetLevel = () => {
  learned = null;
  gaveUp = false;
};
