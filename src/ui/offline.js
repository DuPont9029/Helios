// Duelli offline, senza internet (si attivano in Settings → Offline Duel):
//  - Hotspot: i due dispositivi sulla stessa rete locale (l'hotspot di un telefono, anche con i dati spenti); il
//    collegamento è WebRTC diretto come online, i due codici si scambiano inquadrando i QR;
//  - Meshtastic: ognuno collega la propria radio LoRa (Bluetooth o USB) e il duello viaggia sulla mesh, anche a
//    chilometri di distanza (net/mesh-link.js).
import { h, clear, icon } from "./dom.js";
import { toast, alertModal } from "./modal.js";
import { db } from "../data/db.js";
import { settings } from "../data/settings.js";
import { loadDecks, validateDeck, banlistByName } from "../deck/deck.js";
import { createInvite, acceptInvite, completeInvite, waitOpen } from "../net/signaling.js";
import { unpackSignal } from "../net/peer.js";
import { LinkMux } from "../net/match.js";
import { meshSupport, connectRadio, hostTable, findTables, nodeId } from "../net/mesh-link.js";
import { namesActive } from "../net/names.js";
import { copyText } from "../net/clipboard.js";
import { deckSelect, optionsForm, checkDeck, playMatch } from "./play.js";
import { qrCanvas, openCamera, stopCamera, scanQr } from "./qr.js";
import "../styles/play.css";

/** Tipo di un codice invito: "offer", "answer" o null. */
async function codeKind(text) {
  if (!text || text.length < 40 || !/^[A-Za-z0-9_\-\s]+$/.test(text)) return null;
  try {
    return (await unpackSignal(text))?.sdp?.type ?? null;
  } catch {
    return null;
  }
}

