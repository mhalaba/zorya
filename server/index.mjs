import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import express from "express";
import { WebSocketServer } from "ws";
import { buildState, emptyHistory, sliceHistory, stampHistory, VOIV } from "./fusion.mjs";
import { ingestLive, emptyInput, INGEST_EVERY_MS, neptunRaw } from "./ingest.mjs";
import { notifyFromState, pushPublicKey, upsertPushSub, removePushSub, sendTestPush } from "./push.mjs";
import { activeReports, addReport, horizonFromFusion, hydrateReportsFromDb, loadFixtures, statusFromFusion, withdrawReport } from "./horizon.mjs";
import { mapaUaSnapshot, startMapaUa } from "./mapaua.mjs";
import { mergedSnapshot, recentEvents, startUaTracker, trackerHealth } from "./uatracker/index.mjs";
import { netOutagesSnapshot, startNetOutages } from "./netoutage.mjs";
import { gnssSnapshot, startGnss } from "./gnss.mjs";
import { archiveReport, archiveState, archiveStats, markReportWithdrawn, openArchive, queryArchive, startPruneTimer, toCsv, trackById } from "./archive.mjs";
import { localStore, startLocalFeeds } from "./local.mjs";
import { notamSnapshot, startNotams } from "./notam.mjs";
import { airspaceSnapshot, startAirspace } from "./airspace.mjs";
import { aupSnapshot, mergeAirspace, startAup } from "./aup.mjs";
import { startOperators } from "./operators.mjs";
import { correlateStormAt, hydroGaugeStats, startImgw } from "./imgw.mjs";
import { pseSnapshot, startPse } from "./pse.mjs";
import { balticSnapshot, startBaltic } from "./baltic.mjs";
import { correlateLightningAt, correlateSeismicAt, environmentSnapshot, startEnvironment } from "./environment.mjs";
import { borderSnapshot, correlateAdsbAt, queryShelters, startBorder } from "./border.mjs";
import {
  clientIp,
  isAllowedWsOrigin,
  isArchiveRequestAllowed,
  issuePowChallenge,
  normalizeIpKey,
  rateLimit,
  securityHeaders,
  verifyPowSolution,
} from "./security.mjs";
import { search } from "./search.mjs";
import { OPS_ENABLED, opsAllowed, opsStatus, opsSubscribe, opsTest, opsUnsubscribe, startOps } from "./ops.mjs";
import { contextSnapshot, startContext } from "./context.mjs";
import { starlinkTime } from "./starlinktime.mjs";
import { starlinkDish } from "./starlinkdish.mjs";
import { ADMIN_READY, gminaAt, gminaById, gminaInfo, powiatById, powiatInfo } from "./admin.mjs";
import { backupStateDb, loadSnapshot, openStateDb, runtimeMetrics, saveSnapshot, watchdog } from "./state-db.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "0.0.0.0";
const isProd = process.env.NODE_ENV === "production";
/** Optional shared secret for the archive, on top of the LAN-only rule. */
const ARCHIVE_TOKEN = String(process.env.ZORYA_ARCHIVE_TOKEN || "").trim();
const REQUIRE_ARCHIVE_TOKEN = process.env.ZORYA_REQUIRE_ARCHIVE_TOKEN === "1";
const POW_BITS = Math.max(0, Math.min(22, Number(process.env.ZORYA_POW_BITS ?? 15)));
const WS_MAX_CLIENTS = Math.max(100, Number(process.env.ZORYA_WS_MAX_CLIENTS) || 5000);
const WS_MAX_PER_IP = Math.max(4, Number(process.env.ZORYA_WS_MAX_PER_IP) || 16);
const WS_MAX_BUFFERED = 512 * 1024;

const app = express();
app.disable("x-powered-by");
app.set("etag", false);
app.use(securityHeaders({ isProd }));
// Generous backstop only: a mobile carrier's CGNAT puts hundreds of real users behind one address,
// and during an alarm they all poll at once. Floods are Cloudflare's job; writes have tight limits below.
app.use("/api", rateLimit({ windowMs: 60_000, max: 3000, name: "api" }));
// Threat data must not sit in the CDN: Cloudflare honours this header ahead of Cache-Control (browsers never see it).
app.use("/api", (_req, res, next) => {
  res.setHeader("Cloudflare-CDN-Cache-Control", "no-store");
  next();
});
app.use(express.json({ limit: "32kb" }));

