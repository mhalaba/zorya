/**
 * Anonymous Web Push — subscription + watched voivodeships/gminy, no accounts:
 * - SSRF-safe Web Push host allowlist & base64url key validation;
 * - SQLite WAL persistence (`state-db.mjs`) + legacy `push-subs.json` sync & LRU eviction at `MAX_SUBS`;
 * - Server-side Quiet Hours (`Europe/Warsaw`) — suppresses `watch` (UWAGA) at night while always delivering `priority`;
 * - All-Clear (`ODWOŁANIE`) notifications after 15 minutes of sustained calm following an active alert;
 * - Self-test notification (`sendTestPush`) so users (especially on iOS PWA) can verify delivery immediately.
 */

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { VOIV } from "./fusion.mjs";
import { gminaById, powiatById } from "./admin.mjs";
import {
  isStateDbOpen,
  loadPushSubsFromDb,
  migrateLegacyPushSubs,
  removePushSubsFromDb,
  savePushSubToDb,
  updatePushSubRuntimeInDb,
} from "./state-db.mjs";

const require = createRequire(import.meta.url);
const webpush = require("web-push");

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const dataDir = process.env.ZORYA_DATA_DIR || root;
fs.mkdirSync(dataDir, { recursive: true });
const vapidPath = path.join(dataDir, "vapid.json");
const subsPath = path.join(dataDir, "push-subs.json");
const COOLDOWN_MS = 10 * 60 * 1000;
/** Gmina places follow their powiat's level, which crosses thresholds more often than a voivodeship's: rarer repeats. */
const GMINA_COOLDOWN_MS = 30 * 60 * 1000;
/** Sustained calm required after an alert before sending an "ODWOŁANIE" (all-clear) push. */
export const CLEAR_HOLD_MS = 15 * 60 * 1000;
const MAX_SUBS = 10_000;
const VOIV_IDS = new Set(VOIV.map((v) => v.id));
const TTL_S = { priority: 15 * 60, watch: 30 * 60, clear: 30 * 60 };
const SEND_CONCURRENCY = 16;
const SEND_TIMEOUT_MS = 10_000;

// Browser push services only — the server POSTs to this URL, so an arbitrary endpoint would be an SSRF hole.
const PUSH_HOSTS = [
  "fcm.googleapis.com",
  "android.googleapis.com",
  "updates.push.services.mozilla.com",
  "web.push.apple.com",
  ".push.apple.com",
  ".notify.windows.com",
];

export function isPushEndpoint(endpoint) {
  let u;
  try {
    u = new URL(String(endpoint));
  } catch {
    return false;
  }
  if (u.protocol !== "https:") return false;
  return PUSH_HOSTS.some((h) => (h.startsWith(".") ? u.hostname.endsWith(h) : u.hostname === h));
}

function loadVapid() {
  if (fs.existsSync(vapidPath)) {
    return JSON.parse(fs.readFileSync(vapidPath, "utf8"));
  }
  const keys = webpush.generateVAPIDKeys();
  fs.writeFileSync(vapidPath, JSON.stringify(keys, null, 2));
  return keys;
}

const vapid = loadVapid();
webpush.setVapidDetails(process.env.VAPID_SUBJECT || "mailto:zorya-watch@localhost", vapid.publicKey, vapid.privateKey);

let subs = [];
function loadInitialSubs() {
  if (isStateDbOpen()) {
    migrateLegacyPushSubs(subsPath);
    const fromDb = loadPushSubsFromDb();
    if (fromDb) {
      subs = fromDb;
      return;
    }
  }
  try {
    if (fs.existsSync(subsPath)) {
      const saved = JSON.parse(fs.readFileSync(subsPath, "utf8"));
      subs = Array.isArray(saved) ? saved.filter((s) => s?.subscription?.endpoint) : [];
    }
  } catch {
    subs = [];
  }
}
loadInitialSubs();

