import { SimplePool, generateSecretKey, finalizeEvent, getPublicKey, nip44 } from "nostr-tools";
import { I18N, LANGUAGES } from "./i18n.mjs";

const TOPIC_PREFIX = "friendchat-muse-no-signup-v22";
const RELAYS = [
  "wss://relay.damus.io",
  "wss://relay.primal.net",
  "wss://relay.snort.social",
  "wss://relay.ditto.pub",
  "wss://nos.lol",
  "wss://nostr.mom",
];
const RECENT_COOLDOWN_MS = 20_000;

const views = {
  landing: document.querySelector("#landingView"),
  waiting: document.querySelector("#waitingView"),
  chat: document.querySelector("#chatView"),
  ended: document.querySelector("#endedView"),
};
const onlineCount = document.querySelector("#onlineCount");
const consent = document.querySelector("#adultConsent");
const startButton = document.querySelector("#startButton");
const messagesEl = document.querySelector("#messages");
const input = document.querySelector("#messageInput");
const typingEl = document.querySelector("#typing");
const toastEl = document.querySelector("#toast");
const skipButton = document.querySelector("#skipButton");
const sendButton = document.querySelector("#sendButton");
const chatStatus = document.querySelector("#chatStatus");
const peerTitle = document.querySelector("#peerTitle");
const waitingText = document.querySelector("#waitingText");
const languageSelect = document.querySelector("#languageSelect");

function detectLanguage() {
  const saved = localStorage.getItem("friendchat:language");
  if (LANGUAGES.includes(saved)) return saved;
  for (const tag of navigator.languages || [navigator.language || ""]) {
    const lower = String(tag).toLowerCase();
    if (lower.startsWith("zh-tw") || lower.startsWith("zh-hk") || lower.startsWith("zh-mo") || lower.includes("hant")) return "zh-TW";
    if (lower.startsWith("zh")) return "zh-CN";
    const base = lower.split("-")[0];
    if (LANGUAGES.includes(base)) return base;
  }
  return "en";
}
let lang = detectLanguage();
function t(key, vars = {}) {
  let text = I18N[lang]?.[key] ?? I18N.en[key] ?? key;
  for (const [name, value] of Object.entries(vars)) text = text.replaceAll(`{${name}}`, value);
  return text;
}

let mode = "idle"; // idle | seeking | inviting | chatting | ended
let lobbyRoom = null;
let lobbyActions = null;
let selfPeerId = "";
let selfUserId = "";
let ownCountry = sessionStorage.getItem("friendchat:country") || "";
let peerUserId = "";
let peerPeerId = "";
let peerCountry = "";
let pendingInvite = null;
let helloTimer = null;
let skipArmed = false;
let skipTimer = null;
let typingTimer = null;
let lastTypingSent = 0;
const lobbyPeers = new Map();
const onlineUsers = new Map();
const recentUntil = new Map();
const candidateCooldown = new Map();
const messageRecords = new Map();
const incomingTimes = [];

function showView(name) {
  for (const [key, element] of Object.entries(views)) element.hidden = key !== name;
}

function toast(text) {
  toastEl.textContent = text;
  toastEl.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { toastEl.hidden = true; }, 3000);
}

function updatePresence() {
  onlineCount.textContent = t("online", { n: onlineUsers.size + 1 });
  if (!document.querySelector("#regionOverlay")?.hidden) renderRegion();
}

// Real-time presence: starts on page load (not only after matching starts),
// heartbeats every 2s, expires after 6s, prunes every 500ms, and sends an
// explicit leave signal on pagehide so the count drops immediately.
const presenceSessionId = crypto.randomUUID();
let presencePublish = null;
function handlePresence(data, { userId }) {
  const key = data?.sessionId || userId;
  if (!key || key === presenceSessionId || userId === selfUserId && !data?.sessionId) return;
  if (data?.leave) onlineUsers.delete(key);
  else onlineUsers.set(key, { at: Date.now(), country: data?.country || "" });
  updatePresence();
}
function startPresence() {
  const pool = new SimplePool();
  const secretKey = generateSecretKey();
  const seen = new Set();
  presencePublish = (data) => {
    const event = finalizeEvent({
      kind: 20000,
      created_at: Math.floor(Date.now() / 1000),
      tags: [["t", "friendchat-presence-v1"]],
      content: JSON.stringify({ kind: "presence", from: presenceSessionId, userId: selfUserId, mid: crypto.randomUUID(), data: { ...data, sessionId: presenceSessionId } }),
    }, secretKey);
    return Promise.any(pool.publish(RELAYS, event)).catch(() => {});
  };
  pool.subscribeMany(RELAYS, { kinds: [20000], "#t": ["friendchat-presence-v1"] }, {
    onevent: (event) => {
      let msg;
      try { msg = JSON.parse(event.content); } catch { return; }
      if (!msg || msg.kind !== "presence" || msg.from === presenceSessionId) return;
      if (msg.mid) {
        if (seen.has(msg.mid)) return;
        seen.add(msg.mid);
        if (seen.size > 500) seen.clear();
      }
      handlePresence(msg.data, { userId: msg.userId });
    },
    oneose: () => presencePublish({ at: Date.now(), country: ownCountry }),
  });
  presencePublish({ at: Date.now(), country: ownCountry });
  setInterval(() => presencePublish({ at: Date.now(), country: ownCountry }), 2000);
  setInterval(() => {
    const cutoff = Date.now() - 6000;
    let changed = false;
    for (const [key, v] of onlineUsers) if ((v?.at ?? v) < cutoff) { onlineUsers.delete(key); changed = true; }
    if (changed) updatePresence();
  }, 500);
  addEventListener("pagehide", () => presencePublish({ leave: true, at: Date.now() }));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") presencePublish({ at: Date.now(), country: ownCountry });
  });
}

function countryLabel(code) {
  if (!/^[A-Z]{2}$/.test(code || "")) return t("peerAnonymous");
  const flag = [...code].map((char) => String.fromCodePoint(127397 + char.charCodeAt(0))).join("");
  let name = code;
  try { name = new Intl.DisplayNames([lang], { type: "region" }).of(code) || code; } catch { /* keep code */ }
  return t("strangerFrom", { flag, country: name });
}

async function loadCountry() {
  if (ownCountry) return;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const response = await fetch("https://get.geojs.io/v1/ip/country.json", { signal: controller.signal });
    clearTimeout(timer);
    const data = await response.json();
    const code = data.country || data.country_code || "";
    if (/^[A-Z]{2}$/.test(code)) {
      ownCountry = code;
      sessionStorage.setItem("friendchat:country", code);
    }
  } catch {
    ownCountry = "";
  }
}

function clearMessages() {
  for (const record of messageRecords.values()) {
    clearInterval(record.interval);
    clearTimeout(record.timeout);
  }
  messageRecords.clear();
  messagesEl.replaceChildren();
  typingEl.hidden = true;
}

function addSystem(text, key = "", vars = {}) {
  const element = document.createElement("div");
  element.className = "system";
  if (key) { element.dataset.i18nKey = key; element.dataset.i18nVars = JSON.stringify(vars); }
  element.textContent = text;
  messagesEl.append(element);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}


function addMessage({ id, text, mine }) {
  const wrap = document.createElement("div");
  wrap.className = `bubble-wrap ${mine ? "mine" : "theirs"}`;
  const bubble = document.createElement("div");
  bubble.className = "bubble";
  const meta = document.createElement("div");
  meta.className = "meta";

  bubble.textContent = text;
  wrap.append(bubble, meta);
  messagesEl.append(wrap);
  messageRecords.set(id, { wrap, bubble, meta, burning: false });
  messagesEl.scrollTop = messagesEl.scrollHeight;
  passportOnMessage(mine);
}

function resetSkipButton() {
  skipArmed = false;
  clearTimeout(skipTimer);
  skipButton.textContent = mode === "ended" ? t("next") : t("skip");
}

