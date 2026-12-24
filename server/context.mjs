/**
 * Context feeds (`GET /api/context`), informational only: they never change the threat level.
 * 1. Space weather, NOAA SWPC (US government, public domain): the planetary K index now and for the next 24 h.
 *    A geomagnetic storm degrades GNSS and HF radio, so it is the innocent explanation to check before jamming.
 * 2. CERT Polska (cert.pl/rss.xml): news and warnings. Per-product CVE notices are left out: they are for administrators.
 */

import { envFlag, fetchText, parseFeed } from "./util.mjs";

export const SPACE_ENABLED = envFlag("ZORYA_SPACE_ENABLED");
export const CYBER_ENABLED = envFlag("ZORYA_CYBER_ENABLED");
const KP_URL = process.env.ZORYA_KP_URL || "https://services.swpc.noaa.gov/products/noaa-planetary-k-index-forecast.json";
const CERT_URL = process.env.ZORYA_CERT_URL || "https://cert.pl/rss.xml";
const SPACE_EVERY_MS = 30 * 60_000;
const CYBER_EVERY_MS = 60 * 60_000;
const SLOT_MS = 3 * 3600_000;
const CYBER_MAX_AGE_MS = 45 * 24 * 3600_000;

const utc = (tag) => Date.parse(`${String(tag || "").replace(" ", "T").replace(/Z$/, "")}Z`);
const pl = (n) => n.toFixed(1).replace(".", ",");

/** NOAA G scale: Kp 5 = G1 … Kp 9 = G5; below 5 there is no storm. */
export function gScale(kp) {
  return kp >= 9 ? 5 : kp >= 8 ? 4 : kp >= 7 ? 3 : kp >= 6 ? 2 : kp >= 5 ? 1 : 0;
}

/** SWPC forecast rows `{ time_tag, kp, observed }` (3-hour slots, UTC) → current value and the 24 h maximum. */
export function parseKp(rows, now = Date.now()) {
  const slots = (Array.isArray(rows) ? rows : [])
    .map((r) => ({ at: utc(r?.time_tag), kp: r?.kp == null ? NaN : Number(r.kp) }))
    .filter((r) => Number.isFinite(r.at) && Number.isFinite(r.kp) && r.kp >= 0 && r.kp <= 9)
    .sort((a, b) => a.at - b.at);
  const cur = slots.filter((r) => r.at <= now).at(-1);
  if (!cur || now - cur.at > 2 * SLOT_MS) return null;
  const ahead = slots.filter((r) => r.at > now && r.at <= now + 24 * 3600_000);
  const peak = ahead.reduce((m, r) => (!m || r.kp > m.kp ? r : m), null);
  // NOAA rounds the K index to the nearest whole number before applying the scale (4.67 = "5-" = G1).
  const g = gScale(Math.round(cur.kp));
  const gNext = peak ? gScale(Math.round(peak.kp)) : 0;
  const status = g >= 3 ? "alert" : g >= 1 ? "elevated" : "normal";
  return {
    status,
    kp: cur.kp,
    g,
    slot_at: new Date(cur.at).toISOString(),
    next_kp: peak?.kp ?? null,
    next_g: gNext,
    next_at: peak ? new Date(peak.at).toISOString() : null,
    label_pl: g ? `Burza geomagnetyczna G${g} (Kp ${pl(cur.kp)})` : `Spokojnie (Kp ${pl(cur.kp)})`,
    note_pl: g
      ? "GPS i łączność krótkofalowa mogą działać gorzej bez celowego zakłócania."
      : gNext
        ? `W ciągu 24 h możliwa burza G${gNext} (Kp ${pl(peak.kp)}).`
        : "Słońce nie tłumaczy teraz problemów z GPS.",
  };
}

/** CERT Polska posts for everyone: no CVE notices, nothing older than 45 days, newest first. */
export function parseCert(xml, now = Date.now()) {
  const general = String(xml).replace(/<item[\s>][\s\S]*?<\/item>/gi, (b) => (/<category>\s*CVE\s*<\/category>/i.test(b) ? "" : b));
  return parseFeed(general, "cert", 40)
    .filter((p) => p.title && /^https:\/\/([a-z0-9-]+\.)*cert\.pl\//.test(p.url) && p.ts > 0 && p.ts <= now + 3600_000 && now - p.ts <= CYBER_MAX_AGE_MS)
    .sort((a, b) => b.ts - a.ts)
    .slice(0, 5)
    .map((p) => ({ id: p.id, title: p.title.slice(0, 200), url: p.url, at: new Date(p.ts).toISOString() }));
}

const off = (enabled) => ({ enabled, ok: false, fetched_at: null, error: enabled ? "jeszcze nie pobrano" : "wyłączone" });
let snap = {
  space: { ...off(SPACE_ENABLED), url: "https://www.swpc.noaa.gov/" },
  cyber: { ...off(CYBER_ENABLED), url: "https://cert.pl/", items: [] },
};
let started = false;

async function poll(key, load) {
  try {
    const data = await load();
    snap = { ...snap, [key]: { ...snap[key], ...data, ok: true, fetched_at: new Date().toISOString(), error: null } };
  } catch (err) {
    snap = { ...snap, [key]: { ...snap[key], ok: false, error: String(err?.message || err).slice(0, 120) } };
  }
}

const pollSpace = () =>
  poll("space", async () => {
    const d = parseKp(JSON.parse(await fetchText(KP_URL, { timeout: 15_000 })));
    if (!d) throw new Error("brak aktualnego odczytu Kp");
    return d;
  });
const pollCyber = () => poll("cyber", async () => ({ items: parseCert(await fetchText(CERT_URL, { timeout: 15_000 })) }));

export function startContext() {
  if (started) return;
  started = true;
  if (SPACE_ENABLED) {
    void pollSpace();
    setInterval(() => void pollSpace(), SPACE_EVERY_MS).unref();
  }
  if (CYBER_ENABLED) {
    void pollCyber();
    setInterval(() => void pollCyber(), CYBER_EVERY_MS).unref();
  }
}

export function contextSnapshot() {
  return snap;
}
