/**
 * Calm environmental & CBRN verification layer (`GET /api/environment`):
 * 1. Gamma radiation dose-rate monitoring (PAA PMS stations / EURDEP / configurable JSON/CSV feed via `ZORYA_RADIATION_URL`):
 *    - converts nSv/h → µSv/h automatically when needed,
 *    - calm-by-default anti-panic summary ("Tło naturalne w normie ~0,09 µSv/h"),
 *    - flags statistical / threshold anomalies only above 0.30 µSv/h ("elevated") or 1.00 µSv/h ("alert"), requiring
 *      multi-station corroboration before raising national status so a single faulty Geiger tube never triggers panic.
 * 2. Satellite thermal anomalies / large fires (NASA FIRMS VIIRS 375 m, optional `NASA_FIRMS_KEY`):
 *    - clusters VIIRS hotspots within 2 km over Poland and the border belt, filtering low-FRP industrial flares.
 */

import { voivodeshipAt } from "./fusion.mjs";
import { gminaAt } from "./admin.mjs";
import { envFlag, fetchText } from "./util.mjs";

export const ENV_ENABLED = envFlag("ZORYA_ENV_ENABLED");
const RAD_URL = String(process.env.ZORYA_RADIATION_URL || "").trim();
const FIRMS_KEY = String(process.env.NASA_FIRMS_KEY || "").trim();
const FIRMS_BASE = (process.env.ZORYA_FIRMS_BASE || "https://firms.modaps.eosdis.nasa.gov/api/area/csv").replace(/\/$/, "");
const EVERY_MS = 30 * 60_000;
const BOX = { minLat: 48.7, maxLat: 55.2, minLon: 13.8, maxLon: 26.5 };

// Normal natural gamma background in Poland: 0.05 – 0.20 µSv/h.
export const ELEVATED_USVH = 0.30;
export const ALERT_USVH = 1.00;

function toUsvh(val, unit = "uSv/h") {
  const n = Number(String(val ?? "").replace(",", "."));
  if (!Number.isFinite(n) || n < 0 || n > 100_000) return null;
  const u = String(unit || "").toLowerCase();
  if (u.includes("nsv")) return Math.round((n / 1000) * 1000) / 1000;
  if (u.includes("msv")) return Math.round(n * 1000 * 1000) / 1000;
  return Math.round(n * 1000) / 1000;
}

/**
 * Evaluate raw radiation station readings (array of objects or PAA CSV rows) into calm stations + summary.
 */