const kb = (n) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`);

// La radio resta collegata uscendo dalla schermata (per la rivincita o un altro duello non va ricollegata).
let radio = null;

/** kind: "hotspot" | "mesh". */
export function showOffline(app, kind) {
  const decks = loadDecks();
  if (!decks.length) return alertModal("No Decks", "Create a Deck in the Deck Editor.");
  const mesh = kind === "mesh";
  const root = clear(app.root);
  const name = h("input.input", { value: settings.name, maxLength: 24, readOnly: namesActive(), oninput: (e) => (settings.name = e.target.value.trim() || "Duelist") });
  const deck = deckSelect(decks, settings.lastDeck);
  deck.addEventListener("change", () => (settings.lastDeck = deck.value));
  const getDeck = () => decks.find((d) => d.id === deck.value);
  const opts = optionsForm();
  const status = h("div.status-box", mesh ? "Connect your Meshtastic radio." : "Connect both devices to the same hotspot or Wi-Fi.");
  const setStatus = (t, k = "") => {
    status.textContent = t;
    status.className = `status-box ${k}`;
  };
  // Su LoRa niente timer: ogni mossa impiega qualche secondo ad arrivare.
  const rules = () => (mesh ? { ...opts.read(), timer: "off" } : opts.read());
  const cleanups = new Set();
  const cleanup = () => {
    for (const fn of [...cleanups]) fn();
    cleanups.clear();
  };
  let started = false;

  // Collegamento aperto: accordo sul duello e avvio (come online, senza classifica).
  const onConnected = async (link, host) => {
    if (started) return link.close();
    started = true;
    cleanup();
    const match = { mux: new LinkMux(link), host, deck: getDeck(), options: host ? rules() : undefined, offline: true };
    const errors = validateDeck(match.deck, host && match.options.banlist ? banlistByName(match.options.banlist) : null, { allowUnofficial: host ? match.options.allowUnofficial : true, pointCap: host ? match.options.pointCap : undefined, noLimits: host ? match.options.noLimits : false });
    if (errors.length) {
      setStatus(`Your Deck cannot be used: ${errors.slice(0, 3).join(" · ")}`, "error");
      started = false;
      return link.close();
    }
    let offProgress = () => {};
    if (mesh) {
      // il "hello" (mazzo, foto, carte personalizzate) può metterci molto: si mostra quanto manca
      const onProgress = (e) => {
        const p = e.detail;
        const parts = [];
        if (p.sending) parts.push(`sending ${kb(p.sendTotal - p.sending)} of ${kb(p.sendTotal)}`);
        if (p.receiveTotal) parts.push(`receiving ${kb(p.receiving)} of ${kb(p.receiveTotal)}`);
        if (parts.length) setStatus(`Connected to the other radio: ${parts.join(" · ")} (Deck, profile picture and custom cards)…`, "ok");
      };
      link.addEventListener("progress", onProgress);
      offProgress = () => link.removeEventListener("progress", onProgress);
    }
    setStatus(mesh ? "Connected to the other radio. Agreeing on rules…" : "Connected over the local network. Agreeing on rules…", "ok");
    try {
      await playMatch(app, match);
      offProgress();
    } catch (err) {
      offProgress();
      console.error(err);
      started = false;
      setStatus(err.message, "error");
      link.close();
    }
  };

  const pane = mesh ? meshPane({ setStatus, onConnected, cleanups, getDeck, rules }) : hotspotPane({ setStatus, onConnected, cleanups, getDeck, rules });

  root.append(
    h(
      "div.page.online.offline",
      h("div.page-head", h("button.btn.ghost.round.page-back", { title: "Menu (right-click)", onclick: () => { cleanup(); app.home("offline"); } }, icon("chevron_left")), h("h1", mesh ? "Offline Duel · Meshtastic" : "Offline Duel · Hotspot")),
      h("div.online-grid",
        h("div.card-box",
          h("h3", "Your Profile"),
          h("label.field", h("span", "Name"), name),
          h("label.field", h("span", "Deck"), deck),
          h("h3", "Rules (set by the host)"),
          opts.el,
          mesh ? h("p.muted.small", "Over LoRa the Duel has no timer: every action takes a few seconds to arrive.") : null,
          h("p.muted.small", `Data: ${db.manifest?.version ?? "?"} · Both players must have the same data version. Offline Duels are not ranked.`)
        ),
        h("div", pane, status)
      )
    )
  );
  app.onLeave = cleanup;
}

// ---------------------------------------------------------------- hotspot

function hotspotPane({ setStatus, onConnected, cleanups, getDeck, rules }) {
  const hostBox = h("div.offline-flow");
  const guestBox = h("div.offline-flow");
  let stream = null;
  let stopScan = () => {};
  let hostLink = null;
  const camOff = () => {
    stopScan();
    stopScan = () => {};
    stopCamera(stream);
    stream = null;
  };
  cleanups.add(() => {
    camOff();
    if (hostLink && !hostLink.everOpen) hostLink.close();
  });
  // Fotocamera aperta: oltre a leggere i QR fa usare al browser gli indirizzi locali veri (senza, Chrome li nasconde
  // dietro nomi .local che su alcuni hotspot non si risolvono).
  const camera = async () => {
    try {
      stream ??= await openCamera();
      return stream;
    } catch (e) {
      setStatus(`Camera not available (${e.message}): exchange the codes as text below.`, "error");
      return null;
    }
  };
  const showCode = (code, what) =>
    h("div.offline-code",
      qrCanvas(code),
      h("div.row", h("button.btn.small", { onclick: () => copyText(code).then((ok) => toast(ok ? `${what} code copied` : "Could not copy: select the text", { kind: ok ? "info" : "error" })) }, icon("content_copy"), " Copy as text")));
  const pasteBox = (placeholder, onCode) => {
    const ta = h("textarea.code-area", { placeholder, rows: 3 });
    return h("details.offline-paste", h("summary", "No camera? Paste the code"), ta, h("button.btn.small", { onclick: () => onCode(ta.value.trim()) }, "Use this code"));
  };
  const scanner = (s, want, onCode) => {
    const video = h("video.qr-video", { autoplay: true, muted: true, playsInline: true });
    if (s) {
      let busy = false;
      stopScan();
      stopScan = scanQr(video, s, async (text) => {
        if (busy) return;
        busy = true;
        // un codice per volta; dopo uno sbagliato (o vecchio) si continua a leggere
        if ((await codeKind(text)) === want) await onCode(text);
        busy = false;
      });
    }
    return s ? video : null;
  };

  const host = async () => {
    if (!checkDeck(getDeck(), rules())) return;
    hostLink?.close();
    camOff();
    clear(guestBox);
    setStatus("Creating the invite…");
    const s = await camera();
    try {
      const { link, code } = await createInvite({ offline: true });
      hostLink = link;
      waitOpen(link, 10 * 60 * 1000).then(() => { camOff(); onConnected(link, true); }).catch((e) => hostLink === link && setStatus(`${e.message}\nCreate a new invite and try again. Both devices must be on the same hotspot or Wi-Fi.`, "error"));
      const answer = async (text) => {
        if (link.pc.signalingState === "stable") return;
        try {
          await completeInvite(link, text);
          camOff();
          setStatus("Response read: connecting…", "ok");
        } catch (e) {
          setStatus(`Invalid response code: ${e.message}`, "error");
        }
      };
      clear(hostBox).append(
        h("p", h("b", "1."), " Let the other player scan this invite:"),
        showCode(code, "Invite"),
        h("p", h("b", "2."), " Then scan the response on their screen:"),
        scanner(s, "answer", answer),
        pasteBox("Paste the response code here", answer)
      );
      setStatus("Invite ready: let the other player scan it.", "ok");
    } catch (e) {
      setStatus(e.message, "error");
    }
  };

  const join = async () => {
    hostLink?.close();
    hostLink = null;
    camOff();
    clear(hostBox);
    const s = await camera();
    const invite = async (text) => {
      setStatus("Invite read: preparing your response…");
      try {
        const { link, code } = await acceptInvite(text, { offline: true });
        camOff();
        waitOpen(link, 10 * 60 * 1000).then(() => onConnected(link, false)).catch((e) => setStatus(`${e.message}\nAsk the host for a new invite. Both devices must be on the same hotspot or Wi-Fi.`, "error"));
        clear(guestBox).append(h("p", "Let the host scan your response:"), showCode(code, "Response"));
        setStatus("Response ready: let the host scan it, then the Duel starts.", "ok");
      } catch (e) {
        setStatus(`Invalid invite code: ${e.message}`, "error");
      }
    };
    clear(guestBox).append(h("p", "Scan the invite on the host's screen:"), scanner(s, "offer", invite), pasteBox("Paste the invite code here", invite));
    setStatus("Point the camera at the host's invite.");
  };

  return h("section.online-pane",
    h("h3.pane-head", "Hotspot (same local network)"),
    h("p.muted", "No internet needed: one player turns on their phone's hotspot (mobile data can stay off) and the other connects to it, or both use the same Wi-Fi. Then one hosts and the other joins by scanning the QR codes. The Duel runs directly between the two devices."),
    h("p.muted.small", "Without internet card images are shown only if they were already loaded on this device; the Duel works anyway."),
    h("div.row-group",
      h("div.card-box", h("h3", "Host"), h("p.muted.small", "You set the rules."), h("button.btn.primary", { onclick: host }, icon("qr_code_2"), " Create invite"), hostBox),
      h("div.card-box", h("h3", "Join"), h("p.muted.small", "Scan the host's invite."), h("button.btn.primary", { onclick: join }, icon("qr_code_scanner"), " Scan invite"), guestBox)));
}

// ---------------------------------------------------------------- Meshtastic

function meshPane({ setStatus, onConnected, cleanups, getDeck, rules }) {
  const support = meshSupport();
  const body = h("div");
  let table = null;
  let finder = null;
  const stopAll = () => {
    table?.cancel();
    table = null;
    finder?.stop();
    finder = null;
  };
  cleanups.add(stopAll);

  const connect = async (kind) => {
    setStatus(kind === "serial" ? "Choose the radio's USB port…" : "Choose your radio in the Bluetooth list…");
    try {
      radio?.close();
      radio = await connectRadio(kind);
      setStatus("Radio connected: reading its configuration…");
      await radio.ready;
      radio.addEventListener("close", (e) => {
        if (radio?.closed) radio = null;
        if (body.isConnected) {
          setStatus(e.detail || "The radio disconnected", "error");
          draw();
        }
      });
      setStatus(`Radio ${nodeId(radio.myNode)} ready.`, "ok");
    } catch (e) {
      radio?.close();
      radio = null;
      if (e?.name !== "NotFoundError") setStatus(e.message || String(e), "error");
      else setStatus("No radio chosen.");
    }
    draw();
  };

  const channelSel = () =>
    h("select.select.small", { onchange: (e) => radio && (radio.channel = +e.target.value) },
      [0, 1, 2, 3, 4, 5, 6, 7].map((i) => h("option", { value: i, selected: radio?.channel === i }, i === 0 ? "0 (primary)" : String(i))));

  const host = () => {
    if (!checkDeck(getDeck(), rules())) return;
    stopAll();
    table = hostTable(radio, { name: settings.name, data: db.manifest?.version ?? "?" });
    const t = table;
    t.ready.then((link) => {
      if (table !== t) return link.close();
      table = null;
      onConnected(link, true);
    });
    setStatus("Table open: your radio announces it every 30 seconds. Wait for the other player to join.", "ok");
    draw();
  };

  const look = () => {
    stopAll();
    const list = h("ul.friend-list.mesh-tables", h("li.muted.small", "Listening… tables appear here when their beacon arrives (up to 30 seconds)."));
    finder = findTables(radio, (tables) => {
      const myData = db.manifest?.version ?? "?";
      clear(list).append(...tables.map((t) => h("li.friend-row",
        h("div.friend-info", h("b", t.name), h("span.muted.small", ` ${t.id}${t.data !== myData ? " · different card data" : ""} · ${Math.round((Date.now() - t.seen) / 1000)}s ago`)),
        h("button.btn.small.primary", { onclick: async (e) => {
          e.target.disabled = true;
          setStatus(`Asking ${t.name} to play…`);
          try {
            const link = await finder.join(t);
            finder?.stop();
            finder = null;
            onConnected(link, false);
          } catch (err) {
            e.target.disabled = false;
            setStatus(err.message, "error");
          }
        } }, "Join"))));
    });
    clear(body).append(radioHead(), h("h3", "Tables nearby"), list, h("div.row", h("button.btn", { onclick: () => { stopAll(); draw(); } }, "Back")));
    setStatus("Looking for tables on the mesh…");
  };

  const radioHead = () => h("div.mesh-radio",
    icon("settings_input_antenna"),
    h("b", `Radio ${nodeId(radio.myNode)}`),
    h("label.field.inline", h("span", "Channel"), channelSel()),
    h("button.btn.small.ghost", { onclick: () => { stopAll(); radio?.close("Disconnected"); radio = null; draw(); setStatus("Radio disconnected."); } }, "Disconnect"));

  const draw = () => {
    if (!support.bluetooth && !support.serial) {
      clear(body).append(h("div.status-box.error", "This browser cannot talk to a radio. Use Chrome or Edge on Android, Windows, macOS or Linux (Bluetooth or USB). iPhone and Firefox are not supported."));
      return;
    }
    if (!radio) {
      clear(body).append(
        h("p", "Connect your Meshtastic radio:"),
        h("div.row",
          support.bluetooth ? h("button.btn.primary", { onclick: () => connect("bluetooth") }, icon("bluetooth"), " Bluetooth") : null,
          support.serial ? h("button.btn", { onclick: () => connect("serial") }, icon("usb"), " USB cable") : null),
        h("p.muted.small", "If the radio is paired with the Meshtastic app on this phone, close the app first: the radio accepts one connection at a time."));
      return;
    }
    if (table) {
      clear(body).append(radioHead(), h("div.mesh-wait", h("div.spinner"), h("p", "Waiting for the other player… Your table is announced on the mesh.")), h("div.row", h("button.btn", { onclick: () => { stopAll(); draw(); setStatus("Table closed."); } }, "Close table")));
      return;
    }
    clear(body).append(
      radioHead(),
      h("div.row-group",
        h("div.card-box", h("h3", "Host"), h("p.muted.small", "Open a table: nearby players see it and join. You set the rules."), h("button.btn.primary", { onclick: host }, "Open a table")),
        h("div.card-box", h("h3", "Join"), h("p.muted.small", "Find the tables announced on the mesh."), h("button.btn.primary", { onclick: look }, "Find tables"))));
  };
  draw();

  return h("section.online-pane",
    h("h3.pane-head", "Meshtastic (LoRa radio)"),
    h("p.muted", "No internet and no phone network needed: each player connects a Meshtastic radio (Bluetooth or USB) and the Duel travels over the LoRa mesh, from a few hundred meters to several kilometers, further with other nodes in between. Both radios must use the same region, modem preset and channel."),
    h("p.muted.small", "At the start your Deck, profile picture and custom cards are sent: on LongFast this can take several minutes (much longer with many custom cards, because of the duty cycle limits). When you are close, a faster preset such as ShortFast is much quicker. During the Duel only your actions travel: a few seconds each."),
    body);
}