const writeLimit = rateLimit({ windowMs: 10 * 60_000, max: 20, name: "zapis" });
const pushLimit = rateLimit({ windowMs: 10 * 60_000, max: 120, name: "push" });
const pushTestLimit = rateLimit({ windowMs: 10 * 60_000, max: 5, name: "push-test" });
// Address look-ups reach GUGiK / OpenStreetMap: a person searches a few times, a scraper many.
const geocodeLimit = rateLimit({ windowMs: 60_000, max: 20, name: "wyszukiwanie" });

let state = buildState(Date.now(), emptyInput(), null);
let historyBundle = emptyHistory(12);
let historyVersion = 0;

/**
 * JSON bodies that many clients poll: serialised AND Brotli/Gzip-compressed ONCE per change, served with an ETag
 * so unchanged answers cost a 304 and fresh answers send pre-compressed bytes (~85% smaller, zero per-request CPU).
 */
const bodies = new Map();
function cachedJson(key, value) {
  const hit = bodies.get(key);
  if (hit && hit.value === value) return hit;
  const body = JSON.stringify(value);
  const raw = Buffer.from(body, "utf8");
  const compress = raw.byteLength >= 1024;
  const br = compress
    ? zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } })
    : null;
  const gz = compress ? zlib.gzipSync(raw, { level: 6 }) : null;
  const etag = `"${crypto.createHash("sha1").update(raw).digest("base64url")}"`;
  const entry = { value, body, raw, br, gz, etag };
  bodies.set(key, entry);
  return entry;
}
function sendCached(req, res, key, value, cacheControl = "no-cache") {
  const { raw, br, gz, etag } = cachedJson(key, value);
  res.setHeader("ETag", etag);
  res.setHeader("Cache-Control", cacheControl);
  res.setHeader("Vary", "Accept-Encoding");
  if (req.headers["if-none-match"] === etag) return res.status(304).end();
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  const ae = String(req.headers["accept-encoding"] || "");
  if (br && /\bbr\b/.test(ae)) {
    res.setHeader("Content-Encoding", "br");
    res.setHeader("Content-Length", String(br.byteLength));
    return res.end(br);
  }
  if (gz && /\bgzip\b/.test(ae)) {
    res.setHeader("Content-Encoding", "gzip");
    res.setHeader("Content-Length", String(gz.byteLength));
    return res.end(gz);
  }
  res.setHeader("Content-Length", String(raw.byteLength));
  return res.end(raw);
}

// Operational SQLite store (push subs, 24 h reports, 12 h rolling history). Never fatal on failure.
try {
  openStateDb();
  hydrateReportsFromDb();
  const savedHistory = loadSnapshot("history_bundle", 12 * 3600_000);
  if (savedHistory && typeof savedHistory.n === "number" && savedHistory.voivodeships) {
    historyBundle = savedHistory;
  }
  setInterval(() => backupStateDb(), 24 * 3600_000).unref();
} catch (err) {
  console.error("Zorya state-db disabled", err.message || err);
}

// Drone archive (180 days, SQLite in ZORYA_DATA_DIR). A broken archive must never take the site down.
let archiveOn = false;
try {
  openArchive();
  startPruneTimer();
  archiveOn = true;
} catch (err) {
  console.error("Zorya archive disabled", err.message || err);
}

localStore.load();

/** Archive & metrics endpoints are LAN-only + DNS-rebinding-safe: anything via Cloudflare or public Host is refused. */
function archiveAllowed(req) {
  return isArchiveRequestAllowed(req, { token: ARCHIVE_TOKEN, requireToken: REQUIRE_ARCHIVE_TOKEN, isProd });
}

function archiveGuard(req, res) {
  res.removeHeader("Access-Control-Allow-Origin");
  res.setHeader("Cache-Control", "no-store");
  if (!archiveAllowed(req)) {
    res.status(403).json({ error: "archive is LAN-only" });
    return false;
  }
  if (!archiveOn) {
    res.status(503).json({ error: "archive disabled" });
    return false;
  }
  return true;
}

app.get("/api/archive/stats", (req, res) => {
  if (!archiveGuard(req, res)) return;
  res.json(archiveStats());
});

/** LAN-only operational observability: event-loop latency, memory, WS clients, SQLite stats & source watchdog. */
app.get("/api/metrics", (req, res) => {
  res.removeHeader("Access-Control-Allow-Origin");
  res.setHeader("Cache-Control", "no-store");
  if (!archiveAllowed(req)) return res.status(403).json({ error: "metrics are LAN-only" });
  res.json(runtimeMetrics({ wsClients: wss.clients.size, archive: archiveOn ? archiveStats() : null }));
});

