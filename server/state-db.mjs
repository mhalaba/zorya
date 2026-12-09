/**
 * Operational SQLite WAL store + observability watchdog (`$ZORYA_DATA_DIR/state.sqlite`):
 * - `push_subs`: durable Web Push subscriptions (auto-migrated from legacy `push-subs.json`), atomic per-row
 *   cooldown & active-level updates, and LRU eviction of oldest unrefreshed endpoints instead of hard lockouts;
 * - `live_reports`: active 24 h user sightings so restarts/redeploys never wipe recent civic reports;
 * - `kv_snapshots`: rolling 12 h fusion history bundle (`history_bundle`) preserved across container restarts;
 * - `SourceWatchdog` & event-loop delay monitor for LAN-only `/api/metrics` and zero-records anomaly detection.
 */

import fs from "node:fs";
import path from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const STATE_DATA_DIR = process.env.ZORYA_DATA_DIR || path.resolve(here, "..", "data");
const DAY = 86_400_000;

let db = null;
let stmts = null;
let dbPath = null;

export function openStateDb(file = path.join(STATE_DATA_DIR, "state.sqlite")) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  dbPath = file;
  db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=NORMAL;
    CREATE TABLE IF NOT EXISTS push_subs (
      endpoint TEXT PRIMARY KEY,
      sub_json TEXT NOT NULL,
      places_json TEXT NOT NULL,
      lang TEXT NOT NULL DEFAULT 'pl',
      quiet_json TEXT,
      notify_clear INTEGER NOT NULL DEFAULT 1,
      last_json TEXT NOT NULL DEFAULT '{}',
      active_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ix_push_updated ON push_subs(updated_at);

    CREATE TABLE IF NOT EXISTS live_reports (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      observed_at TEXT NOT NULL,
      lat REAL NOT NULL,
      lon REAL NOT NULL,
      rounded_m INTEGER NOT NULL,
      note TEXT,
      area_id TEXT,
      state TEXT NOT NULL,
      received_at INTEGER NOT NULL,
      withdraw_until TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ix_live_reports_recv ON live_reports(received_at);

    CREATE TABLE IF NOT EXISTS kv_snapshots (
      key TEXT PRIMARY KEY,
      updated_at INTEGER NOT NULL,
      json TEXT NOT NULL
    );
  `);

  stmts = {
    allPush: db.prepare("SELECT * FROM push_subs ORDER BY updated_at ASC"),
    countPush: db.prepare("SELECT count(*) AS n FROM push_subs"),
    upsertPush: db.prepare(`
      INSERT INTO push_subs (endpoint, sub_json, places_json, lang, quiet_json, notify_clear, last_json, active_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(endpoint) DO UPDATE SET
        sub_json = excluded.sub_json,
        places_json = excluded.places_json,
        lang = excluded.lang,
        quiet_json = excluded.quiet_json,
        notify_clear = excluded.notify_clear,
        updated_at = excluded.updated_at
    `),
    updatePushState: db.prepare("UPDATE push_subs SET last_json = ?, active_json = ? WHERE endpoint = ?"),
    deletePush: db.prepare("DELETE FROM push_subs WHERE endpoint = ?"),
    pruneOldestPush: db.prepare(`
      DELETE FROM push_subs WHERE endpoint IN (
        SELECT endpoint FROM push_subs ORDER BY updated_at ASC LIMIT ?
      )
    `),

    insertLiveReport: db.prepare(`
      INSERT OR REPLACE INTO live_reports
        (id, kind, observed_at, lat, lon, rounded_m, note, area_id, state, received_at, withdraw_until)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    withdrawLiveReport: db.prepare("UPDATE live_reports SET state = 'withdrawn' WHERE id = ?"),
    loadLiveReports: db.prepare("SELECT * FROM live_reports WHERE received_at >= ? ORDER BY received_at ASC"),
    pruneLiveReports: db.prepare("DELETE FROM live_reports WHERE received_at < ?"),

    getKv: db.prepare("SELECT updated_at, json FROM kv_snapshots WHERE key = ?"),
    setKv: db.prepare(`
      INSERT INTO kv_snapshots (key, updated_at, json) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at, json = excluded.json
    `),
  };

  return db;
}

export function closeStateDb() {
  if (db) db.close();
  db = null;
  stmts = null;
  dbPath = null;
}

export function isStateDbOpen() {
  return !!db;
}

function safeParse(s, fallback) {
  if (!s) return fallback;
  try {
    return JSON.parse(s);
  } catch {
    return fallback;
  }
}

// ---- Push subscriptions persistence ---------------------------------------------------------------

export function migrateLegacyPushSubs(legacyFile, now = Date.now()) {
  if (!db || !legacyFile || !fs.existsSync(legacyFile)) return 0;
  const existing = Number(stmts.countPush.get()?.n || 0);
  if (existing > 0) return 0;
  let list = [];
  try {
    const parsed = JSON.parse(fs.readFileSync(legacyFile, "utf8"));
    if (Array.isArray(parsed)) list = parsed;
  } catch {
    return 0;
  }
  let imported = 0;
  db.exec("BEGIN");
  try {
    for (const row of list) {
      if (!row?.subscription?.endpoint || !Array.isArray(row.places) || !row.places.length) continue;
      stmts.upsertPush.run(
        row.subscription.endpoint,
        JSON.stringify(row.subscription),
        JSON.stringify(row.places),
        row.lang === "en" ? "en" : "pl",
        row.quiet ? JSON.stringify(row.quiet) : null,
        row.notifyClear === false ? 0 : 1,
        JSON.stringify(row.last || {}),
        JSON.stringify(row.active || {}),
        now,
        now
      );
      imported++;
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return imported;
}

export function loadPushSubsFromDb() {
  if (!db) return null;
  return stmts.allPush.all().map((r) => ({
    subscription: safeParse(r.sub_json, null),
    places: safeParse(r.places_json, []),
    lang: r.lang === "en" ? "en" : "pl",
    quiet: safeParse(r.quiet_json, null),
    notifyClear: r.notify_clear !== 0,
    last: safeParse(r.last_json, {}),
    active: safeParse(r.active_json, {}),
    created_at: r.created_at,
    updated_at: r.updated_at,
  })).filter((s) => s.subscription?.endpoint);
}

export function savePushSubToDb(entry, maxSubs = 10_000, now = Date.now()) {
  if (!db) return;
  const count = Number(stmts.countPush.get()?.n || 0);
  if (count >= maxSubs) {
    // Evict oldest unrefreshed entries so fresh subscribers are never locked out by dead tokens.
    stmts.pruneOldestPush.run(Math.max(1, count - maxSubs + 1));
  }
  stmts.upsertPush.run(
    entry.subscription.endpoint,
    JSON.stringify(entry.subscription),
    JSON.stringify(entry.places),
    entry.lang === "en" ? "en" : "pl",
    entry.quiet ? JSON.stringify(entry.quiet) : null,
    entry.notifyClear === false ? 0 : 1,
    JSON.stringify(entry.last || {}),
    JSON.stringify(entry.active || {}),
    entry.created_at || now,
    now
  );
}

export function updatePushSubRuntimeInDb(entries) {
  if (!db || !entries?.length) return;
  db.exec("BEGIN");
  try {
    for (const s of entries) {
      stmts.updatePushState.run(
        JSON.stringify(s.last || {}),
        JSON.stringify(s.active || {}),
        s.subscription.endpoint
      );
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function removePushSubsFromDb(endpoints) {
  if (!db || !endpoints?.length) return;
  db.exec("BEGIN");
  try {
    for (const ep of endpoints) stmts.deletePush.run(String(ep));
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

// ---- Live 24 h civic reports persistence ----------------------------------------------------------

export function saveLiveReportToDb(r) {
  if (!db || !r?.id) return;
  stmts.insertLiveReport.run(
    r.id,
    r.kind,
    r.observed_at,
    r.location.lat,
    r.location.lon,
    r.location.rounded_m || 500,
    r.note || "",
    r.area_id ?? null,
    r.state || "sent",
    r.received_at,
    r.withdraw_until
  );
}

export function withdrawLiveReportInDb(id) {
  if (!db) return;
  stmts.withdrawLiveReport.run(String(id));
}

export function loadLiveReportsFromDb(cutoffMs = Date.now() - DAY) {
  if (!db) return [];
  stmts.pruneLiveReports.run(cutoffMs);
  return stmts.loadLiveReports.all(cutoffMs).map((r) => ({
    id: r.id,
    kind: r.kind,
    observed_at: r.observed_at,
    location: { lat: r.lat, lon: r.lon, rounded_m: r.rounded_m },
    note: r.note || "",
    area_id: r.area_id,
    state: r.state,
    received_at: r.received_at,
    withdraw_until: r.withdraw_until,
  }));
}

// ---- Rolling history & KV snapshots ---------------------------------------------------------------

export function saveSnapshot(key, value, now = Date.now()) {
  if (!db) return;
  stmts.setKv.run(String(key), now, JSON.stringify(value));
}

export function loadSnapshot(key, maxAgeMs = 24 * 3600_000, now = Date.now()) {
  if (!db) return null;
  const row = stmts.getKv.get(String(key));
  if (!row || now - row.updated_at > maxAgeMs) return null;
  return safeParse(row.json, null);
}

/** Daily hot backup using SQLite VACUUM INTO (safe while WAL writers are active). */
export function backupStateDb(targetFile = dbPath ? `${dbPath}.bak` : null) {
  if (!db || !targetFile || dbPath === ":memory:") return false;
  try {
    if (fs.existsSync(targetFile)) fs.unlinkSync(targetFile);
    const escaped = targetFile.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${escaped}'`);
    return true;
  } catch {
    return false;
  }
}

export function stateDbStats() {
  if (!db) return { open: false };
  return {
    open: true,
    push_subs: Number(stmts.countPush.get()?.n || 0),
    live_reports: Number(db.prepare("SELECT count(*) AS n FROM live_reports").get()?.n || 0),
    snapshots: Number(db.prepare("SELECT count(*) AS n FROM kv_snapshots").get()?.n || 0),
  };
}

// ---- Zero-records anomaly watchdog & runtime metrics ----------------------------------------------

export class SourceWatchdog {
  constructor() {
    this.sources = new Map();
  }

  /**
   * Record one poll outcome for `id`.
   * When `expectNonEmpty` is true and a previously-populated (or baseline-expected) source returns `ok: true` with
   * 0 records for >= `zeroThreshold` consecutive cycles, flags `degraded: true` ("cicha ślepota parsera").
   */
  record(id, { name, ok, records = 0, error = null, latencyMs = null, expectNonEmpty = false, zeroThreshold = 2, now = Date.now() } = {}) {
    const prev = this.sources.get(id) || {
      id,
      name: name || id,
      everHadRecords: false,
      consecutiveZeros: 0,
      consecutiveFails: 0,
      lastOkAt: null,
      lastNonEmptyAt: null,
    };
    const n = Number.isFinite(records) ? Math.max(0, records) : 0;
    const everHadRecords = prev.everHadRecords || n > 0;
    const consecutiveZeros = ok ? (n === 0 ? prev.consecutiveZeros + 1 : 0) : prev.consecutiveZeros;
    const consecutiveFails = ok ? 0 : prev.consecutiveFails + 1;
    const zeroAnomaly =
      ok && n === 0 && consecutiveZeros >= zeroThreshold && (expectNonEmpty || prev.everHadRecords);

    const entry = {
      id,
      name: name || prev.name,
      ok: !!ok,
      degraded: !ok || zeroAnomaly,
      degraded_reason: !ok
        ? String(error || "błąd pobierania").slice(0, 140)
        : zeroAnomaly
          ? `0 rekordów przez ${consecutiveZeros} cykle z rzędu (możliwa zmiana formatu źródła)`
          : null,
      records: n,
      latency_ms: latencyMs != null ? Math.round(latencyMs) : null,
      updated_at: new Date(now).toISOString(),
      last_ok_at: ok ? new Date(now).toISOString() : prev.lastOkAt,
      last_non_empty_at: n > 0 ? new Date(now).toISOString() : prev.lastNonEmptyAt,
      everHadRecords,
      consecutiveZeros,
      consecutiveFails,
      lastOkAt: ok ? new Date(now).toISOString() : prev.lastOkAt,
      lastNonEmptyAt: n > 0 ? new Date(now).toISOString() : prev.lastNonEmptyAt,
    };
    this.sources.set(id, entry);
    return entry;
  }

  snapshot() {
    return [...this.sources.values()].map(({ everHadRecords: _a, lastOkAt: _b, lastNonEmptyAt: _c, ...pub }) => pub);
  }
}

export const watchdog = new SourceWatchdog();

const loopHistogram = monitorEventLoopDelay({ resolution: 20 });
loopHistogram.enable();

export function runtimeMetrics({ wsClients = 0, archive = null } = {}) {
  const mem = process.memoryUsage();
  return {
    generated_at: new Date().toISOString(),
    uptime_s: Math.round(process.uptime()),
    ws_clients: wsClients,
    memory_mb: {
      rss: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
      heap_used: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
      heap_total: Math.round((mem.heapTotal / (1024 * 1024)) * 10) / 10,
    },
    event_loop_delay_ms: {
      p50: Math.round((loopHistogram.percentile(50) / 1e6) * 100) / 100,
      p99: Math.round((loopHistogram.percentile(99) / 1e6) * 100) / 100,
      max: Math.round((loopHistogram.max / 1e6) * 100) / 100,
    },
    state_db: stateDbStats(),
    archive,
    sources: watchdog.snapshot(),
  };
}