export function evaluateRadiation(input, now = Date.now()) {
  let rawRows = [];
  if (typeof input === "string") {
    const lines = input.trim().split(/\r?\n/);
    const sep = lines[0]?.includes(";") ? ";" : ",";
    const cols = (lines[0] || "").split(sep).map((c) => c.trim().toLowerCase().replace(/^"|"$/g, ""));
    for (const line of lines.slice(1)) {
      if (!line.trim()) continue;
      const parts = line.split(sep).map((c) => c.trim().replace(/^"|"$/g, ""));
      const obj = Object.fromEntries(cols.map((c, i) => [c, parts[i]]));
      rawRows.push(obj);
    }
  } else if (Array.isArray(input)) {
    rawRows = input;
  } else if (Array.isArray(input?.features)) {
    rawRows = input.features.map((f) => ({
      ...f.properties,
      lon: f.geometry?.coordinates?.[0] ?? f.properties?.lon,
      lat: f.geometry?.coordinates?.[1] ?? f.properties?.lat,
    }));
  } else if (Array.isArray(input?.stations)) {
    rawRows = input.stations;
  }

  const stations = [];
  for (const r of rawRows) {
    if (!r) continue;
    const lat = Number(String(r.lat ?? r.latitude ?? r.szerokosc ?? "").replace(",", "."));
    const lon = Number(String(r.lon ?? r.lng ?? r.longitude ?? r.dlugosc ?? "").replace(",", "."));
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (lat < BOX.minLat || lat > BOX.maxLat || lon < BOX.minLon || lon > BOX.maxLon) continue;
    const rawVal = r.usvh ?? r.dose_rate ?? r.moc_dawki ?? r.value ?? r.wartosc;
    const unit = r.unit ?? r.jednostka ?? (Number(rawVal) > 15 && !r.usvh ? "nSv/h" : "uSv/h");
    const usvh = toUsvh(rawVal, unit);
    if (usvh == null) continue;
    const level = usvh >= ALERT_USVH ? "alert" : usvh >= ELEVATED_USVH ? "elevated" : "normal";
    const g = gminaAt(lat, lon);
    const voiv = g?.woj || voivodeshipAt(lat, lon) || null;
    stations.push({
      id: String(r.id || r.kod || r.station_id || r.nazwa || `${lat.toFixed(3)},${lon.toFixed(3)}`).slice(0, 64),
      name: String(r.name || r.nazwa || r.station || r.miejscowosc || "Stacja PMS").slice(0, 80),
      lat: Math.round(lat * 1e4) / 1e4,
      lon: Math.round(lon * 1e4) / 1e4,
      usvh,
      level,
      anomaly: level !== "normal",
      voivodeship: voiv,
      gmina: g?.id || null,
      measured_at: r.measured_at || r.timestamp || r.data || new Date(now).toISOString(),
    });
  }

  const vals = stations.map((s) => s.usvh).sort((a, b) => a - b);
  const median = vals.length ? vals[Math.floor(vals.length / 2)] : null;
  const max = vals.length ? vals[vals.length - 1] : null;
  const alerts = stations.filter((s) => s.level === "alert");
  const elevated = stations.filter((s) => s.level !== "normal");

  // Require >= 2 corroborated stations for national "alert" so a single sensor glitch is reported calmly as "single_sensor".
  let status = "normal";
  let label_pl = vals.length
    ? `Tło promieniowania w normie (mediana ${median?.toFixed(2).replace(".", ",")} µSv/h)`
    : "Brak skonfigurowanego strumienia stacji PMS (PAA: mapa.paa.gov.pl)";
  if (alerts.length >= 2) {
    status = "alert";
    label_pl = `Podwyższona moc dawki na ${alerts.length} stacjach (maks. ${max?.toFixed(2).replace(".", ",")} µSv/h) — sprawdź komunikaty PAA`;
  } else if (elevated.length >= 2 || alerts.length === 1) {
    status = "elevated";
    label_pl =
      alerts.length === 1 && elevated.length === 1
        ? `Pojedynczy odczyt powyżej normy (${alerts[0].name}: ${alerts[0].usvh.toFixed(2).replace(".", ",")} µSv/h) — brak potwierdzenia na sąsiednich stacjach`
        : `Nieznacznie podwyższone tło na ${elevated.length} stacjach (maks. ${max?.toFixed(2).replace(".", ",")} µSv/h)`;
  }

  return {
    status,
    label_pl,
    station_count: stations.length,
    anomaly_count: elevated.length,
    median_usvh: median,
    max_usvh: max,
    anomalies: elevated,
    stations,
  };
}

// ---- NASA FIRMS VIIRS 375 m thermal anomalies ----------------------------------------------------

function distKm(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r;
  const dLon = (lon2 - lon1) * r * Math.cos(((lat1 + lat2) / 2) * r);
  return 6371 * Math.hypot(dLat, dLon);
}

