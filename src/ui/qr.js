// Codici QR per i duelli offline: si mostrano (qrcode-generator) e si leggono con la fotocamera (BarcodeDetector dove
// c'è, altrimenti jsQR). Tutto in locale, senza rete.
import qrcode from "qrcode-generator";
import { h } from "./dom.js";

/** Canvas con il QR di un testo (bianco e nero, con il bordo bianco che serve alla lettura). */
export function qrCanvas(text, size = 320) {
  const qr = qrcode(0, "L");
  qr.addData(text, "Byte");
  qr.make();
  const n = qr.getModuleCount();
  const quiet = 4;
  const cell = Math.max(2, Math.floor(size / (n + quiet * 2)));
  const px = cell * (n + quiet * 2);
  const canvas = h("canvas.qr-code", { width: px, height: px });
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, px, px);
  ctx.fillStyle = "#000";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) ctx.fillRect((c + quiet) * cell, (r + quiet) * cell, cell, cell);
  return canvas;
}

/** Apre la fotocamera posteriore. Restituisce lo stream (da fermare con stopCamera). */
export async function openCamera() {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("This browser cannot use the camera here (it needs https or localhost).");
  return navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
}

export const stopCamera = (stream) => stream?.getTracks().forEach((t) => t.stop());

/**
 * Legge i QR dallo stream della fotocamera, mostrato in `video`. onText(testo) a ogni codice letto (anche ripetuto:
 * lo filtra chi chiama). Restituisce la funzione per fermare la lettura (non lo stream).
 */
export function scanQr(video, stream, onText) {
  video.srcObject = stream;
  video.setAttribute("playsinline", "");
  video.muted = true;
  video.play().catch(() => {});
  let stop = false;
  let detector = null;
  let jsQR = null;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const loop = async () => {
    if (stop) return;
    try {
      if (video.readyState >= 2 && video.videoWidth) {
        if (!detector && !jsQR) {
          if ("BarcodeDetector" in window && (await window.BarcodeDetector.getSupportedFormats?.())?.includes("qr_code")) detector = new window.BarcodeDetector({ formats: ["qr_code"] });
          else jsQR = (await import("jsqr")).default;
        }
        let text = null;
        if (detector) text = (await detector.detect(video))[0]?.rawValue ?? null;
        else {
          // jsQR lavora sui pixel: immagine ridotta, basta per un QR che riempie metà inquadratura
          const scale = Math.min(1, 720 / Math.max(video.videoWidth, video.videoHeight));
          canvas.width = Math.round(video.videoWidth * scale);
          canvas.height = Math.round(video.videoHeight * scale);
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
          text = jsQR(img.data, img.width, img.height, { inversionAttempts: "dontInvert" })?.data ?? null;
        }
        if (text && !stop) onText(text);
      }
    } catch (e) {
      console.warn("QR:", e);
    }
    if (!stop) setTimeout(loop, 180);
  };
  loop();
  return () => {
    stop = true;
    video.srcObject = null;
  };
}
