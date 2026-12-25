/**
 * Operator alerts: tells the owner (never the public) when a source or the service itself stops working.
 *
 * - `collectChecks` turns every feed's own status into one list of checks;
 * - `OpsMonitor` is a pure state machine: a check must stay bad for its grace period before it alerts, a recovered
 *   one must stay good for RECOVER_MS, and minor sources wait until morning. One alert per outage, no reminders;
 * - delivery is Web Push to devices registered with ZORYA_OPS_KEY. An alert counts as sent only after a device
 *   accepted it, so nothing is lost while the server is offline;
 * - outages and devices survive restarts in `ops.json`.
 *
 * What it cannot see: the process itself being dead. ZORYA_HEARTBEAT_URL (any "dead man's switch" service) covers that.
 */

import fs from "node:fs";
import path from "node:path";
import { fetchText } from "./util.mjs";
import { safeEqual } from "./security.mjs";
import { isQuietNow, sendOpsPush, validateSubscription } from "./push.mjs";

const MIN = 60_000;
export const RECOVER_MS = 10 * MIN;
const CRITICAL_GRACE = 15 * MIN;
const MIN_KEY = 16;
const MAX_DEVICES = 10;
const STALE_MS = 10 * MIN;

/**
 * Grace is longer than two polls of the source, so one failed request never wakes anybody.
 * [id prefix, minutes]; everything else gets 30.
 */
const GRACE_MIN = {
  pazp: 60,
  notam: 90,
  baltic: 75,
  space: 75,
  cyber: 150,
  "gnss-daily": 14 * 60,
  zones: 60 * 60,
  env: 45,
  metar: 45,
  pse: 45,
  "local:pge": 75,
  "local:enea": 75,
  "local:energa": 50,
  "local:stoen": 50,
  "local:tauron": 45,
};

const check = (id, name, ok, error = null, critical = false) => ({
  id,
  name,
  ok: !!ok,
  error: ok ? null : String(error || "brak danych").slice(0, 160),
  critical,
  grace: critical ? CRITICAL_GRACE : (GRACE_MIN[id] ?? GRACE_MIN[id.split(":")[0]] ?? 30) * MIN,
});

const FUSION_NAMES = { neptun: "NEPTUN", ua: "Alarmy powietrzne UA", adsb: "ADS-B", rss: "Media RSS", rcb: "RSO / Alert RCB", pazp: "PAŻP AUP/UUP" };

/** Every enabled feed as one check. Feeds that are switched off, or need a key that is not set, are left out. */
export function collectChecks(s, now = Date.now()) {
  const out = [];
  const age = now - Date.parse(s.state?.generated_at || "");
  out.push(check("engine", "Silnik oceny", age < 5 * MIN, "ocena nie jest odświeżana", true));

  for (const src of s.state?.sources || []) {
    if (src.diode === "off") continue;
    const critical = src.id === "neptun" || src.id === "rcb";
    // There is always some traffic over Poland: an empty answer means a broken feed, not an empty sky.
    const blind = src.id === "adsb" && src.ok && src.records === 0;
    out.push(check(src.id, FUSION_NAMES[src.id] || src.id, src.ok && src.diode !== "dead" && !blind, blind ? "0 samolotów nad Polską" : src.message, critical));
  }

  const t = s.tracker;
  if (t?.own_enabled) {
    const down = (t.channels || []).filter((c) => !c.ok);
    const deaf = t.uptime_s > 24 * 3600 && t.storage?.ok && t.storage.events_24h === 0;
    out.push(
      check("uatracker", "Silnik Ukraina (Telegram)", t.ok && !deaf, deaf ? "0 zdarzeń w ciągu 24 h" : `nie odpowiada ${down.length} z ${t.channels?.length ?? 0} kanałów`, true)
    );
  }

  // The RSO row repeats the fusion source "rcb".
  for (const l of s.local?.sources || []) if (l.id !== "rso") out.push(check(`local:${l.id}`, l.name || l.id, l.ok !== false, l.error));

  const feed = (id, name, f) => {
    if (f && f.enabled !== false && f.error !== "wyłączone") out.push(check(id, name, f.ok, f.error));
  };
  feed("notam", "NOTAM", s.notam);
  feed("zones", "Strefy stałe (OpenAIP)", s.zones);
  feed("net", "Awarie internetu (IODA)", s.net);
  if (s.gnss?.enabled !== false && s.gnss) {
    feed("gnss-daily", "Zakłócenia GPS (gpsjam)", s.gnss.daily);
    feed("gnss-live", "Zakłócenia GPS na żywo", s.gnss.live);
  }
  feed("pse", "PSE", s.pse);
  feed("baltic", "Bałtyk", s.baltic);
  if (s.env?.enabled !== false && s.env) {
    feed("env:air", "Jakość powietrza", s.env.air);
    feed("env:seismic", "Sejsmika (EMSC)", s.env.seismic);
    feed("env:radiation", "Promieniowanie", s.env.radiation);
    feed("env:fires", "Pożary (NASA FIRMS)", s.env.fires);
  }
  feed("metar", "METAR", s.metar);
  feed("space", "Pogoda kosmiczna (NOAA)", s.context?.space);
  feed("cyber", "CERT Polska", s.context?.cyber);
  for (const p of s.probes || []) out.push(check(p.id, p.name, p.ok, p.error, true));
  return out;
}