function saveSubsJson() {
  const tmp = `${subsPath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(subs));
  fs.renameSync(tmp, subsPath);
}

export function pushPublicKey() {
  return vapid.publicKey;
}

const B64URL = /^[A-Za-z0-9_-]+=*$/;
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function cleanQuiet(q) {
  if (!q || typeof q !== "object") return null;
  const from = String(q.from || "").trim();
  const to = String(q.to || "").trim();
  if (!HHMM.test(from) || !HHMM.test(to)) return null;
  return { enabled: q.enabled !== false, from, to };
}

const WARSAW_HM = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Warsaw",
  hourCycle: "h23",
  hour: "2-digit",
  minute: "2-digit",
});

/** True when `now` falls inside the subscriber's Warsaw-time quiet window (suppresses `watch`, never `priority`). */
export function isQuietNow(quiet, now = Date.now()) {
  if (!quiet || quiet.enabled === false || !HHMM.test(quiet.from) || !HHMM.test(quiet.to)) return false;
  const [fh, fm] = quiet.from.split(":").map(Number);
  const [th, tm] = quiet.to.split(":").map(Number);
  const fromMin = fh * 60 + fm;
  const toMin = th * 60 + tm;
  if (fromMin === toMin) return false;
  const parts = Object.fromEntries(WARSAW_HM.formatToParts(new Date(now)).map((p) => [p.type, p.value]));
  const curMin = Number(parts.hour) * 60 + Number(parts.minute);
  return fromMin < toMin ? curMin >= fromMin && curMin < toMin : curMin >= fromMin || curMin < toMin;
}

export function validateSubscription(subscription) {
  if (!subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) {
    throw new Error("zły endpoint");
  }
  const { endpoint } = subscription;
  const { p256dh, auth } = subscription.keys;
  if (typeof endpoint !== "string" || endpoint.length > 1024 || !isPushEndpoint(endpoint)) {
    throw new Error("endpoint spoza usług Web Push");
  }
  if (typeof p256dh !== "string" || p256dh.length < 80 || p256dh.length > 100 || !B64URL.test(p256dh)) {
    throw new Error("zły klucz p256dh");
  }
  if (typeof auth !== "string" || auth.length < 16 || auth.length > 32 || !B64URL.test(auth)) {
    throw new Error("zły klucz auth");
  }
  return {
    endpoint,
    expirationTime: Number.isFinite(subscription.expirationTime) ? subscription.expirationTime : null,
    keys: { p256dh, auth },
  };
}

export function upsertPushSub(body, now = Date.now()) {
  const cleanSub = validateSubscription(body?.subscription);
  if (!Array.isArray(body.places)) throw new Error("places musi być tablicą");

  const prev = subs.find((s) => s.subscription.endpoint === cleanSub.endpoint);
  const places = body.places
    .slice(0, 8)
    .map((p) => {
      const base = {
        notifyWatch: !!p?.notifyWatch,
        notifyPriority: p?.notifyPriority !== false,
        name: String(p?.name || "").slice(0, 80),
      };
      const g = p?.gmina ? gminaById(String(p.gmina).replace(/\D/g, "").slice(0, 7)) : null;
      if (g) return { ...base, gmina: g.id, powiat: g.pow, voivodeship: g.woj, name: base.name || g.name };
      return { ...base, voivodeship: String(p?.voivodeship || "").slice(0, 40) };
    })
    .filter((p) => p.gmina || VOIV_IDS.has(p.voivodeship));

  subs = subs.filter((s) => s.subscription.endpoint !== cleanSub.endpoint);
  if (places.length) {
    // Evict oldest unrefreshed subscription rather than refusing real users when MAX_SUBS is reached.
    while (subs.length >= MAX_SUBS) {
      const evicted = subs.shift();
      if (evicted && isStateDbOpen()) removePushSubsFromDb([evicted.subscription.endpoint]);
    }
    const entry = {
      subscription: cleanSub,
      places,
      lang: body.lang === "en" ? "en" : "pl",
      quiet: cleanQuiet(body.quiet),
      notifyClear: body.notifyClear !== false,
      last: prev?.last || {},
      active: prev?.active || {},
      created_at: prev?.created_at || now,
      updated_at: now,
    };
    subs.push(entry);
    if (isStateDbOpen()) savePushSubToDb(entry, MAX_SUBS, now);
  } else if (prev && isStateDbOpen()) {
    removePushSubsFromDb([cleanSub.endpoint]);
  }
  saveSubsJson();
  return { ok: true, watching: places.length };
}

export function removePushSub(endpoint) {
  if (typeof endpoint !== "string" || !endpoint) return;
  const before = subs.length;
  subs = subs.filter((s) => s.subscription.endpoint !== endpoint);
  if (subs.length !== before) {
    if (isStateDbOpen()) removePushSubsFromDb([endpoint]);
    saveSubsJson();
  }
}

function clearJob(sub, placeKey, labelName, url, now) {
  const act = sub.active?.[placeKey];
  if (!act) return { job: null, changed: false };
  let changed = false;
  if (!act.calmSince) {
    act.calmSince = now;
    changed = true;
  }
  if (now - act.calmSince < CLEAR_HOLD_MS) return { job: null, changed };
  delete sub.active[placeKey];
  changed = true;
  if (sub.notifyClear === false) return { job: null, changed };
  const en = sub.lang === "en";
  const word = en ? "ALL CLEAR" : "ODWOŁANIE";
  const safeTopic = `z-${placeKey.replace(/[^A-Za-z0-9_-]/g, "-")}-clr`.slice(0, 32);
  return {
    changed,
    job: {
      sub,
      level: "clear",
      topic: safeTopic,
      payload: JSON.stringify({
        title: `Zorya · ${labelName} · ${word}`,
        body: en
          ? "Threat level returned to calm for at least 15 minutes."
          : "Poziom zagrożenia wrócił do spokoju (brak sygnałów od 15 min).",
        level: "odwolanie",
        tag: `zorya-${placeKey}-clear`,
        url,
      }),
    },
  };
}

/** Build notification jobs for one state tick (pure over `subs`, exported for deterministic unit testing). */
export function buildPushJobs(state, now = Date.now(), targetSubs = subs) {
  if (!targetSubs.length || !state?.voivodeships) return { jobs: [], dirtySubs: [] };
  const byId = Object.fromEntries(state.voivodeships.map((v) => [v.id, v]));
  const pow = new Map(
    (state.powiaty?.list || []).map(([id, l, pts, w, km]) => [
      id,
      { level: l === "p" ? "priority" : "watch", points: pts, why: String(state.powiaty.why[w] || "").replace("{km}", km ?? "?") },
    ])
  );
  const jobs = [];
  const dirtySubs = new Set();

  for (const sub of targetSubs) {
    if (!sub.places?.length) continue;
    const quietActive = isQuietNow(sub.quiet, now);
    sub.last = sub.last || {};
    sub.active = sub.active || {};

    for (const place of sub.places) {
      if (place.gmina) {
        const placeKey = `p:${place.powiat}`;
        const p = pow.get(place.powiat);
        const url = `/app/mapa?g=${place.gmina}`;
        if (!p || (p.level !== "priority" && p.level !== "watch")) {
          const res = clearJob(sub, placeKey, place.name, url, now);
          if (res.changed) dirtySubs.add(sub);
          if (res.job) jobs.push(res.job);
          continue;
        }
        if (sub.active[placeKey]?.calmSince) {
          sub.active[placeKey].calmSince = null;
          dirtySubs.add(sub);
        }
        const priority = p.level === "priority" && place.notifyPriority;
        const watch = p.level === "watch" && place.notifyWatch && !quietActive;
        if (!priority && !watch) continue;
        const level = priority ? "priority" : "watch";
        const coolKey = `${placeKey}:${level}`;
        if ((sub.last[coolKey] ?? 0) > now - GMINA_COOLDOWN_MS) continue;
        sub.last[coolKey] = now;
        sub.active[placeKey] = { level, since: sub.active[placeKey]?.since || now, calmSince: null };
        dirtySubs.add(sub);

        const en = sub.lang === "en";
        const powLabel = powiatById(place.powiat)?.label || place.powiat;
        const lvlWord = level === "priority" ? (en ? "PRIORITY" : "PRIORYTET") : en ? "WATCH" : "UWAGA";
        jobs.push({
          sub,
          level,
          topic: `z-p${place.powiat}-${level}`.slice(0, 32),
          payload: JSON.stringify({
            title: `Zorya · ${place.name} · ${lvlWord}`,
            body: `${powLabel}: ${Number(p.points).toFixed(1)} ${en ? "pts" : "pkt"}${p.why ? ` — ${p.why}` : ""}`,
            level,
            tag: `zorya-p${place.powiat}-${level}`,
            url,
          }),
        });
        continue;
      }

      const v = byId[place.voivodeship];
      if (!v) continue;
      const placeKey = v.id;
      const en = sub.lang === "en";
      const name = place.name || (en ? v.nameEn : v.name);
      if (v.level !== "priority" && v.level !== "watch") {
        const res = clearJob(sub, placeKey, name, "/app/mapa", now);
        if (res.changed) dirtySubs.add(sub);
        if (res.job) jobs.push(res.job);
        continue;
      }
      if (sub.active[placeKey]?.calmSince) {
        sub.active[placeKey].calmSince = null;
        dirtySubs.add(sub);
      }
      const priority = v.level === "priority" && place.notifyPriority;
      const watch = v.level === "watch" && place.notifyWatch && !quietActive;
      if (!priority && !watch) continue;
      const level = priority ? "priority" : "watch";
      const coolKey = `${v.id}:${level}`;
      if ((sub.last[coolKey] ?? 0) > now - COOLDOWN_MS) continue;
      sub.last[coolKey] = now;
      sub.active[placeKey] = { level, since: sub.active[placeKey]?.since || now, calmSince: null };
      dirtySubs.add(sub);

      const why = en ? v.whyEn : v.whyPl;
      const lvlWord = level === "priority" ? (en ? "PRIORITY" : "PRIORYTET") : en ? "WATCH" : "UWAGA";
      jobs.push({
        sub,
        level,
        topic: `z-${v.id}-${level}`.slice(0, 32),
        payload: JSON.stringify({
          title: `Zorya · ${en ? v.nameEn : v.name} · ${lvlWord}`,
          body: `${Number(v.points).toFixed(1)} ${en ? "pts" : "pkt"}${why ? ` — ${why}` : ""}`,
          level,
          tag: `zorya-${v.id}-${level}`,
          url: "/app/mapa",
        }),
      });
    }
  }
  return { jobs, dirtySubs: [...dirtySubs] };
}

let notifying = false;

export async function notifyFromState(state) {
  if (notifying || !subs.length || !state?.voivodeships) return;
  notifying = true;
  try {
    await notifyOnce(state);
  } finally {
    notifying = false;
  }
}

async function notifyOnce(state) {
  const { jobs, dirtySubs } = buildPushJobs(state, Date.now(), subs);
  if (!jobs.length && !dirtySubs.length) return;
  const gone = new Set();
  for (let i = 0; i < jobs.length; i += SEND_CONCURRENCY) {
    await Promise.all(
      jobs.slice(i, i + SEND_CONCURRENCY).map(async ({ sub, payload, level, topic }) => {
        if (gone.has(sub.subscription.endpoint)) return;
        try {
          await webpush.sendNotification(sub.subscription, payload, {
            TTL: TTL_S[level] || 1800,
            urgency: level === "priority" ? "high" : "normal",
            topic,
            timeout: SEND_TIMEOUT_MS,
          });
        } catch (err) {
          if (err.statusCode === 404 || err.statusCode === 410) gone.add(sub.subscription.endpoint);
          else console.error("Zorya push", err.statusCode || err.message);
        }
      })
    );
  }
  if (gone.size) {
    subs = subs.filter((s) => !gone.has(s.subscription.endpoint));
    if (isStateDbOpen()) removePushSubsFromDb([...gone]);
  }
  const survivingDirty = dirtySubs.filter((s) => !gone.has(s.subscription.endpoint));
  if (survivingDirty.length && isStateDbOpen()) {
    updatePushSubRuntimeInDb(survivingDirty);
  }
  if (dirtySubs.length || gone.size) saveSubsJson();
}

/** Outage notice for the operator (server/ops.mjs). Kept for hours: it is still true when the phone comes back online. */
export async function sendOpsPush(subscription, { kind, title, body, urgent }) {
  await webpush.sendNotification(
    subscription,
    JSON.stringify({ title, body, level: kind === "up" ? "zrodla" : "awaria", tag: `zorya-ops-${kind}-${Date.now()}`, url: "/app/operator" }),
    { TTL: 12 * 3600, urgency: urgent ? "high" : "normal", timeout: SEND_TIMEOUT_MS }
  );
}

/** Sends one immediate self-test push to a validated browser subscription so users can verify iOS/Android delivery. */
export async function sendTestPush(body = {}) {
  const registered = typeof body.endpoint === "string" ? subs.find((s) => s.subscription.endpoint === body.endpoint) : null;
  const target = registered ? registered.subscription : validateSubscription(body.subscription);
  const en = (body.lang || registered?.lang) === "en";
  const payload = JSON.stringify({
    title: en ? "Zorya · Notification test" : "Zorya · Test powiadomień",
    body: en
      ? "Web Push notifications are working on this device."
      : "Powiadomienia Web Push działają poprawnie na tym urządzeniu.",
    level: "obserwacja",
    tag: "zorya-test",
    url: "/app/mapa",
  });
  await webpush.sendNotification(target, payload, {
    TTL: 120,
    urgency: "normal",
    topic: "z-test",
    timeout: SEND_TIMEOUT_MS,
  });
  return { ok: true };
}