app.get(["/api/archive", "/api/archive.csv"], (req, res) => {
  if (!archiveGuard(req, res)) return;
  try {
    const out = queryArchive(req.query);
    if (req.path.endsWith(".csv")) {
      const stamp = out.to.slice(0, 10);
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="zorya-drones-${out.what}-${stamp}.csv"`);
      return res.send(toCsv(out.rows));
    }
    res.json(out);
  } catch (err) {
    res.status(400).json({ error: err.message || "archive" });
  }
});

/** Archived route of one drone. Public only for objects on the live map now; older tracks stay LAN-only like /api/archive. */
app.get("/api/track/:id", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const id = String(req.params.id || "").slice(0, 120);
  const live = (state.objects || []).some((o) => String(o.id) === id);
  if (!live && !archiveAllowed(req)) return res.status(403).json({ error: "only live objects are public" });
  if (!archiveOn) return res.status(503).json({ error: "archive disabled" });
  try {
    const t = trackById(id);
    if (!t) return res.status(404).json({ error: "track not in archive" });
    res.json(t);
  } catch (err) {
    console.error("Zorya track", err.message || err);
    res.status(500).json({ error: "archive" });
  }
});

/**
 * Air threats over Ukraine: Zorya's own tracker (public Telegram channels, server/uatracker) first,
 * MAPA.UA / NEPTUN objects only where the own engine has nothing nearby. ?source=mapaua → raw MAPA.UA layer.
 */
app.get(["/api/ua-threats", "/api/ua-tracker/objects"], (req, res) => {
  res.setHeader("Cache-Control", "public, max-age=15");
  if (req.query.source === "mapaua") return res.json(mapaUaSnapshot());
  const snap = mergedSnapshot();
  const src = typeof req.query.source === "string" ? req.query.source : null;
  if (src && ["own", "mapa.ua", "neptun"].includes(src)) return res.json({ ...snap, objects: snap.objects.filter((o) => o.source === src) });
  sendCached(req, res, "ua-threats", snap, "public, max-age=15");
});

/** Parsed events (newest first) with the raw post line and a link to the post. ?limit=&since=(ms)&type=track|kill|clear */
app.get("/api/ua-tracker/events", (req, res) => {
  res.setHeader("Cache-Control", "public, max-age=10");
  res.json({ events: recentEvents({ limit: req.query.limit, since: req.query.since, type: typeof req.query.type === "string" ? req.query.type : null }) });
});

/** Per-channel ingest status, parse counters, own vs fallback share. */
app.get("/api/ua-tracker/health", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(trackerHealth());
});

/** Internet outages (IODA, optional Cloudflare Radar) for PL and neighbours (see server/netoutage.mjs). */
app.get("/api/net-outages", (req, res) => {
  sendCached(req, res, "net-outages", netOutagesSnapshot(), "public, max-age=120");
});

/** GNSS interference hexes: gpsjam.org daily + live ADS-B NIC/NACp aggregation + spoofing flags (see server/gnss.mjs). */
app.get("/api/gnss", (req, res) => {
  sendCached(req, res, "gnss", gnssSnapshot(), "public, max-age=30");
});

/** National power system status (PSE KSE: demand, generation, wind/PV, cross-border exchange). */
app.get("/api/pse", (req, res) => {
  sendCached(req, res, "pse", pseSnapshot(), "public, max-age=120");
});

/** Baltic Sea navigational warnings & closed maritime zones (Urzędy Morskie / BHMW). */
app.get("/api/baltic", (req, res) => {
  sendCached(req, res, "baltic", balticSnapshot(gnssSnapshot()), "public, max-age=120");
});

/** Calm environmental & CBRN verification: PAA radiation stations, NASA FIRMS thermal hotspots & IMGW river gauge summary. */
app.get("/api/environment", (req, res) => {
  const env = environmentSnapshot();
  sendCached(req, res, "environment", { ...env, hydro_gauges: hydroGaugeStats() }, "public, max-age=120");
});

/** Space weather (NOAA SWPC Kp) and CERT Polska posts: context, never part of the threat level (see server/context.mjs). */
app.get("/api/context", (req, res) => {
  sendCached(req, res, "context", contextSnapshot(), "public, max-age=120");
});

/** Border-belt situational awareness: OPSEC-gated civilian webcams, crossings, buffer zone, METAR & road disruptions. */
let borderBody = null;
let borderKey = null;
function currentBorderBody() {
  const localSnap = localStore.snapshot();
  const next = borderSnapshot(state, localSnap);
  const key = `${state.generated_at}|${localSnap.generated_at}|${next.metar?.fetched_at || ""}|${next.cameras_blackout}|${next.roads.length}`;
  if (!borderBody || borderKey !== key) {
    borderKey = key;
    borderBody = next;
  }
  return borderBody;
}
app.get("/api/border", (req, res) => {
  sendCached(req, res, "border", currentBorderBody(), "public, max-age=30");
});

/** Nearest public PSP shelters / MDS points when loaded in `$ZORYA_DATA_DIR/shelters.json`. */
app.get("/api/shelters", (req, res) => {
  res.setHeader("Cache-Control", "public, max-age=300");
  const lat = Number(req.query.lat);
  const lon = Number(req.query.lon);
  const radius = Number(req.query.radius);
  res.json(queryShelters(lat, lon, Number.isFinite(radius) ? radius : 5));
});

/** Water / power / gas outages and exercises per voivodeship (RSO + optional feeds). Informational. */
app.get("/api/local-alerts", (req, res) => {
  sendCached(req, res, "local", localStore.snapshot(), "public, max-age=30");
});

/**
 * Airspace layer: PAŻP AUP/UUP reservations (TSA/TRA/D/R/ad hoc, today and tomorrow) and FAA NOTAMs (FIR EPWW,
 * if enabled and reachable) in one "notam" list with zone geometry, plus the optional permanent P/R/D/TSA/TRA structure.
 */
let airspaceBody = null;
let airspaceKey = null;
app.get("/api/airspace", (req, res) => {
  const notam = notamSnapshot();
  const aup = aupSnapshot();
  const zones = airspaceSnapshot();
  if (!airspaceBody || airspaceKey.notam !== notam || airspaceKey.aup !== aup || airspaceKey.zones !== zones) {
    airspaceKey = { notam, aup, zones };
    airspaceBody = { notam: mergeAirspace(notam, aup), zones, generated_at: new Date().toISOString() };
  }
  sendCached(req, res, "airspace", airspaceBody, "public, max-age=60");
});

/**
 * Administrative unit of a point or code: ?lat=&lon= (map click, search result, "my location") or ?gmina=TERYT.
 * Answers gmina + powiat + voivodeship, or 404 outside Poland. Pure lookup — no personal data is kept.
 */
app.get("/api/place", (req, res) => {
  if (!ADMIN_READY) {
    res.setHeader("Cache-Control", "no-store");
    return res.status(503).json({ error: "brak granic gmin" });
  }
  res.setHeader("Cache-Control", "public, max-age=86400");
  const code = String(req.query.gmina || "").replace(/\D/g, "").slice(0, 7);
  const lat = Number(req.query.lat);
  const lon = Number(req.query.lon);
  const g = code ? gminaById(code) : Number.isFinite(lat) && Number.isFinite(lon) ? gminaAt(lat, lon) : null;
  if (!g) return res.status(404).json({ error: "poza Polską lub nieznana gmina" });
  const info = gminaInfo(g);
  res.json({ gmina: info, powiat: powiatInfo(powiatById(g.pow)), voivodeship: g.woj });
});

/** Search: ?q=…&mode=quick (names, while typing) | full (with address geocoding, on Enter). */
app.get("/api/search", (req, res, next) => {
  const full = req.query.mode === "full";
  const run = () =>
    search(typeof req.query.q === "string" ? req.query.q : "", full ? "full" : "quick")
      .then((out) => {
        res.setHeader("Cache-Control", full ? "private, max-age=300" : "public, max-age=3600");
        res.json(out);
      })
      .catch(next);
  return full ? geocodeLimit(req, res, run) : run();
});

app.get("/api/starlink-time", async (_req, res, next) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    res.json(await starlinkTime());
  } catch (e) {
    next(e);
  }
});

app.get("/api/starlink-dish", async (_req, res, next) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    res.json(await starlinkDish());
  } catch (e) {
    next(e);
  }
});

app.get("/api/health", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ ok: true, name: "zorya", live: !state.demo, generated_at: state.generated_at });
});

app.get("/api/state", (req, res) => {
  sendCached(req, res, "state", state);
});

const historySlices = new Map();
app.get("/api/history/bundle", (req, res) => {
  const asked = Math.round(Number(req.query.hours));
  const hours = Number.isFinite(asked) ? Math.min(historyBundle.hours, Math.max(1, asked)) : historyBundle.hours;
  const cacheKey = `${historyVersion}:${hours}`;
  let sliced = historySlices.get(cacheKey);
  if (!sliced) {
    if (historySlices.size > 24) historySlices.clear();
    sliced = sliceHistory(historyBundle, hours);
    historySlices.set(cacheKey, sliced);
  }
  sendCached(req, res, `history:${hours}`, sliced, "public, max-age=30");
});

app.get("/api/meta", (_req, res) => {
  res.json({ voivodeships: VOIV, demo: false, attribution: "https://neptun.in.ua/", pushKey: pushPublicKey() });
});

app.get("/api/push/key", (_req, res) => {
  res.json({ publicKey: pushPublicKey() });
});

app.post("/api/push/subscribe", pushLimit, (req, res) => {
  try {
    res.json(upsertPushSub(req.body || {}));
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message || "subscribe" });
  }
});

app.post("/api/push/unsubscribe", pushLimit, (req, res) => {
  removePushSub(req.body?.endpoint);
  res.json({ ok: true });
});

app.post("/api/push/test", pushTestLimit, async (req, res) => {
  try {
    res.json(await sendTestPush(req.body || {}));
  } catch (err) {
    res.status(400).json({ ok: false, error: String(err.message || "błąd wysyłki testowej").slice(0, 120) });
  }
});

app.get("/api/status", (req, res) => {
  if (req.query.fixture) {
    const fx = loadFixtures();
    return res.json({ ...fx.status, sources: fx.sources, sample: true });
  }
  res.json(statusFromFusion(state));
});

app.get("/api/horizon", (req, res) => {
  if (req.query.fixture) {
    const fx = loadFixtures();
    const area = fx.areas.find((a) => a.id === req.query.area) || fx.areas[0];
    const status = (fx.status.area_status || []).find((s) => s.area.id === area.id) || fx.status.area_status[0];
    return res.json({ status, events: fx.events, signals: fx.signals.filter((s) => !s.event_id), sources: fx.sources, sample: true });
  }
  res.json(horizonFromFusion(state, typeof req.query.area === "string" ? req.query.area : null));
});

app.get("/api/events/:id", (req, res) => {
  const fx = loadFixtures();
  const fromFx = fx.events.find((e) => e.id === req.params.id);
  if (fromFx) return res.json(fromFx);
  const live = horizonFromFusion(state, null).events.find((e) => e.id === req.params.id);
  if (live) return res.json(live);
  res.status(404).json({ error: "brak" });
});

app.get("/api/sources/:id", (req, res) => {
  const fx = loadFixtures();
  const source = fx.sources.find((s) => s.id === req.params.id);
  const items = fx.signals.filter((s) => s.source === req.params.id).slice(-20);
  if (source) return res.json({ source, items });
  res.status(404).json({ error: "brak" });
});

app.get("/api/areas", (_req, res) => {
  res.json({ areas: loadFixtures().areas, voivodeships: VOIV });
});

app.get("/api/reports", (_req, res) => {
  res.setHeader("Cache-Control", "public, max-age=15");
  res.json({ items: activeReports() });
});

app.get("/api/reports/challenge", writeLimit, (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(issuePowChallenge({ bits: POW_BITS }));
});

app.post("/api/reports", writeLimit, (req, res) => {
  try {
    if (POW_BITS > 0) {
      const pow = req.body?.pow;
      if (!verifyPowSolution({ challenge: pow?.challenge, nonce: pow?.nonce, minBits: POW_BITS })) {
        return res.status(400).json({ error: "wymagane potwierdzenie anty-spamowe (PoW)" });
      }
    }
    const out = addReport(req.body || {});
    try {
      archiveReport(out.id, out.report);
    } catch (err) {
      console.error("Zorya archive report", err.message || err);
    }
    const storm =
      out.report.kind === "huk" || out.report.kind === "brak_pradu"
        ? correlateStormAt(out.report.location.lat, out.report.location.lon, localStore) ||
          correlateLightningAt(out.report.location.lat, out.report.location.lon)
        : null;
    const adsb =
      out.report.kind === "huk" || out.report.kind === "dron_samolot"
        ? correlateAdsbAt(out.report.location.lat, out.report.location.lon, state)
        : null;
    const seismic =
      out.report.kind === "huk"
        ? correlateSeismicAt(out.report.location.lat, out.report.location.lon)
        : null;
    res.json({
      id: out.id,
      withdraw_until: out.withdraw_until,
      ...(storm ? { storm_context: storm } : {}),
      ...(adsb ? { adsb_context: adsb } : {}),
      ...(seismic ? { seismic_context: seismic } : {}),
    });
  } catch (err) {
    res.status(400).json({ error: err.message || "report" });
  }
});

app.delete("/api/reports/:id", writeLimit, (req, res) => {
  const id = String(req.params.id || "").slice(0, 64);
  const ok = withdrawReport(id);
  if (ok) {
    try {
      markReportWithdrawn(id);
    } catch {
      /* archive is best effort */
    }
  }
  res.status(ok ? 200 : 404).json({ ok });
});

/**
 * Operator panel (/app/operator): source health and outage alerts, only with ZORYA_OPS_KEY. All POST, so neither a CDN
 * nor a browser ever stores the answers; without a key on the server the routes do not exist.
 */
const opsLimit = rateLimit({ windowMs: 10 * 60_000, max: 60, name: "operator" });
app.post("/api/ops/:action", opsLimit, async (req, res, next) => {
  if (!OPS_ENABLED) return next();
  res.removeHeader("Access-Control-Allow-Origin");
  res.setHeader("Cache-Control", "no-store");
  if (!opsAllowed(req)) return res.status(401).json({ error: "zły klucz operatora" });
  const endpoint = String(req.body?.endpoint || "");
  try {
    if (req.params.action === "subscribe") opsSubscribe(req.body?.subscription);
    else if (req.params.action === "unsubscribe") opsUnsubscribe(endpoint);
    else if (req.params.action === "test") await opsTest(endpoint);
    else if (req.params.action !== "status") return next();
    res.json(opsStatus(req.body?.subscription?.endpoint || endpoint));
  } catch (err) {
    res.status(400).json({ error: String(err.message || "błąd").slice(0, 120) });
  }
});

app.use("/api", (_req, res) => res.status(404).json({ error: "brak" }));

if (isProd) {
  const dist = path.join(root, "dist");
  if (fs.existsSync(dist)) {
    // Prerendered public pages (scripts/prerender.mjs): route-specific <head> + static text for crawlers.
    const seoDir = path.join(dist, "seo");
    let seoRoutes = {};
    try {
      seoRoutes = JSON.parse(fs.readFileSync(path.join(seoDir, "routes.json"), "utf8"));
    } catch {
      console.error("Zorya: no dist/seo/routes.json, serving plain index.html");
    }
    const sendHtml = (res, file, status = 200) => {
      res.status(status);
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(file);
    };
    const pageFor = (p) => {
      const clean = p.length > 1 ? p.replace(/\/+$/, "") : p;
      if (clean === "/about") return seoRoutes["/en/about"];
      if (clean === "/app" || clean.startsWith("/app/")) return seoRoutes["/app/mapa"];
      return seoRoutes[clean];
    };
    app.get(["/about", "/about/"], (_req, res) => res.redirect(301, "/en/about"));
    app.get(["/", "/index.html"], (_req, res, next) => {
      const f = seoRoutes["/"];
      if (!f) return next();
      sendHtml(res, path.join(seoDir, f));
    });
    app.use(
      express.static(dist, {
        index: false,
        setHeaders(res, file) {
          const rel = path.relative(dist, file).split(path.sep).join("/");
          if (rel.startsWith("assets/")) res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
          else if (rel.startsWith("fonts/") || rel.startsWith("icons/") || rel.startsWith("geo/") || rel.endsWith(".png") || rel === "favicon.ico")
            res.setHeader("Cache-Control", "public, max-age=604800");
          else if (rel === "sw.js" || rel.endsWith(".html") || rel.endsWith(".webmanifest")) res.setHeader("Cache-Control", "no-cache");
          else if (rel === "robots.txt" || rel === "sitemap.xml") res.setHeader("Cache-Control", "public, max-age=3600");
          if (rel.startsWith("seo/")) res.setHeader("X-Robots-Tag", "noindex");
        },
      })
    );
    const bron = path.join(dist, "bron", "index.html");
    app.get(["/bron", "/bron/"], (_req, res, next) => (fs.existsSync(bron) ? sendHtml(res, bron) : next()));
    app.get("*", (req, res, next) => {
      if (req.path.startsWith("/api") || req.path.startsWith("/ws")) return next();
      const f = pageFor(req.path);
      if (f) {
        // Sub-routes of the app (e.g. /app/sygnaly) share the map page but are not separate pages.
        if (req.path.startsWith("/app") && req.path !== "/app/mapa") res.setHeader("X-Robots-Tag", "noindex, follow");
        return sendHtml(res, path.join(seoDir, f));
      }
      // Unknown path: real 404 (no soft-404), still the SPA so links keep working.
      res.setHeader("X-Robots-Tag", "noindex");
      if (seoRoutes["/404"]) return sendHtml(res, path.join(seoDir, seoRoutes["/404"]), 404);
      sendHtml(res, path.join(dist, "index.html"), 404);
    });
  }
}

// Malformed JSON, oversized bodies and anything unexpected: a short JSON error, never a stack trace.
app.use((err, _req, res, _next) => {
  const status = Number(err?.status || err?.statusCode) || 500;
  if (status >= 500) console.error("Zorya http", err?.message || err);
  if (res.headersSent) return;
  res.status(status).json({ error: status === 413 ? "za duże zapytanie" : status < 500 ? "złe zapytanie" : "błąd serwera" });
});

const server = http.createServer(app);
server.headersTimeout = 20_000;
server.requestTimeout = 30_000;
// Clients never send anything over the socket: tiny frames only, no compression bombs.
const wss = new WebSocketServer({ server, path: "/api/ws", maxPayload: 1024, perMessageDeflate: false });

function broadcast(data) {
  for (const c of wss.clients) {
    if (c.readyState !== 1) continue;
    // A stalled socket (TCP ZeroWindow) is terminated promptly so thousands of half-dead peers cannot pin GBs of RAM.
    if (c.bufferedAmount > WS_MAX_BUFFERED) {
      c.terminate();
      continue;
    }
    c.send(data);
  }
}

/** Side-feed revision tags pushed over WS so connected browsers fetch side snapshots only when they actually change. */
let lastRevFrame = "";
function buildRevFrame() {
  const ua = mergedSnapshot();
  const loc = localStore.snapshot();
  const air = `${notamSnapshot().fetched_at || ""}|${aupSnapshot().fetched_at || ""}|${airspaceSnapshot().fetched_at || ""}`;
  const gnss = gnssSnapshot();
  const net = netOutagesSnapshot();
  const pse = pseSnapshot();
  const bal = balticSnapshot(gnss);
  const env = environmentSnapshot();
  const brd = currentBorderBody();
  const ctx = contextSnapshot();
  const revs = {
    ua: `${ua.generated_at || ""}:${ua.objects?.length ?? 0}`,
    local: `${loc.generated_at || ""}:${loc.items?.length ?? 0}`,
    airspace: air,
    gnss: `${gnss.daily?.fetched_at || ""}:${gnss.live?.updated_at || ""}:${gnss.features?.features?.length ?? 0}`,
    net: `${net.fetched_at || ""}:${net.items?.length ?? 0}`,
    pse: `${pse.fetched_at || ""}:${pse.status}`,
    baltic: `${bal.fetched_at || ""}:${bal.items?.length ?? 0}:${bal.ais?.vessel_count ?? 0}:${bal.ais?.anomaly_count ?? 0}`,
    env: `${env.generated_at || ""}:${env.radiation?.anomaly_count ?? 0}:${env.fires?.items?.length ?? 0}:${env.seismic?.count_24h ?? 0}:${env.air?.elevated_count ?? 0}`,
    context: `${ctx.space.fetched_at || ""}:${ctx.cyber.fetched_at || ""}`,
    border: `${brd.metar?.fetched_at || ""}:${brd.cameras_blackout}:${brd.roads.length}:${brd.rail?.length ?? 0}`,
  };
  return JSON.stringify({ type: "rev", revs });
}
function checkAndBroadcastRevs() {
  try {
    const next = buildRevFrame();
    if (next !== lastRevFrame) {
      lastRevFrame = next;
      broadcast(lastRevFrame);
    }
  } catch {
    /* ignore transient snapshot error */
  }
}
/** The WS frame reuses the cached /api/state body: one JSON.stringify of the state per cycle. */
const frameFor = (st) => `{"type":"state","state":${cachedJson("state", st).body}}`;
let stateFrame = frameFor(state);
lastRevFrame = buildRevFrame();
const wsPerIp = new Map();

wss.on("connection", (socket, req) => {
  if (!isAllowedWsOrigin(req?.headers?.origin, req?.headers?.host, { isProd })) {
    socket.close(1008, "forbidden origin");
    return;
  }
  if (wss.clients.size > WS_MAX_CLIENTS) {
    socket.close(1013, "busy");
    return;
  }
  const ipKey = normalizeIpKey(clientIp(req));
  const cur = wsPerIp.get(ipKey) || 0;
  if (cur >= WS_MAX_PER_IP) {
    socket.close(1008, "too many connections");
    return;
  }
  wsPerIp.set(ipKey, cur + 1);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    const left = (wsPerIp.get(ipKey) || 1) - 1;
    if (left <= 0) wsPerIp.delete(ipKey);
    else wsPerIp.set(ipKey, left);
  };
  socket.isAlive = true;
  socket.on("pong", () => {
    socket.isAlive = true;
  });
  socket.on("message", () => undefined);
  socket.on("close", release);
  socket.on("error", () => {
    release();
    socket.terminate();
  });
  socket.send(stateFrame);
  if (lastRevFrame) socket.send(lastRevFrame);
});

// Heartbeat: half-open sockets (phone slept, NAT dropped) are terminated instead of piling up.
const heartbeat = setInterval(() => {
  for (const c of wss.clients) {
    if (c.isAlive === false) {
      c.terminate();
      continue;
    }
    c.isAlive = false;
    c.ping();
  }
}, 30_000);
heartbeat.unref();

let cycling = false;
async function cycle() {
  if (cycling) return;
  cycling = true;
  try {
    const t0 = Date.now();
    const live = await ingestLive();
    const now = Date.now();
    state = buildState(now, live.input, live.sources);
    stampHistory(historyBundle, state);
    historyVersion++;
    historySlices.clear();
    try {
      saveSnapshot("history_bundle", historyBundle, now);
    } catch {
      /* best effort */
    }
    for (const src of state.sources || []) {
      watchdog.record(src.id, {
        name: src.name || src.id,
        ok: !!src.ok && src.diode !== "dead",
        records: src.id === "adsb" ? src.records : src.ok ? 1 : 0,
        error: src.message || null,
        latencyMs: now - t0,
        expectNonEmpty: src.id === "adsb",
        now,
      });
    }
    if (live.local) localStore.merge(live.local, now);
    localStore.setStatus("rso", { name: "RSO (komunikaty.tvp.pl)", ...live.localStatus, records: live.local?.length ?? 0 });
    localStore.save();
    for (const ls of localStore.snapshot(now).sources || []) {
      watchdog.record(`local:${ls.id}`, {
        name: ls.name || ls.id,
        ok: ls.ok !== false,
        records: ls.records ?? 0,
        error: ls.error || null,
        expectNonEmpty: ls.id === "pge" || ls.id === "tauron",
        now,
      });
    }
    if (archiveOn) {
      try {
        archiveState(state);
      } catch (err) {
        console.error("Zorya archive", err.message || err);
      }
    }
    stateFrame = frameFor(state);
    broadcast(stateFrame);
    checkAndBroadcastRevs();
    void notifyFromState(state).catch((err) => console.error("Zorya push", err.message || err));
  } catch (err) {
    console.error("Zorya ingest", err.message || err);
  } finally {
    cycling = false;
  }
}

server.listen(PORT, HOST, () => {
  console.log(`Zorya fusion live http://${HOST}:${PORT}`);
  void cycle();
  setInterval(() => void cycle(), INGEST_EVERY_MS);
  setInterval(checkAndBroadcastRevs, 15_000).unref();
  startMapaUa();
  void startUaTracker({ dataDir: process.env.ZORYA_DATA_DIR || path.join(root, "data"), mapaUa: mapaUaSnapshot, neptun: neptunRaw });
  startNetOutages();
  startGnss();
  startNotams();
  startAup();
  startAirspace();
  startLocalFeeds();
  startOperators(localStore);
  startImgw(localStore);
  startPse();
  startBaltic();
  startEnvironment();
  startBorder();
  startContext();
  startOps({
    port: PORT,
    dataDir: process.env.ZORYA_DATA_DIR || path.join(root, "server"),
    collect: () => ({
      state,
      tracker: trackerHealth(),
      local: localStore.snapshot(),
      notam: notamSnapshot(),
      zones: airspaceSnapshot(),
      net: netOutagesSnapshot(),
      gnss: gnssSnapshot(),
      pse: pseSnapshot(),
      baltic: balticSnapshot(),
      env: environmentSnapshot(),
      metar: currentBorderBody().metar,
      context: contextSnapshot(),
    }),
  });
});

function shutdown() {
  localStore.save();
  try {
    saveSnapshot("history_bundle", historyBundle);
  } catch {
    /* ignore */
  }
  server.close();
  for (const c of wss.clients) c.terminate();
  setTimeout(() => process.exit(0), 500).unref();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