function helloPayload() {
  return { seeking: mode === "seeking" || mode === "inviting", country: ownCountry, region: selectedRegion, at: Date.now() };
}

function broadcastHello() {
  lobbyActions?.hello.send(helloPayload()).catch(() => {});
  lobbyActions?.presence?.send({ at: Date.now(), sessionId: presenceSessionId }).catch(() => {});
}

function eligibleCandidate(peerId, peer) {
  if (!peer?.seeking || !peer.userId || peer.userId === selfUserId) return false;
  if (!regionAllows(selectedRegion, peer.country || "")) return false;
  if (!regionAllows(peer.region || "global", ownCountry)) return false;
  if ((recentUntil.get(peer.userId) || 0) > Date.now()) return false;
  if ((candidateCooldown.get(peerId) || 0) > Date.now()) return false;
  return true;
}

function attemptMatch() {
  if (mode !== "seeking" || !lobbyRoom || !selfPeerId) return;
  const candidates = [...lobbyPeers.entries()]
    .filter(([peerId, peer]) => peerId > selfPeerId && eligibleCandidate(peerId, peer));
  if (!candidates.length) return;
  const invite = {
    id: crypto.randomUUID(),
    peerIds: new Set(candidates.map(([peerId]) => peerId)),
    countries: new Map(candidates.map(([peerId, peer]) => [peerId, peer.country || ""])),
  };
  pendingInvite = invite;
  mode = "inviting";
  waitingText.textContent = t("connectingText");
  for (const [peerId] of candidates) {
    lobbyActions.invite.send({ id: invite.id, country: ownCountry }, { target: peerId }).catch(() => {});
  }
  invite.timeout = setTimeout(() => {
    if (pendingInvite?.id !== invite.id) return;
    pendingInvite = null;
    mode = "seeking";
    waitingText.textContent = t("waitingText");
    broadcastHello();
    attemptMatch();
  }, 2500);
}

async function leaveLobby() {
  clearInterval(helloTimer);
  helloTimer = null;
  const room = lobbyRoom;
  lobbyRoom = null;
  lobbyActions = null;
  lobbyPeers.clear();
  if (room) await room.leave().catch(() => {});
  updatePresence();
}

async function leavePrivate(notify = true) {
  if (notify && lobbyActions && peerPeerId && mode === "chatting") {
    await lobbyActions.bye.send({ at: Date.now() }, { target: peerPeerId }).catch(() => {});
  }
  peerPeerId = "";
}

function markPeerEnded() {
  if (mode !== "chatting") return;
  mode = "ended";
  if (peerUserId) recentUntil.set(peerUserId, Date.now() + RECENT_COOLDOWN_MS);
  chatStatus.textContent = t("peerLeftStatus");
  input.disabled = true;
  sendButton.disabled = true;
  typingEl.hidden = true;
  resetSkipButton();
  addSystem(t("systemPeerLeft"), "systemPeerLeft");
  updatePresence();
  lastPeerPeerId = peerPeerId;
  peerPeerId = "";
  friendInviteUntil = Date.now() + 60000;
  updateAddFriendButton();
  setTimeout(updateAddFriendButton, 61000);
  broadcastHello();
}

// Chat runs over the already-connected lobby data channel, targeted at the
// matched peer only. A second private-room WebRTC negotiation proved
// unreliable in end-to-end testing (both clients reached the lobby but never
// matched), so matching now completes on the existing connection.
function enterChat({ peerId, userId, country }) {
  if (mode === "chatting") return;
  peerPeerId = peerId;
  peerUserId = userId || "";
  peerCountry = country || "";
  mode = "chatting";
  peerTitle.textContent = countryLabel(peerCountry);
  chatStatus.textContent = t("connected");
  input.disabled = false;
  sendButton.disabled = false;
  resetSkipButton();
  clearMessages();
  resetFriendHandshake();
  lastPeerPeerId = peerId;
  showPane("stranger");
  passportOnChatStart();
  showView("chat");
  addSystem(t("systemConnected", { peer: countryLabel(peerCountry) }), "systemConnected", { peerCountry });
  broadcastHello();
  lobbyActions.profile.send({ country: ownCountry }, { target: peerId }).catch(() => {});
  updatePresence();
  input.focus();
}

function joinLobby() {
  if (lobbyRoom) return;
  selfPeerId = crypto.randomUUID();
  selfUserId = localStorage.getItem("friendchat:user-id") || crypto.randomUUID();
  localStorage.setItem("friendchat:user-id", selfUserId);
  const handlers = {};
  const seenMessages = new Set();
  const pool = new SimplePool();
  const secretKey = generateSecretKey();
  const publish = async (topic, payload) => {
    payload.mid = crypto.randomUUID();
    const event = finalizeEvent({
      kind: 20000,
      created_at: Math.floor(Date.now() / 1000),
      tags: [["t", topic]],
      content: JSON.stringify(payload),
    }, secretKey);
    await Promise.any(pool.publish(RELAYS, event));
  };
  lobbyActions = {};
  for (const kind of ["hello","invite","accept","reject","msg","read","typing","bye","profile","presence","friendReq"]) {
    lobbyActions[kind] = {
      send: (data, opts = {}) => publish(
        kind === "presence" ? "friendchat-presence-v1" : opts.target ? `${TOPIC_PREFIX}/inbox/${opts.target}` : `${TOPIC_PREFIX}/lobby`,
        { kind, from: selfPeerId, userId: selfUserId, data },
      ),
      onMessage: (handler) => { handlers[kind] = handler; },
    };
  }
  const connect = () => {
    pool.subscribeMany(RELAYS, { kinds: [20000], "#t": [`${TOPIC_PREFIX}/lobby`, `${TOPIC_PREFIX}/inbox/${selfPeerId}`, "friendchat-presence-v1"] }, {
      onevent: (event) => {
        let msg;
        try { msg = JSON.parse(event.content); } catch { return; }
        if (!msg || msg.from === selfPeerId || typeof msg.kind !== "string") return;
        if (msg.mid) {
          if (seenMessages.has(msg.mid)) return;
          seenMessages.add(msg.mid);
          if (seenMessages.size > 500) seenMessages.clear();
        }
        handlers[msg.kind]?.(msg.data, { peerId: msg.from, userId: msg.userId });
      },
      oneose: () => { broadcastHello(); attemptMatch(); },
    });
    lobbyRoom = { leave: async () => { pool.close(RELAYS); } };
    broadcastHello();
  };
  connect();

  lobbyActions.presence.onMessage((data, { userId }) => handlePresence(data, { userId }));
  lobbyActions.hello.onMessage((data, { peerId, userId }) => {
    lobbyPeers.set(peerId, {
      userId,
      country: /^[A-Z]{2}$/.test(data?.country || "") ? data.country : "",
      seeking: Boolean(data?.seeking),
      at: Date.now(),
    });
    updatePresence();
    attemptMatch();
  });
  lobbyActions.invite.onMessage((data, { peerId, userId }) => {
    const reject = () => lobbyActions.reject.send({ id: data?.id }, { target: peerId }).catch(() => {});
    if (mode !== "seeking" || userId === selfUserId) return reject();
    if ((recentUntil.get(userId) || 0) > Date.now()) return reject();
    if (typeof data?.id !== "string") return reject();
    const peer = lobbyPeers.get(peerId);
    if (!regionAllows(selectedRegion, data.country || peer?.country || "")) return reject();
    lobbyActions.accept.send({ id: data.id, country: ownCountry }, { target: peerId }).catch(() => {});
    enterChat({ peerId, userId, country: data.country || peer?.country || "" });
  });
  lobbyActions.accept.onMessage((data, { peerId, userId }) => {
    if (!pendingInvite || pendingInvite.id !== data?.id || !pendingInvite.peerIds?.has(peerId)) return;
    const invite = pendingInvite;
    clearTimeout(invite.timeout);
    pendingInvite = null;
    enterChat({ peerId, userId, country: data.country || invite.countries.get(peerId) || "" });
  });
  lobbyActions.reject.onMessage((data, { peerId }) => {
    if (!pendingInvite || pendingInvite.id !== data?.id) return;
    pendingInvite.peerIds?.delete(peerId);
    candidateCooldown.set(peerId, Date.now() + 3000);
    if (pendingInvite.peerIds && pendingInvite.peerIds.size === 0) {
      clearTimeout(pendingInvite.timeout);
      pendingInvite = null;
      mode = "seeking";
      broadcastHello();
      setTimeout(attemptMatch, 300);
    }
  });
  lobbyActions.profile.onMessage((data, { peerId }) => {
    if (peerId !== peerPeerId || mode !== "chatting") return;
    if (/^[A-Z]{2}$/.test(data?.country || "")) {
      peerCountry = data.country;
      peerTitle.textContent = countryLabel(peerCountry);
    }
  });
  lobbyActions.msg.onMessage((data, { peerId }) => {
    if (peerId !== peerPeerId || mode !== "chatting") return;
    const now = Date.now();
    while (incomingTimes.length && now - incomingTimes[0] > 10_000) incomingTimes.shift();
    if (incomingTimes.length >= 30) return;
    incomingTimes.push(now);
    const text = typeof data?.text === "string" ? data.text.trim() : "";
    if (!text || text.length > 1000 || typeof data.id !== "string" || data.id.length > 80) return;
    addMessage({ id: data.id, text, mine: false });
    lobbyActions?.read.send({ id: data.id }, { target: peerPeerId }).catch(() => {});
  });
  lobbyActions.read.onMessage((data, { peerId }) => {
  });
  lobbyActions.typing.onMessage((data, { peerId }) => {
    if (peerId !== peerPeerId || mode !== "chatting") return;
    typingEl.hidden = !data?.active;
    if (data?.active) messagesEl.scrollTop = messagesEl.scrollHeight;
  });
  lobbyActions.friendReq.onMessage((data, { peerId }) => onFriendRequest(data, { peerId }));
  lobbyActions.bye.onMessage((_data, { peerId }) => {
    if (peerId === peerPeerId && mode === "chatting") markPeerEnded();
  });

  clearInterval(helloTimer);
  helloTimer = setInterval(() => {
    broadcastHello();
    const cutoff = Date.now() - 12_000;
    for (const [peerId, peer] of lobbyPeers) {
      if (peer.at < cutoff) {
        lobbyPeers.delete(peerId);
        if (peerId === peerPeerId && mode === "chatting") markPeerEnded();
      }
    }
    attemptMatch();
    updatePresence();
  }, 1000);
  updatePresence();
}