export class OpsMonitor {
  /** `saved` is a previous `toJSON()`, so a redeploy neither repeats an alert nor restarts the clock. */
  constructor(saved = {}) {
    this.items = new Map(Object.entries(saved && typeof saved === "object" ? saved : {}).filter(([, v]) => Number.isFinite(v?.badSince)));
  }

  /**
   * Takes the current checks, returns what is due: `{ down: [...], up: [...] }`. The same items stay due until
   * `delivered()` confirms them. With `quiet`, only critical ones are due.
   */
  update(checks, now = Date.now(), quiet = false) {
    const seen = new Set();
    const down = [];
    const up = [];
    for (const c of checks) {
      seen.add(c.id);
      let it = this.items.get(c.id);
      if (!c.ok) {
        if (!it) this.items.set(c.id, (it = { badSince: now, alerted: false }));
        it.goodSince = null;
        Object.assign(it, { name: c.name, error: c.error, critical: c.critical });
        if (!it.alerted && now - it.badSince >= c.grace && (c.critical || !quiet)) down.push({ id: c.id, ...it });
      } else if (it) {
        it.goodSince ??= now;
        if (!it.alerted) {
          // Never announced: a short recovery must not reset the clock of a source that keeps failing.
          if (now - it.goodSince >= RECOVER_MS) this.items.delete(c.id);
        } else if (now - it.goodSince >= RECOVER_MS && (it.critical || !quiet)) up.push({ id: c.id, ...it });
      }
    }
    // A feed that was switched off is no longer an outage.
    for (const id of this.items.keys()) if (!seen.has(id)) this.items.delete(id);
    return { down, up };
  }

  delivered({ down = [], up = [] }) {
    for (const d of down) {
      const it = this.items.get(d.id);
      if (it) it.alerted = true;
    }
    for (const u of up) this.items.delete(u.id);
  }

  toJSON() {
    return Object.fromEntries(this.items);
  }
}

