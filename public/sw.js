// Service worker: rende Helios installabile come app (PWA) e, se in Settings → Offline Duel si salva Helios sul
// dispositivo (src/data/offline-store.js), lo fa funzionare senza internet:
//  - helios-app: i file dell'app (pagina, JS, CSS, WASM, icone), dal più recente build;
//  - helios-data: i dati delle carte e gli script Lua, estratti da data/offline.pack;
//  - helios-fonts: il font delle icone (Google Fonts), salvato quando si carica.
// Con la rete si usa sempre la versione online (i dati e la pagina si aggiornano), i file salvati solo se manca.
const SHELL = "helios-shell-v1";
const APP = "helios-app";
const DATA = "helios-data";
const FONTS = "helios-fonts";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

const fromCache = (name, req) => caches.open(name).then((c) => c.match(req, { ignoreSearch: true }));

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  if (req.mode === "navigate") {
    e.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(SHELL).then((c) => c.put(req, copy));
          return res;
        })
        .catch(async () => (await caches.match(req)) || (await caches.match("./")) || (await fromCache(APP, new URL("index.html", self.registration.scope).href)) || Response.error())
    );
    return;
  }

  if (url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com") {
    e.respondWith(
      fromCache(FONTS, req).then((hit) => {
        const net = fetch(req).then((res) => {
          if (res.ok || res.type === "opaque") {
            const copy = res.clone();
            caches.open(FONTS).then((c) => c.put(req, copy));
          }
          return res;
        }).catch(() => hit || Response.error());
        return hit || net;
      })
    );
    return;
  }

  if (url.origin !== self.location.origin) return;

  // dati delle carte e script: dalla rete, senza rete dai dati salvati
  if (url.pathname.includes("/data/")) {
    e.respondWith(fetch(req).catch(async () => (await fromCache(DATA, req)) || Response.error()));
    return;
  }

  // file dell'app: quelli in assets/ hanno l'impronta nel nome, quindi una copia salvata è sempre giusta
  e.respondWith(
    fromCache(APP, req).then((hit) => {
      if (hit && url.pathname.includes("/assets/")) return hit;
      return fetch(req)
        .then((res) => {
          if (res.ok && url.pathname.includes("/assets/")) {
            const copy = res.clone();
            caches.open(APP).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => hit || Response.error());
    })
  );
});