async function queue() {
  await loadCountry();
  await leavePrivate(true);
  mode = "seeking";
  peerUserId = "";
  peerCountry = "";
  pendingInvite = null;
  clearMessages();
  input.disabled = false;
  sendButton.disabled = false;
  waitingText.textContent = t("waitingText");
  resetSkipButton();
  showView("waiting");
  joinLobby();
  broadcastHello();
  attemptMatch();
  updatePresence();
}

async function endToView(title, text) {
  mode = "idle";
  await leavePrivate(true);
  await leaveLobby();
  clearMessages();
  document.querySelector("#endedTitle").textContent = title;
  document.querySelector("#endedText").textContent = text;
  showView("ended");
  updatePresence();
}



// ---- Region picker: filter matching by peer region, live region counts ----
const REGION_CODES = {
  asia: "AF BD BT BN KH CN IN ID JP KZ KG LA MY MV MN MM NP KP PK PH SG KR LK TJ TH TL TM UZ VN HK MO TW CX CC IO",
  westasia: "BH CY IQ IL JO KW LB OM PS QA SA SY TR AE YE AM AZ GE DZ EG LY MA SD TN IR",
  africa: "AO BJ BW BF BI CV CM CF TD KM CG CD CI DJ GQ ER SZ ET GA GM GH GN GW KE LS LR MG MW ML MR MU MZ NA NE NG RW ST SN SC SL SO ZA SS TZ TG UG ZM ZW EH RE YT SH TF",
  europe: "AL AD AT BY BE BA BG HR CZ DK EE FI FR DE GR HU IS IE IT LV LI LT LU MT MD MC ME NL MK NO PL PT RO RU SM RS SK SI ES SE CH UA GB VA AX FO GI GG IM JE SJ",
  northamerica: "CA US GL PM BM",
  latam: "MX AG BS BB BZ CR CU DM DO SV GD GT HT HN JM NI PA KN LC VC TT AR BO BR CL CO EC GY PY PE SR UY VE AI AW BQ VG KY CW GP MQ MS PR BL MF SX TC VI FK GF",
  oceania: "AU FJ KI MH FM NR NZ PW PG WS SB TO TV VU AS CK PF GU NC NU NF MP PN TK UM WF AQ BV GS HM",
};
const REGION_KEYS = ["global", "asia", "westasia", "africa", "europe", "northamerica", "latam", "oceania"];
let selectedRegion = localStorage.getItem("friendchat:region") || "global";
if (!REGION_KEYS.includes(selectedRegion)) selectedRegion = "global";
function regionOf(code) {
  for (const key of REGION_KEYS.slice(1)) if (REGION_CODES[key].split(" ").includes(code)) return key;
  return "";
}
function regionAllows(pref, code) {
  return pref === "global" || !code || regionOf(code) === pref;
}
function regionCounts() {
  const counts = Object.fromEntries(REGION_KEYS.map((k) => [k, 0]));
  counts.global = onlineUsers.size + 1;
  const mine = regionOf(ownCountry);
  if (mine) counts[mine] += 1;
  for (const v of onlineUsers.values()) {
    const r = regionOf(v?.country || "");
    if (r) counts[r] += 1;
  }
  return counts;
}
function renderRegion() {
  const names = t("regionNames").split("|");
  document.querySelector("#regionButton").textContent = `${names[REGION_KEYS.indexOf(selectedRegion)]} ▾`;
  document.querySelector("#regionTitle").textContent = t("region");
  document.querySelector("#regionRule").textContent = t("regionRule");
  const counts = regionCounts();
  const mine = regionOf(ownCountry);
  document.querySelector("#regionBody").innerHTML = REGION_KEYS.map((key, i) => `
    <button type="button" class="region-item ${key === selectedRegion ? "on" : ""}" data-region="${key}">
      <b>${names[i]}</b>${key === selectedRegion ? `<em>${t("youHere")}</em>` : key === mine ? `<em>${t("yourRegion")}</em>` : ""}
      <span>${t("regionCount", { n: counts[key] })}</span>
    </button>`).join("");
  for (const btn of document.querySelectorAll(".region-item")) {
    btn.addEventListener("click", () => {
      selectedRegion = btn.dataset.region;
      localStorage.setItem("friendchat:region", selectedRegion);
      renderRegion();
      document.querySelector("#regionOverlay").hidden = true;
      broadcastHello();
      attemptMatch();
    });
  }
}
document.querySelector("#regionButton").addEventListener("click", () => {
  renderRegion();
  document.querySelector("#regionOverlay").hidden = false;
});
document.querySelector("#regionClose").addEventListener("click", () => {
  document.querySelector("#regionOverlay").hidden = true;
});
document.querySelector("#regionOverlay").addEventListener("click", (e) => {
  if (e.target.id === "regionOverlay") e.target.hidden = true;
});