/** Parse NASA FIRMS VIIRS CSV (`latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,instrument,confidence,version,bright_ti5,frp,daynight`) into clustered hotspots. */
export function parseFirmsCsv(csv) {
  const lines = String(csv || "").trim().split(/\r?\n/);
  if (lines.length < 2) return [];
  const cols = lines[0].split(",").map((s) => s.trim().toLowerCase());
  const iLat = cols.indexOf("latitude");
  const iLon = cols.indexOf("longitude");
  const iDate = cols.indexOf("acq_date");
  const iTime = cols.indexOf("acq_time");
  const iConf = cols.indexOf("confidence");
  const iFrp = cols.indexOf("frp");
  if (iLat < 0 || iLon < 0) return [];

  const points = [];
  for (const line of lines.slice(1)) {
    const p = line.split(",");
    const lat = Number(p[iLat]);
    const lon = Number(p[iLon]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (lat < BOX.minLat || lat > BOX.maxLat || lon < BOX.minLon || lon > BOX.maxLon) continue;
    const conf = String(p[iConf] || "n").trim().toLowerCase();
    const frp = Number(p[iFrp]) || 0;
    if (conf === "l" && frp < 5) continue;
    const d = String(p[iDate] || "").trim();
    const t = String(p[iTime] || "0000").trim().padStart(4, "0");
    const ts = d ? `${d}T${t.slice(0, 2)}:${t.slice(2, 4)}:00Z` : null;
    points.push({ lat, lon, frp, conf, ts });
  }

  // Greedy 2.2 km spatial clustering: single low-FRP agricultural burns are suppressed, multi-pixel or high-FRP fires kept.
  const clusters = [];
  for (const pt of points) {
    const hit = clusters.find((c) => distKm(c.lat, c.lon, pt.lat, pt.lon) <= 2.2);
    if (hit) {
      const n = hit.pixels + 1;
      hit.lat = (hit.lat * hit.pixels + pt.lat) / n;
      hit.lon = (hit.lon * hit.pixels + pt.lon) / n;
      hit.pixels = n;
      hit.max_frp = Math.max(hit.max_frp, pt.frp);
      hit.sum_frp = Math.round((hit.sum_frp + pt.frp) * 10) / 10;
      if (pt.conf === "h") hit.high_conf = true;
      if (pt.ts && (!hit.latest_at || pt.ts > hit.latest_at)) hit.latest_at = pt.ts;
    } else {
      clusters.push({
        lat: pt.lat,
        lon: pt.lon,
        pixels: 1,
        max_frp: pt.frp,
        sum_frp: Math.round(pt.frp * 10) / 10,
        high_conf: pt.conf === "h",
        latest_at: pt.ts,
      });
    }
  }

  return clusters
    .filter((c) => c.pixels >= 2 || c.max_frp >= 15 || c.high_conf)
    .map((c, idx) => {
      const lat = Math.round(c.lat * 1e4) / 1e4;
      const lon = Math.round(c.lon * 1e4) / 1e4;
      const g = gminaAt(lat, lon);
      const voiv = g?.woj || voivodeshipAt(lat, lon) || null;
      return {
        id: `firms-${idx + 1}-${lat}-${lon}`,
        lat,
        lon,
        pixels: c.pixels,
        frp_mw: c.sum_frp,
        high_confidence: c.high_conf,
        latest_at: c.latest_at,
        gmina: g?.id || null,
        place_name: g?.name || (voiv ? `woj. ${voiv}` : "strefa przygraniczna"),
        voivodeship: voiv,
      };
    })
    .sort((a, b) => b.frp_mw - a.frp_mw)
    .slice(0, 100);
}

let snap = {
  enabled: ENV_ENABLED,
  generated_at: new Date().toISOString(),
  radiation: {
    enabled: !!RAD_URL,
    ok: false,
    url: "https://monitoring.paa.gov.pl/",
    ...evaluateRadiation([]),
  },
  fires: {
    enabled: !!FIRMS_KEY,
    ok: false,
    items: [],
    error: FIRMS_KEY ? "jeszcze nie pobrano" : "opcjonalne (ustaw NASA_FIRMS_KEY)",
  },
};
let timer = null;

async function pollEnvironment() {
  const now = Date.now();
  let radiation = snap.radiation;
  if (RAD_URL) {
    try {
      const text = await fetchText(RAD_URL, { timeout: 20_000 });
      const input = text.trimStart().startsWith("{") || text.trimStart().startsWith("[") ? JSON.parse(text) : text;
      radiation = {
        enabled: true,
        ok: true,
        url: "https://monitoring.paa.gov.pl/",
        fetched_at: new Date(now).toISOString(),
        error: null,
        ...evaluateRadiation(input, now),
      };
    } catch (err) {
      radiation = {
        ...radiation,
        enabled: true,
        ok: false,
        error: String(err.message || err).slice(0, 120),
      };
    }
  }

  let fires = snap.fires;
  if (FIRMS_KEY) {
    try {
      const bbox = `${BOX.minLon},${BOX.minLat},${BOX.maxLon},${BOX.maxLat}`;
      const csv = await fetchText(`${FIRMS_BASE}/${encodeURIComponent(FIRMS_KEY)}/VIIRS_SNPP_NRT/${bbox}/1`, {
        timeout: 25_000,
      });
      fires = {
        enabled: true,
        ok: true,
        fetched_at: new Date(now).toISOString(),
        error: null,
        items: parseFirmsCsv(csv),
      };
    } catch (err) {
      fires = {
        ...fires,
        enabled: true,
        ok: false,
        error: String(err.message || err).slice(0, 120),
      };
    }
  }

  snap = {
    enabled: ENV_ENABLED,
    generated_at: new Date(now).toISOString(),
    radiation,
    fires,
  };
}

export function startEnvironment() {
  if (!ENV_ENABLED || timer) return;
  if (RAD_URL || FIRMS_KEY) {
    void pollEnvironment();
    timer = setInterval(() => void pollEnvironment(), EVERY_MS);
    timer.unref?.();
  }
}

export function environmentSnapshot() {
  return snap;
}