const HM = new Intl.DateTimeFormat("pl-PL", { timeZone: "Europe/Warsaw", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const hm = (ms) => HM.format(new Date(ms));

function span(ms) {
  const m = Math.max(1, Math.round(ms / MIN));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h} h${m % 60 ? ` ${m % 60} min` : ""}` : `${Math.floor(h / 24)} dni`;
}

const sourcesPl = (n) => {
  const few = n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14);
  return `${n} ${few ? "źródła" : "źródeł"}`;
};
const list = (items) => items.slice(0, 5).map((i) => i.name).join(", ") + (items.length > 5 ? ` i ${items.length - 5} więcej` : "");

/** At most two notifications per tick: what broke and what works again. */
export function opsMessages({ down, up }) {
  const out = [];
  if (down.length) {
    const one = down[0];
    out.push({
      kind: "down",
      urgent: down.some((d) => d.critical),
      title: down.length === 1 ? `Zorya · awaria: ${one.name}` : `Zorya · nie działa ${sourcesPl(down.length)}`,
      body: down.length === 1 ? `Od ${hm(one.badSince)}: ${one.error}` : `${list(down)}. Pierwsze od ${hm(Math.min(...down.map((d) => d.badSince)))}.`,
    });
  }
  if (up.length) {
    const one = up[0];
    out.push({
      kind: "up",
      urgent: false,
      title: up.length === 1 ? `Zorya · działa znowu: ${one.name}` : `Zorya · działa znowu ${sourcesPl(up.length)}`,
      body: up.length === 1 ? `Przerwa trwała ${span(one.goodSince - one.badSince)}.` : `${list(up)}.`,
    });
  }
  return out;
}

// ---- runtime ---------------------------------------------------------------------------------------

const KEY = String(process.env.ZORYA_OPS_KEY || "").trim();
export const OPS_ENABLED = KEY.length >= MIN_KEY;
if (KEY && !OPS_ENABLED) console.error(`Zorya ops: ZORYA_OPS_KEY ma mniej niż ${MIN_KEY} znaków, alarmy o awariach są wyłączone`);
const PUBLIC_URL = String(process.env.ZORYA_PUBLIC_URL || "").trim().replace(/\/$/, "");
const HEARTBEAT_URL = String(process.env.ZORYA_HEARTBEAT_URL || "").trim();
const QUIET = (() => {
  const m = String(process.env.ZORYA_OPS_QUIET ?? "22:00-07:00").match(/^(\d\d:\d\d)-(\d\d:\d\d)$/);
  return m ? { enabled: true, from: m[1], to: m[2] } : null;
})();

let file = null;
let devices = [];
let monitor = new OpsMonitor();
let lastChecks = [];
let lastAt = null;
let probes = [];
let lastSaved = "";

function load(dataDir) {
  file = path.join(dataDir, "ops.json");
  try {
    const d = JSON.parse(fs.readFileSync(file, "utf8"));
    devices = Array.isArray(d.devices) ? d.devices.filter((x) => x?.subscription?.endpoint).slice(0, MAX_DEVICES) : [];
    monitor = new OpsMonitor(d.outages);
  } catch (err) {
    if (err.code !== "ENOENT") console.error("Zorya ops.json", err.message || err);
  }
}

function save() {
  if (!file) return;
  const text = JSON.stringify({ devices, outages: monitor });
  if (text === lastSaved) return;
  try {
    fs.writeFileSync(`${file}.tmp`, text, { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
    lastSaved = text;
  } catch (err) {
    console.error("Zorya ops.json", err.message || err);
  }
}

/** Asks an API the way a browser does and checks that the answer is recent: a frozen response looks healthy from inside. */
export async function probe(id, name, url, { allowPrivate = false, now = Date.now(), get = fetchText } = {}) {
  try {
    const at = Date.parse(JSON.parse(await get(url, { timeout: 15_000, allowPrivate })).generated_at);
    if (!Number.isFinite(at)) return { id, name, ok: false, error: "odpowiedź bez daty" };
    if (now - at > STALE_MS) return { id, name, ok: false, error: `dane sprzed ${span(now - at)}` };
    return { id, name, ok: true, error: null };
  } catch (err) {
    return { id, name, ok: false, error: String(err?.message || err).slice(0, 120) };
  }
}

async function runProbes(port) {
  const own = `http://127.0.0.1:${port}/api`;
  const jobs = [
    probe("probe:state", "Dane na żywo (API)", `${own}/state`, { allowPrivate: true }),
    probe("probe:history", "Archiwum 12 h (API)", `${own}/history/bundle?hours=12`, { allowPrivate: true }),
  ];
  if (PUBLIC_URL) jobs.push(probe("probe:public", "Strona z internetu", `${PUBLIC_URL}/api/state?_t=${Date.now().toString(36)}`));
  probes = await Promise.all(jobs);
}

async function deliver(msg) {
  let ok = 0;
  const gone = new Set();
  await Promise.all(
    devices.map(async (d) => {
      try {
        await sendOpsPush(d.subscription, msg);
        ok += 1;
      } catch (err) {
        if (err.statusCode === 404 || err.statusCode === 410) gone.add(d.subscription.endpoint);
        else console.error("Zorya ops push", err.statusCode || err.message);
      }
    })
  );
  if (gone.size) devices = devices.filter((d) => !gone.has(d.subscription.endpoint));
  return ok > 0;
}

let ticking = false;
const logged = new Set();
async function tick(collect) {
  if (ticking) return;
  ticking = true;
  try {
    const now = Date.now();
    lastChecks = collectChecks({ ...collect(), probes }, now);
    lastAt = now;
    const due = monitor.update(lastChecks, now, isQuietNow(QUIET, now));
    for (const msg of opsMessages(due)) {
      // Without a registered device the alert stays due: log each outage once, not every minute.
      const fresh = msg.kind === "down" ? due.down.filter((d) => !logged.has(d.id)) : [];
      if (fresh.length) console.error(`${msg.title}. ${msg.body}`);
      for (const d of fresh) logged.add(d.id);
      if (msg.kind === "up") for (const u of due.up) logged.delete(u.id);
      if (await deliver(msg)) monitor.delivered(msg.kind === "down" ? { down: due.down } : { up: due.up });
    }
    save();
  } catch (err) {
    console.error("Zorya ops", err.message || err);
  } finally {
    ticking = false;
  }
}

/** `collect()` returns the current snapshots (see collectChecks); called once a minute. */
export function startOps({ collect, port, dataDir }) {
  if (OPS_ENABLED) {
    load(dataDir);
    // The first round waits until every feed had a chance to load, and runs after the probes: a check that is
    // missing counts as switched off, which would forget an outage carried over from before a restart.
    setTimeout(async () => {
      await runProbes(port);
      void tick(collect);
      setInterval(() => void runProbes(port), 5 * MIN).unref();
      setInterval(() => void tick(collect), MIN).unref();
    }, 90_000).unref();
  }
  if (HEARTBEAT_URL) {
    const beat = () => {
      const age = Date.now() - Date.parse(collect().state?.generated_at || "");
      if (age < 5 * MIN) fetchText(HEARTBEAT_URL, { timeout: 10_000 }).catch((err) => console.error("Zorya heartbeat", err.message || err));
    };
    setInterval(beat, 5 * MIN).unref();
  }
}

export function opsAllowed(req) {
  const auth = String(req?.headers?.authorization || "");
  return OPS_ENABLED && auth.startsWith("Bearer ") && safeEqual(auth.slice(7).trim(), KEY);
}

export function opsStatus(endpoint) {
  const outages = monitor.toJSON();
  return {
    checked_at: lastAt ? new Date(lastAt).toISOString() : null,
    devices: devices.length,
    this_device: devices.some((d) => d.subscription.endpoint === endpoint),
    quiet: QUIET ? `${QUIET.from}–${QUIET.to}` : null,
    heartbeat: !!HEARTBEAT_URL,
    public_check: PUBLIC_URL || null,
    checks: lastChecks.map(({ id, name, ok, error, critical }) => {
      const o = outages[id];
      return { id, name, ok, error, critical, since: !ok && o ? new Date(o.badSince).toISOString() : null, alerted: !!o?.alerted };
    }),
  };
}

export function opsSubscribe(subscription, now = Date.now()) {
  const clean = validateSubscription(subscription);
  devices = [...devices.filter((d) => d.subscription.endpoint !== clean.endpoint), { subscription: clean, added_at: now }].slice(-MAX_DEVICES);
  save();
  return clean;
}

export function opsUnsubscribe(endpoint) {
  devices = devices.filter((d) => d.subscription.endpoint !== endpoint);
  save();
}

export async function opsTest(endpoint) {
  const d = devices.find((x) => x.subscription.endpoint === endpoint);
  if (!d) throw new Error("to urządzenie nie jest zarejestrowane");
  await sendOpsPush(d.subscription, { kind: "down", urgent: true, title: "Zorya · próbny alarm o awarii", body: "Tak będzie wyglądać powiadomienie, gdy źródło przestanie działać." });
}