// ---- Passport (lite): flag stamps + achievements, localStorage only ----
const CONTINENTS = [
  "DZ AO BJ BW BF BI CV CM CF TD KM CG CD CI DJ EG GQ ER SZ ET GA GM GH GN GW KE LS LR LY MG MW ML MR MU MA MZ NA NE NG RW ST SN SC SL SO ZA SS SD TZ TG TN UG ZM ZW",
  "AF AM AZ BH BD BT BN KH CN CY GE IN ID IR IQ IL JP JO KZ KW KG LA LB MY MV MN MM NP KP OM PK PS PH QA SA SG KR LK SY TJ TH TL TR TM AE UZ VN YE",
  "AL AD AT BY BE BA BG HR CZ DK EE FI FR DE GR HU IS IE IT LV LI LT LU MT MD MC ME NL MK NO PL PT RO RU SM RS SK SI ES SE CH UA GB VA",
  "AG BS BB BZ CA CR CU DM DO SV GD GT HT HN JM MX NI PA KN LC VC TT US",
  "AR BO BR CL CO EC GY PY PE SR UY VE",
  "AU FJ KI MH FM NR NZ PW PG WS SB TO TV VU",
].map((s) => s.split(" "));
const ALL_CODES = CONTINENTS.flat();
let passport = { flags: {}, chats: 0, days: [], achievements: {} };
try { passport = { ...passport, ...JSON.parse(localStorage.getItem("friendchat:passport") || "{}") }; } catch { /* fresh */ }
passport.flags = Object.fromEntries(Object.entries(passport.flags || {}).filter(([c]) => ALL_CODES.includes(c)));
let chatMsgTotal = 0, chatMine = 0, chatTheirs = 0, chatCounted = false, chatStartedAt = 0, stampCollected = false;
function savePassport() { localStorage.setItem("friendchat:passport", JSON.stringify(passport)); }
function flagEmoji(code) { return [...code].map((c) => String.fromCodePoint(127397 + c.charCodeAt(0))).join(""); }
function countryName(code) {
  try { return new Intl.DisplayNames([lang], { type: "region" }).of(code) || code; } catch { return code; }
}
function continentCount() {
  return CONTINENTS.slice(0, 6).filter((list) => list.some((c) => passport.flags[c])).length;
}
function currentStreak() {
  const days = new Set(passport.days);
  let n = 0;
  const d = new Date();
  if (!days.has(d.toISOString().slice(0, 10))) d.setDate(d.getDate() - 1);
  while (days.has(d.toISOString().slice(0, 10))) { n += 1; d.setDate(d.getDate() - 1); }
  return n;
}
function streakDays() {
  const days = [...new Set(passport.days)].sort();
  if (!days.length) return 0;
  let best = 1, run = 1;
  for (let i = 1; i < days.length; i++) {
    const diff = (Date.parse(days[i]) - Date.parse(days[i - 1])) / 86400000;
    run = diff === 1 ? run + 1 : 1;
    best = Math.max(best, run);
  }
  return best;
}
function achievementDefs() {
  const f = Object.keys(passport.flags).length, c = continentCount(), s = streakDays();
  return [
    ...[1, 5, 10, 25, 50, 100].map((n) => ({ id: `flags${n}`, label: t("achFlags", { n }), ok: f >= n, prog: `${Math.min(f, n)}/${n}` })),
    ...[2, 4, 6].map((n) => ({ id: `cont${n}`, label: t("achCont", { n }), ok: c >= n, prog: `${Math.min(c, n)}/${n}` })),
    ...[10, 100].map((n) => ({ id: `chats${n}`, label: t("achChats", { n }), ok: passport.chats >= n, prog: `${Math.min(passport.chats, n)}/${n}` })),
    ...[3, 7].map((n) => ({ id: `streak${n}`, label: t("achStreak", { n }), ok: s >= n, prog: `${Math.min(s, n)}/${n}` })),
    { id: "night", label: t("achNight"), ok: Boolean(passport.achievements.night), prog: "" },
    { id: "long", label: t("achLong"), ok: Boolean(passport.achievements.long), prog: "" },
  ];
}
function refreshAchievements() {
  const today = new Date().toISOString().slice(0, 10);
  for (const a of achievementDefs()) if (a.ok && !passport.achievements[a.id]) passport.achievements[a.id] = today;
  savePassport();
}
function passportOnChatStart() {
  chatMsgTotal = 0; chatMine = 0; chatTheirs = 0; chatCounted = false; stampCollected = false;
  chatStartedAt = Date.now();
  const hour = new Date().getHours();
  if (hour < 5) passport.achievements.night = passport.achievements.night || new Date().toISOString().slice(0, 10);
}
function passportOnMessage(mine) {
  chatMsgTotal += 1;
  if (mine) chatMine += 1; else chatTheirs += 1;
  if (!chatCounted && chatMine >= 1 && chatTheirs >= 1) {
    chatCounted = true;
    passport.chats += 1;
    const today = new Date().toISOString().slice(0, 10);
    if (!passport.days.includes(today)) passport.days.push(today);
    refreshAchievements();
  }
  if (Date.now() - chatStartedAt >= 15 * 60000) passport.achievements.long = passport.achievements.long || new Date().toISOString().slice(0, 10);
  if (!stampCollected && chatMsgTotal >= 10 && chatMine >= 3 && chatTheirs >= 3 && /^[A-Z]{2}$/.test(peerCountry) && ALL_CODES.includes(peerCountry)) {
    stampCollected = true;
    if (!passport.flags[peerCountry]) {
      passport.flags[peerCountry] = new Date().toISOString().slice(0, 10);
      toast(t("stampGot", { country: `${flagEmoji(peerCountry)} ${countryName(peerCountry)}` }));
      document.querySelector("#passportButton").textContent = t("passport");
    }
    refreshAchievements();
  }
  savePassport();
  updateAddFriendButton();
}
let passportTab = "flags";
function renderPassport() {
  document.querySelector("#passportTitle").textContent = t("passport");
  document.querySelector("#passportRule").textContent = t("passportRule");
  document.querySelector("#passportSaved").textContent = t("passportSaved");
  document.querySelector("#passportButton").textContent = t("passport");
  const f = Object.keys(passport.flags).length;
  const contNames = t("contNames").split("|");
  const achs = achievementDefs();
  const achGot = achs.filter((a) => a.ok).length;
  let html = `<div class="pp-hero">
      <div class="pp-hero-num"><strong>${f}</strong><span>/ ${ALL_CODES.length} ${t("flags")}</span></div>
      <div class="passport-bar"><i style="width:${(f / ALL_CODES.length * 100).toFixed(1)}%"></i></div>
      <div class="pp-stats">
        <div><strong>${continentCount()}/6</strong><span>${t("continents")}</span></div>
        <div><strong>${passport.chats}</strong><span>${t("realChats")}</span></div>
        <div><strong>${currentStreak()}</strong><span>${t("dayStreak")}</span></div>
        <div><strong>${streakDays()}</strong><span>${t("bestStreak")}</span></div>
      </div>
    </div>
    <div class="pp-tabs">
      <button type="button" data-tab="flags" class="${passportTab === "flags" ? "on" : ""}">${t("flags")} <em>${f}</em></button>
      <button type="button" data-tab="ach" class="${passportTab === "ach" ? "on" : ""}">${t("achievements")} <em>${achGot}/${achs.length}</em></button>
    </div>`;
  if (passportTab === "flags") {
    CONTINENTS.forEach((list, i) => {
      const got = list.filter((c) => passport.flags[c]).length;
      html += `<h3 class="passport-cont">${contNames[i]} <span>${got}/${list.length}</span></h3><div class="passport-grid">`;
      for (const code of list) {
        const date = passport.flags[code];
        const flag = `<img class="flag-img" src="https://flagcdn.com/w80/${code.toLowerCase()}.png" alt="" loading="lazy">`;
        html += date
          ? `<div class="stamp got">${flag}<b>${countryName(code)}</b><small>${t("firstMet", { date })}</small></div>`
          : `<div class="stamp">${flag}<b>${countryName(code)}</b></div>`;
      }
      html += `</div>`;
    });
  } else {
    html += `<div class="ach-grid">`;
    for (const a of achs) {
      const [cur, total] = a.prog ? a.prog.split("/").map(Number) : [a.ok ? 1 : 0, 1];
      const medal = a.id.replace(/\D/g, "") || (a.id === "night" ? "☾" : "◷");
      html += `<div class="ach ${a.ok ? "got" : ""}">
        <span class="medal">${medal}</span>
        <div class="ach-body"><b>${a.label}</b>
        ${a.ok
          ? `<small>${t("unlocked", { date: passport.achievements[a.id] || "" })}</small>`
          : `<div class="ach-bar"><i style="width:${Math.min(100, cur / total * 100)}%"></i></div><small>${cur} / ${total}</small>`}
        </div></div>`;
    }
    html += `</div>`;
  }
  document.querySelector("#passportBody").innerHTML = html;
  for (const btn of document.querySelectorAll(".pp-tabs button")) {
    btn.addEventListener("click", () => { passportTab = btn.dataset.tab; renderPassport(); });
  }
}
document.querySelector("#passportButton").addEventListener("click", () => {
  renderPassport();
  document.querySelector("#passportOverlay").hidden = false;
});
document.querySelector("#passportClose").addEventListener("click", () => {
  document.querySelector("#passportOverlay").hidden = true;
});
document.querySelector("#passportOverlay").addEventListener("click", (e) => {
  if (e.target.id === "passportOverlay") e.target.hidden = true;
});

// ---- Friends: local identity, encrypted 12h messages over public relays ----
const FRIEND_LIMIT = 10;
const FRIEND_TTL_MS = 12 * 3600 * 1000;
function hexToBytes(hex) { return Uint8Array.from(hex.match(/../g).map((h) => parseInt(h, 16))); }
function bytesToHex(bytes) { return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join(""); }
let friendSecret = null, friendPubkey = "";
try {
  const saved = localStorage.getItem("friendchat:friend-identity");
  friendSecret = saved && /^[0-9a-f]{64}$/.test(saved) ? hexToBytes(saved) : generateSecretKey();
  localStorage.setItem("friendchat:friend-identity", bytesToHex(friendSecret));
  friendPubkey = getPublicKey(friendSecret);
} catch { /* identity unavailable */ }
let friends = [];
try { friends = JSON.parse(localStorage.getItem("friendchat:friends") || "[]"); } catch { friends = []; }
if (!Array.isArray(friends)) friends = [];
friends = friends.filter((f) => f && /^[0-9a-f]{64}$/.test(f.pubkey || "")).slice(0, FRIEND_LIMIT);
let friendClearedAt = {};
try { friendClearedAt = JSON.parse(localStorage.getItem("friendchat:friend-cleared") || "{}"); } catch { friendClearedAt = {}; }
function saveCleared() { localStorage.setItem("friendchat:friend-cleared", JSON.stringify(friendClearedAt)); }
let myClears = {};
try { myClears = JSON.parse(localStorage.getItem("friendchat:my-clears") || "{}"); } catch { myClears = {}; }
let deletedMsgIds = [];
try { deletedMsgIds = JSON.parse(localStorage.getItem("friendchat:deleted-msgs") || "[]"); } catch { deletedMsgIds = []; }
function saveDeleted() { localStorage.setItem("friendchat:deleted-msgs", JSON.stringify(deletedMsgIds.slice(-200))); }
let friendSyncReady = false;
const clearResentAt = new Map();
let friendMsgs = {};
try { friendMsgs = JSON.parse(localStorage.getItem("friendchat:friend-msgs") || "{}"); } catch { friendMsgs = {}; }
const shareOnline = true;
const friendOnlineAt = new Map();
const friendTypingAt = new Map();
let activeFriend = "";
let myFriendRequest = false, peerFriendRequest = null, friendInviteUntil = 0, lastPeerPeerId = "";
const friendPool = new SimplePool();
const seenFriendEvents = new Set();
function saveFriends() { localStorage.setItem("friendchat:friends", JSON.stringify(friends)); }
function pruneFriendMsgs() {
  const now = Date.now();
  for (const key of Object.keys(friendMsgs)) {
    friendMsgs[key] = (friendMsgs[key] || []).filter((m) => m.expiresAt > now && m.at > (friendClearedAt[key] || 0)).sort((a, b) => a.at - b.at);
    if (friendMsgs[key].length > 30) {
      const dropped = friendMsgs[key].slice(0, friendMsgs[key].length - 30);
      friendMsgs[key] = friendMsgs[key].slice(-30);
      const ownDropped = dropped.filter((m) => m.mine && m.eventId).map((m) => m.eventId);
      if (ownDropped.length && friendSecret) deleteFriendEvents(ownDropped, key);
    }
    if (!friendMsgs[key].length) delete friendMsgs[key];
  }
  localStorage.setItem("friendchat:friend-msgs", JSON.stringify(friendMsgs));
}
pruneFriendMsgs();
function friendByPubkey(pubkey) { return friends.find((f) => f.pubkey === pubkey); }
function friendDisplayName(f) {
  if (f.nickname) return f.nickname;
  return /^[A-Z]{2}$/.test(f.country || "") ? t("friendFrom", { country: countryName(f.country) }) : t("friends");
}
function unreadCount(f) {
  return (friendMsgs[f.pubkey] || []).filter((m) => !m.mine && m.at > (f.lastReadAt || 0)).length;
}
function totalUnread() { return friends.reduce((n, f) => n + unreadCount(f), 0); }
function convKey(secret, pubkey) { return nip44.getConversationKey(secret, pubkey); }
function publishFriendEvent(event) {
  return Promise.allSettled(friendPool.publish(RELAYS, event));
}
async function sendFriendPayload(friend, payload) {
  const expires = Math.floor((Date.now() + FRIEND_TTL_MS) / 1000);
  const content = nip44.encrypt(JSON.stringify(payload), convKey(friendSecret, friend.pubkey));
  const mk = (kind) => finalizeEvent({
    kind,
    created_at: Math.floor(Date.now() / 1000),
    tags: [["p", friend.pubkey], ["t", "friendchat-friend-v1"], ["expiration", String(expires)]],
    content,
  }, friendSecret);
  const primary = mk(1059);
  const fallback = mk(4);
  const results = await Promise.allSettled([
    ...friendPool.publish(RELAYS, primary),
    ...friendPool.publish(RELAYS, fallback),
  ]);
  const ok = results.filter((r) => r.status === "fulfilled").length;
  if (!ok) toast(t("friendSendFailed"));
  return primary;
}
function deleteFriendEvents(eventIds, friendPubkey) {
  const ids = eventIds.filter(Boolean);
  if (!ids.length) return Promise.resolve();
  const event = finalizeEvent({
    kind: 5,
    created_at: Math.floor(Date.now() / 1000),
    tags: [...ids.map((id) => ["e", id]), ["p", friendPubkey], ["t", "friendchat-friend-v1"]],
    content: "",
  }, friendSecret);
  return publishFriendEvent(event);
}
function handleFriendEvent(event) {
  if (!event || event.pubkey === friendPubkey) return;
  if (seenFriendEvents.has(event.id)) return;
  seenFriendEvents.add(event.id);
  if (seenFriendEvents.size > 1000) seenFriendEvents.clear();
  const friend = friendByPubkey(event.pubkey);
  if (event.kind === 20000) { // friend online presence
    if (friend) {
      const wasOnline = Date.now() - (friendOnlineAt.get(event.pubkey) || 0) < 25000;
      friendOnlineAt.set(event.pubkey, Date.now());
      const myCutoff = myClears[event.pubkey] || 0;
      if (myCutoff && Date.now() - myCutoff < FRIEND_TTL_MS && (!wasOnline || Date.now() - (clearResentAt.get(event.pubkey) || 0) > 300000)) {
        clearResentAt.set(event.pubkey, Date.now());
        sendFriendPayload(friend, { type: "clear", at: myCutoff });
      }
      if (event.content === "typing") { friendTypingAt.set(event.pubkey, Date.now()); setTimeout(renderFriends, 6500); }
      renderFriends();
    }
    return;
  }
  if (!friend) return;
  if (event.kind === 5) {
    const ids = new Set(event.tags.filter((tag) => tag[0] === "e").map((tag) => tag[1]));
    const before = (friendMsgs[friend.pubkey] || []).length;
    friendMsgs[friend.pubkey] = (friendMsgs[friend.pubkey] || []).filter((m) => !ids.has(m.eventId));
    if ((friendMsgs[friend.pubkey] || []).length !== before) { pruneFriendMsgs(); renderFriends(); }
    return;
  }
  if (event.kind !== 1059 && event.kind !== 4) return;
  const expTag = event.tags.find((tag) => tag[0] === "expiration");
  const expiresAt = expTag ? Number(expTag[1]) * 1000 : event.created_at * 1000 + FRIEND_TTL_MS;
  if (expiresAt <= Date.now()) return;
  let payload;
  try { payload = JSON.parse(nip44.decrypt(event.content, convKey(friendSecret, event.pubkey))); } catch { return; }
  if (payload?.type === "clear") {
    const cutoff = Number(payload.at) || Date.now();
    friendClearedAt[friend.pubkey] = Math.max(friendClearedAt[friend.pubkey] || 0, cutoff);
    saveCleared();
    const mine = (friendMsgs[friend.pubkey] || []).filter((m) => m.mine && m.at <= cutoff);
    friendMsgs[friend.pubkey] = (friendMsgs[friend.pubkey] || []).filter((m) => m.at > cutoff);
    deleteFriendEvents(mine.map((m) => m.eventId), friend.pubkey);
    pruneFriendMsgs(); renderFriends();
    return;
  }
  if (payload?.type === "del" && payload.id) {
    if (!deletedMsgIds.includes(payload.id)) { deletedMsgIds.push(payload.id); saveDeleted(); }
    friendMsgs[friend.pubkey] = (friendMsgs[friend.pubkey] || []).filter((m) => m.id !== payload.id);
    pruneFriendMsgs(); renderFriends(); return;
  }
  if (payload?.type !== "msg" || typeof payload.text !== "string" || !payload.text.trim()) return;
  if ((Number(payload.at) || event.created_at * 1000) <= (friendClearedAt[friend.pubkey] || 0)) return;
  if (payload.id && deletedMsgIds.includes(payload.id)) return;
  const list = friendMsgs[friend.pubkey] || (friendMsgs[friend.pubkey] = []);
  if (list.some((m) => m.eventId === event.id || (payload.id && m.id === payload.id))) return;
  list.push({ id: payload.id || event.id, eventId: event.id, mine: false, text: payload.text.slice(0, 1000), at: Number(payload.at) || event.created_at * 1000, expiresAt });
  list.sort((a, b) => a.at - b.at);
  if (activeFriend === friend.pubkey && !document.querySelector("#friendPane").hidden) {
    friend.lastReadAt = Date.now(); saveFriends();
  }
  pruneFriendMsgs(); renderFriends();
}
let friendSubs = [];
function subscribeFriends() {
  for (const sub of friendSubs) { try { sub.close(); } catch { /* already closed */ } }
  friendSubs = [
    friendPool.subscribeMany(RELAYS,
      { kinds: [1059, 4, 5], "#p": [friendPubkey], "#t": ["friendchat-friend-v1"], since: Math.floor((Date.now() - FRIEND_TTL_MS) / 1000) },
      { onevent: handleFriendEvent }),
    friendPool.subscribeMany(RELAYS,
      { kinds: [20000], "#p": [friendPubkey], "#t": ["friendchat-friend-presence-v1"] },
      { onevent: handleFriendEvent }),
  ];
}
function startFriends() {
  if (!friendPubkey) return;
  subscribeFriends();
  setTimeout(() => { friendSyncReady = true; renderFriends(); }, 2500);
  setInterval(subscribeFriends, 60000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) subscribeFriends(); });
  const announce = () => {
    if (!shareOnline || !friends.length) return;
    const event = finalizeEvent({
      kind: 20000,
      created_at: Math.floor(Date.now() / 1000),
      tags: [...friends.map((f) => ["p", f.pubkey]), ["t", "friendchat-friend-presence-v1"]],
      content: "online",
    }, friendSecret);
    publishFriendEvent(event);
  };
  announce();
  setInterval(announce, 10000);
  setInterval(() => { pruneFriendMsgs(); renderFriends(); }, 30000);
}
function addFriendRecord(pubkey, country) {
  if (!/^[0-9a-f]{64}$/.test(pubkey || "") || pubkey === friendPubkey) return false;
  if (friendByPubkey(pubkey)) return true;
  if (friends.length >= FRIEND_LIMIT) { toast(t("friendFull")); return false; }
  friends.push({ pubkey, country: /^[A-Z]{2}$/.test(country || "") ? country : "", nickname: "", addedAt: Date.now(), lastReadAt: Date.now() });
  saveFriends(); renderFriends();
  return true;
}
function friendUnlocked() { return chatMsgTotal >= 10 && chatMine >= 3 && chatTheirs >= 3; }
function updateAddFriendButton() {
  const btn = document.querySelector("#addFriendButton");
  if (!btn) return;
  const inChat = mode === "chatting";
  const inGrace = mode === "ended" && Date.now() < friendInviteUntil;
  if ((!inChat && !inGrace) || !friendUnlocked()) { btn.hidden = true; return; }
  btn.hidden = false;
  if (peerFriendRequest?.pubkey && friendByPubkey(peerFriendRequest.pubkey)) {
    btn.textContent = t("friendAdded"); btn.disabled = true;
  } else if (friends.length >= FRIEND_LIMIT) {
    btn.textContent = t("friendFull"); btn.disabled = true;
  } else if (myFriendRequest && !peerFriendRequest) {
    btn.textContent = t("friendWaiting"); btn.disabled = true;
  } else {
    btn.textContent = t("addFriend"); btn.disabled = false;
  }
}
function maybeCompleteFriendship() {
  if (!myFriendRequest || !peerFriendRequest) return;
  if (addFriendRecord(peerFriendRequest.pubkey, peerFriendRequest.country || peerCountry)) {
    toast(t("friendAdded"));
  }
  updateAddFriendButton();
}
function onFriendRequest(data, { peerId }) {
  const target = mode === "chatting" ? peerPeerId : lastPeerPeerId;
  if (peerId !== target) return;
  if (!/^[0-9a-f]{64}$/.test(data?.pubkey || "")) return;
  peerFriendRequest = { pubkey: data.pubkey, country: data.country || "" };
  if (!myFriendRequest) toast(t("friendInvite"));
  maybeCompleteFriendship();
  updateAddFriendButton();
}
function resetFriendHandshake() {
  myFriendRequest = false; peerFriendRequest = null; friendInviteUntil = 0;
  updateAddFriendButton();
}
function formatRemaining(expiresAt) {
  const ms = Math.max(0, expiresAt - Date.now());
  const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function renderFriends() {
  const btn = document.querySelector("#friendsButton");
  if (btn) btn.textContent = `${t("friends")}${friends.length ? ` ${friends.length}/${FRIEND_LIMIT}` : ""}${totalUnread() ? ` · ${totalUnread()}` : ""}`;
  const rail = document.querySelector("#railFriends");
  if (rail) rail.innerHTML = `${escapeHtml(t("friends"))}${totalUnread() ? `<span class="rail-badge">${totalUnread()}</span>` : ""}`;
  const strangerRail = document.querySelector("#railStranger");
  if (strangerRail) strangerRail.textContent = t("strangerTab");
  document.querySelector("#friendRename").textContent = t("renameFriend");
  document.querySelector("#friendClear").textContent = t("clearChat");
  document.querySelector("#friendRemove").textContent = t("removeFriend");
  document.querySelector("#friendSend").textContent = t("send");
  document.querySelector("#friendInput").placeholder = t("friendPlaceholder");
  const list = document.querySelector("#railFriendList");
  if (list) {
    if (!friends.length) {
      list.innerHTML = `<p class="friend-rule">${escapeHtml(t("friendEmpty"))}</p>`;
    } else {
      list.innerHTML = friends.map((f) => {
        const online = Date.now() - (friendOnlineAt.get(f.pubkey) || 0) < 25000;
        const unread = unreadCount(f);
        const flag = /^[A-Z]{2}$/.test(f.country || "") ? `<img src="https://flagcdn.com/w80/${f.country.toLowerCase()}.png" alt="">` : "";
        return `<button type="button" class="rail-friend-item ${f.pubkey === activeFriend ? "on" : ""}" data-friend="${f.pubkey}">
          <span class="online-dot ${online ? "on" : ""}"></span>${flag}
          <span class="fname">${escapeHtml(friendDisplayName(f))}</span>
          ${unread ? `<span class="unread-badge">${unread}</span>` : ""}</button>`;
      }).join("");
      for (const el of list.querySelectorAll(".rail-friend-item")) {
        el.addEventListener("click", () => { showPane("friends"); openFriendChat(el.dataset.friend); });
      }
    }
  }
  renderFriendChat();
}
function renderFriendChat() {
  const col = document.querySelector("#friendChatCol");
  const friend = friendByPubkey(activeFriend);
  if (!friend) { col.hidden = true; document.querySelector("#friendPane").classList.remove("chatting"); return; }
  col.hidden = false;
  document.querySelector("#friendPane").classList.add("chatting");
  document.querySelector("#friendTitle").textContent = friendDisplayName(friend);
  const online = Date.now() - (friendOnlineAt.get(friend.pubkey) || 0) < 25000;
  const typing = Date.now() - (friendTypingAt.get(friend.pubkey) || 0) < 6000;
  document.querySelector("#friendStatus").textContent = typing ? t("typing") : online ? t("connected") : t("friendRule");
  document.querySelector("#friendAvatar").textContent = (friendDisplayName(friend) || "?").slice(0, 1);
  const box = document.querySelector("#friendMessages");
  const msgs = friendSyncReady ? (friendMsgs[friend.pubkey] || []).filter((m) => m.expiresAt > Date.now()) : [];
  box.innerHTML = msgs.map((m) => `<div class="bubble-wrap ${m.mine ? "mine" : "theirs"}">
      <div class="bubble">${escapeHtml(m.text)}</div>
      <div class="meta">${escapeHtml(t("friendExpires", { time: formatRemaining(m.expiresAt) }))}${m.mine ? `<button type="button" class="del-msg" data-del="${m.eventId}">${escapeHtml(t("deleteMsg"))}</button>` : ""}</div>
    </div>`).join("");
  for (const el of box.querySelectorAll("[data-del]")) {
    el.addEventListener("click", async () => {
      const eventId = el.dataset.del;
      const rec = (friendMsgs[friend.pubkey] || []).find((m) => m.eventId === eventId);
      if (rec?.id && !deletedMsgIds.includes(rec.id)) { deletedMsgIds.push(rec.id); saveDeleted(); }
      friendMsgs[friend.pubkey] = (friendMsgs[friend.pubkey] || []).filter((m) => m.eventId !== eventId);
      pruneFriendMsgs(); renderFriends();
      await deleteFriendEvents([eventId], friend.pubkey);
      if (rec?.id) await sendFriendPayload(friend, { type: "del", id: rec.id, at: Date.now() });
    });
  }
  box.scrollTop = box.scrollHeight;
}
function openFriendChat(pubkey) {
  activeFriend = pubkey;
  const friend = friendByPubkey(pubkey);
  if (friend) { friend.lastReadAt = Date.now(); saveFriends(); }
  renderFriends();
}
function showPane(which) {
  document.querySelector("#strangerPane").hidden = which !== "stranger";
  document.querySelector("#friendPane").hidden = which !== "friends";
  document.querySelector("#railStranger").classList.toggle("on", which === "stranger");
  document.querySelector("#railFriends").classList.toggle("on", which === "friends");
  if (which === "friends") {
    if (!activeFriend && friends.length) activeFriend = friends[0].pubkey;
    renderFriends();
  }
}
function contactBlocked(text) {
  const withoutEmail = text.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, " ");
  if (/(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|io|xyz|me|gg|tv|co|app|dev|social|pages\.dev)\b)/i.test(withoutEmail)) return true;
  if (/(\+?\d[\s\-()]*){8,}\d/.test(withoutEmail)) return true;
  if (/(^|\s)@[A-Za-z0-9_]{3,}/.test(withoutEmail)) return true;
  return false;
}
document.querySelector("#friendsButton").addEventListener("click", () => {
  showView("chat"); showPane("friends"); renderFriends();
});
let friendListOpen = true;
document.querySelector("#railFriends").addEventListener("click", () => {
  const list = document.querySelector("#railFriendList");
  const inFriends = !document.querySelector("#friendPane").hidden;
  if (inFriends) { friendListOpen = !friendListOpen; list.hidden = !friendListOpen; }
  else { friendListOpen = true; list.hidden = false; showPane("friends"); }
});
document.querySelector("#railStranger").addEventListener("click", () => {
  if (mode === "chatting" || mode === "ended") showPane("stranger");
  else queue();
});
document.querySelector("#friendBack").addEventListener("click", () => {
  activeFriend = ""; renderFriends();
});
document.querySelector("#friendMenuBtn").addEventListener("click", () => {
  const menu = document.querySelector("#friendMenu");
  menu.hidden = !menu.hidden;
});
document.querySelector("#friendRename").addEventListener("click", () => {
  const friend = friendByPubkey(activeFriend);
  if (!friend) return;
  const name = prompt(t("renameFriend"), friend.nickname || "");
  if (name !== null) { friend.nickname = name.trim().slice(0, 30); saveFriends(); renderFriends(); }
});
document.querySelector("#friendClear").addEventListener("click", async () => {
  const friend = friendByPubkey(activeFriend);
  if (!friend) return;
  const mine = (friendMsgs[friend.pubkey] || []).filter((m) => m.mine);
  const cutoff = Date.now();
  friendClearedAt[friend.pubkey] = cutoff; saveCleared(); myClears[friend.pubkey] = cutoff; localStorage.setItem("friendchat:my-clears", JSON.stringify(myClears));
  friendMsgs[friend.pubkey] = [];
  pruneFriendMsgs(); renderFriends();
  await deleteFriendEvents(mine.map((m) => m.eventId), friend.pubkey);
  await sendFriendPayload(friend, { type: "clear", at: cutoff });
});
const CONFIRM_WORDS = { en:["Confirm","Cancel"], "zh-CN":["确定","取消"], "zh-TW":["確定","取消"], es:["Confirmar","Cancelar"], pt:["Confirmar","Cancelar"], fr:["Confirmer","Annuler"], ja:["確定","キャンセル"], ar:["تأكيد","إلغاء"] };
document.querySelector("#friendRemove").addEventListener("click", () => {
  if (!friendByPubkey(activeFriend)) return;
  const words = CONFIRM_WORDS[lang] || CONFIRM_WORDS.en;
  document.querySelector("#removeConfirmText").textContent = t("confirmRemove");
  document.querySelector("#removeConfirmYes").textContent = words[0];
  document.querySelector("#removeConfirmNo").textContent = words[1];
  document.querySelector("#removeConfirm").hidden = false;
});
document.querySelector("#removeConfirmNo").addEventListener("click", () => {
  document.querySelector("#removeConfirm").hidden = true;
});
document.querySelector("#removeConfirmYes").addEventListener("click", async () => {
  document.querySelector("#removeConfirm").hidden = true;
  const friend = friendByPubkey(activeFriend);
  if (!friend) return;
  const mine = (friendMsgs[friend.pubkey] || []).filter((m) => m.mine);
  const cutoff = Date.now();
  friendClearedAt[friend.pubkey] = cutoff; saveCleared();
  myClears[friend.pubkey] = cutoff; localStorage.setItem("friendchat:my-clears", JSON.stringify(myClears));
  delete friendMsgs[friend.pubkey];
  friends = friends.filter((f) => f.pubkey !== friend.pubkey);
  activeFriend = "";
  saveFriends(); pruneFriendMsgs(); renderFriends();
  await deleteFriendEvents(mine.map((m) => m.eventId), friend.pubkey);
  await sendFriendPayload(friend, { type: "clear", at: cutoff });
});
let lastFriendTypingSent = 0;
document.querySelector("#friendInput").addEventListener("input", (e) => {
  const friend = friendByPubkey(activeFriend);
  if (!friend || !e.target.value || Date.now() - lastFriendTypingSent < 2500) return;
  lastFriendTypingSent = Date.now();
  publishFriendEvent(finalizeEvent({
    kind: 20000, created_at: Math.floor(Date.now() / 1000),
    tags: [["p", friend.pubkey], ["t", "friendchat-friend-presence-v1"]], content: "typing",
  }, friendSecret));
});
function autoGrow(el) {
  el.style.height = "auto";
  const line = parseFloat(getComputedStyle(el).lineHeight) || 22;
  el.style.height = Math.min(el.scrollHeight, line * 5 + 20) + "px";
  el.style.overflowY = el.scrollHeight > line * 5 + 20 ? "auto" : "hidden";
}
for (const sel of ["#friendInput", "#messageInput"]) {
  const el = document.querySelector(sel);
  if (el) el.addEventListener("input", () => autoGrow(el));
}
document.querySelector("#friendComposer").addEventListener("submit", async (event) => {
  event.preventDefault();
  const friend = friendByPubkey(activeFriend);
  const inputEl = document.querySelector("#friendInput");
  const text = inputEl.value.trim();
  if (!friend || !text) return;
  if (contactBlocked(text)) { toast(t("friendBlocked")); return; }
  inputEl.value = ""; autoGrow(inputEl);
  const payload = { type: "msg", id: crypto.randomUUID(), text, at: Date.now() };
  const list = friendMsgs[friend.pubkey] || (friendMsgs[friend.pubkey] = []);
  const record = { id: payload.id, eventId: "", mine: true, text, at: payload.at, expiresAt: payload.at + FRIEND_TTL_MS };
  list.push(record);
  pruneFriendMsgs(); renderFriends();
  sendFriendPayload(friend, payload).then((sent) => { record.eventId = sent.id; pruneFriendMsgs(); });
});
document.querySelector("#friendInput").addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    document.querySelector("#friendComposer").requestSubmit();
  }
});
document.querySelector("#addFriendButton").addEventListener("click", async () => {
  const target = mode === "chatting" ? peerPeerId : lastPeerPeerId;
  if (!target || !lobbyActions) return;
  if (friends.length >= FRIEND_LIMIT) { toast(t("friendFull")); return; }
  myFriendRequest = true;
  updateAddFriendButton();
  await lobbyActions.friendReq.send({ pubkey: friendPubkey, country: ownCountry }, { target }).catch(() => {});
  maybeCompleteFriendship();
});


function applyLanguage(next) {
  lang = LANGUAGES.includes(next) ? next : "en";
  localStorage.setItem("friendchat:language", lang);
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
  languageSelect.value = lang;
  languageSelect.setAttribute("aria-label", t("languageLabel"));
  document.querySelector('meta[name="description"]').setAttribute("content", t("metaDescription"));
  const set = (selector, key) => { const el = document.querySelector(selector); if (el) el.textContent = t(key); };
  set("#languageLabel", "languageLabel");
  set("#eyebrow", "eyebrow");
  document.querySelector("#heroTitle").innerHTML = t("hero");
  set("#lede", "lede");
  for (const key of ["p1t","p1s","p2t","p2s","p3t","p3s"]) set(`#${key}`, key);
  set("#consentText", "consent");
  set("#startButton", "start");
  set("#fineprint", "fineprint");
  set("#waitingTitle", "waitingTitle");
  waitingText.textContent = mode === "inviting" ? t("connectingText") : t("waitingText");
  set("#cancelButton", "cancel");
  peerTitle.textContent = countryLabel(peerCountry);
  chatStatus.textContent = mode === "ended" ? t("peerLeftStatus") : t("connected");
  typingEl.textContent = t("typing");
  set("#inputLabel", "inputLabel");
  input.placeholder = t("inputPlaceholder");
  set("#sendButton", "send");
  set("#endedTitle", "endedTitle");
  set("#endedText", "endedText");
  set("#againButton", "again");
  set("#homeButton", "home");
  skipButton.textContent = skipArmed ? t("confirmSkip") : (mode === "ended" ? t("next") : t("skip"));
  for (const el of messagesEl.querySelectorAll(".system[data-i18n-key]")) {
    let vars = {};
    try { vars = JSON.parse(el.dataset.i18nVars || "{}"); } catch { vars = {}; }
    if (vars.peerCountry !== undefined) vars = { peer: countryLabel(vars.peerCountry) };
    el.textContent = t(el.dataset.i18nKey, vars);
  }
  updatePresence();
  renderPassport();
  renderRegion();
  renderFriends();
  updateAddFriendButton();
}
languageSelect.addEventListener("change", () => applyLanguage(languageSelect.value));
applyLanguage(lang);

consent.addEventListener("change", () => { startButton.disabled = !consent.checked; });
startButton.addEventListener("click", queue);
document.querySelector("#cancelButton").addEventListener("click", async () => {
  mode = "idle";
  pendingInvite = null;
  await leaveLobby();
  showView("landing");
  updatePresence();
});
document.querySelector("#againButton").addEventListener("click", queue);
document.querySelector("#homeButton").addEventListener("click", () => showView("landing"));

function skipOrNext() {
  if (mode === "ended") {
    queue();
    return;
  }
  if (mode !== "chatting") return;
  if (!skipArmed) {
    skipArmed = true;
    skipButton.textContent = t("confirmSkip");
    clearTimeout(skipTimer);
    skipTimer = setTimeout(resetSkipButton, 3000);
    return;
  }
  if (peerUserId) recentUntil.set(peerUserId, Date.now() + RECENT_COOLDOWN_MS);
  resetSkipButton();
  queue();
}
skipButton.addEventListener("click", skipOrNext);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !views.chat.hidden) skipOrNext();
});

function resizeInput() {
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, 128)}px`;
}
input.addEventListener("input", () => {
  resizeInput();
  const now = Date.now();
  if (now - lastTypingSent > 1200) {
    lobbyActions?.typing.send({ active: input.value.length > 0 }, { target: peerPeerId }).catch(() => {});
    lastTypingSent = now;
  }
  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => {
    lobbyActions?.typing.send({ active: false }, { target: peerPeerId }).catch(() => {});
  }, 1600);
});
input.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    document.querySelector("#composer").requestSubmit();
  }
});
document.querySelector("#composer").addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = input.value.trim();
  if (!text || mode !== "chatting" || !lobbyActions) return;
  const id = crypto.randomUUID();
  addMessage({ id, text, mine: true });
  input.value = "";
  autoGrow(input);
  resizeInput();
  try {
    await lobbyActions.msg.send({ id, text }, { target: peerPeerId });
    await lobbyActions.typing.send({ active: false }, { target: peerPeerId });
  } catch {
    const record = messageRecords.get(id);
    if (record) record.meta.textContent = t("sendFailed");
  }
  input.focus();
});

window.addEventListener("beforeunload", () => {
  lobbyRoom?.leave().catch(() => {});
});

loadCountry();
joinLobby();
startPresence();
startFriends();
renderFriends();
updatePresence();
