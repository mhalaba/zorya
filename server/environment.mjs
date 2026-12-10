/**
 * Calm environmental & CBRN verification layer (`GET /api/environment`):
 * 1. Gamma radiation dose-rate monitoring (PAA PMS stations / EURDEP / configurable JSON/CSV feed via `ZORYA_RADIATION_URL`):
 *    - converts nSv/h → µSv/h automatically when needed,
 *    - calm-by-default anti-panic summary ("Tło naturalne w normie ~0,09 µSv/h"),
 *    - flags statistical / threshold anomalies only above 0.30 µSv/h ("elevated") or 1.00 µSv/h ("alert"), requiring
 *      multi-station corroboration before raising national status so a single faulty Geiger tube never triggers panic.
 * 2. Satellite thermal anomalies / large fires (NASA FIRMS VIIRS 375 m, optional `NASA_FIRMS_KEY`):
 *    - clusters VIIRS hotspots within 2 km over Poland and the border belt, filtering low-FRP industrial flares.
 * 3. Air quality & smoke plumes (Open-Meteo AQ / GIOŚ + wind vectors) & real-time convective lightning detection.
 * 4. Regional seismicity & Upper Silesia / LGOM mining tremors (EMSC FDSNWS / IGPAS).
 */

import { voivodeshipAt } from "./fusion.mjs";
import { gminaAt } from "./admin.mjs";
import { envFlag, fetchText } from "./util.mjs";

export const ENV_ENABLED = envFlag("ZORYA_ENV_ENABLED");
export const AIR_ENABLED = envFlag("ZORYA_AIR_ENABLED");
export const SEISMIC_ENABLED = envFlag("ZORYA_SEISMIC_ENABLED");
const RAD_URL = String(process.env.ZORYA_RADIATION_URL || "").trim();
const FIRMS_KEY = String(process.env.NASA_FIRMS_KEY || "").trim();
const FIRMS_BASE = (process.env.ZORYA_FIRMS_BASE || "https://firms.modaps.eosdis.nasa.gov/api/area/csv").replace(/\/$/, "");
const AIR_AQ_URL = process.env.ZORYA_AIR_AQ_URL || "https://air-quality-api.open-meteo.com/v1/air-quality";
const AIR_WX_URL = process.env.ZORYA_AIR_WX_URL || "https://api.open-meteo.com/v1/forecast";
const GIOS_AQ_BASE = (process.env.ZORYA_GIOS_AQ_BASE || "https://api.gios.gov.pl/pjp-api/v1/rest/aqindex/getIndex").replace(/\/$/, "");
const SEISMIC_URL =
  process.env.ZORYA_SEISMIC_URL ||
  "https://www.seismicportal.eu/fdsnws/event/1/query?format=json&minlat=48.8&maxlat=55.0&minlon=14.0&maxlon=24.5&limit=30";
const LIGHTNING_URL = String(process.env.ZORYA_LIGHTNING_URL || "").trim();
const EVERY_MS = 15 * 60_000;
const BOX = { minLat: 48.7, maxLat: 55.2, minLon: 13.8, maxLon: 26.5 };

export const AIR_HUBS = [
  { id: "hub-katowice", name: "Katowice", lat: 50.2649, lon: 19.0238, gios_id: 114 },
  { id: "hub-krakow", name: "Kraków", lat: 50.0619, lon: 19.9369, gios_id: 400 },
  { id: "hub-warszawa", name: "Warszawa", lat: 52.2297, lon: 21.0122, gios_id: 544 },
  { id: "hub-wroclaw", name: "Wrocław", lat: 51.1079, lon: 17.0385, gios_id: 117 },
  { id: "hub-poznan", name: "Poznań", lat: 52.4064, lon: 16.9252, gios_id: 945 },
  { id: "hub-gdansk", name: "Gdańsk", lat: 54.352, lon: 18.6466, gios_id: 729 },
  { id: "hub-szczecin", name: "Szczecin", lat: 53.4285, lon: 14.5528, gios_id: 1012 },
  { id: "hub-lodz", name: "Łódź", lat: 51.7592, lon: 19.456, gios_id: 344 },
  { id: "hub-lublin", name: "Lublin", lat: 51.2465, lon: 22.5684, gios_id: 237 },
  { id: "hub-rzeszow", name: "Rzeszów", lat: 50.0412, lon: 21.9991, gios_id: 660 },
  { id: "hub-bialystok", name: "Białystok", lat: 53.1325, lon: 23.1688, gios_id: 576 },
  { id: "hub-olsztyn", name: "Olsztyn", lat: 53.7784, lon: 20.4801, gios_id: 902 },
  { id: "hub-kielce", name: "Kielce", lat: 50.8661, lon: 20.6286, gios_id: 851 },
  { id: "hub-opole", name: "Opole", lat: 50.6751, lon: 17.9213, gios_id: 515 },
  { id: "hub-bydgoszcz", name: "Bydgoszcz", lat: 53.1235, lon: 18.0084, gios_id: 162 },
  { id: "hub-zielonagora", name: "Zielona Góra", lat: 51.9356, lon: 15.5062, gios_id: 291 },
  { id: "hub-rybnik", name: "Rybnik", lat: 50.097, lon: 18.546, gios_id: 632 },
  { id: "hub-zakopane", name: "Zakopane", lat: 49.299, lon: 19.949, gios_id: 411 },
  { id: "hub-przemysl", name: "Przemyśl", lat: 49.782, lon: 22.769, gios_id: 649 },
  { id: "hub-suwalki", name: "Suwałki", lat: 54.099, lon: 22.93, gios_id: 583 },
];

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

// ---- Air quality, wind plumes, lightning & EMSC seismicity -----------------------------------------

export function compassPl(deg) {
  if (!Number.isFinite(Number(deg))) return "";
  const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  const idx = Math.round((((Number(deg) % 360) + 360) % 360) / 45) % 8;
  return dirs[idx];
}

function asHubList(input) {
  if (!input) return [];
  return Array.isArray(input) ? input : [input];
}

/**
 * Evaluates air quality (PM2.5, PM10, SO2, NO2, EU AQI) + wind plumes + convective lightning
 * across Polish monitoring hubs and enriches VIIRS thermal fire hotspots with downwind plume notes.
 */
export function evaluateAirAndPlumes(hubs = AIR_HUBS, aqInput = [], wxInput = [], fires = []) {
  const aqList = asHubList(aqInput);
  const wxList = asHubList(wxInput);
  const stations = [];
  const lightningCells = [];

  for (let i = 0; i < hubs.length; i++) {
    const h = hubs[i];
    const aq = aqList[i]?.current || aqList[i] || {};
    const wx = wxList[i]?.current || wxList[i] || {};
    const pm2_5 = Number.isFinite(Number(aq.pm2_5)) ? Math.round(Number(aq.pm2_5) * 10) / 10 : null;
    const pm10 = Number.isFinite(Number(aq.pm10)) ? Math.round(Number(aq.pm10) * 10) / 10 : null;
    const so2 = Number.isFinite(Number(aq.sulphur_dioxide)) ? Math.round(Number(aq.sulphur_dioxide) * 10) / 10 : null;
    const no2 = Number.isFinite(Number(aq.nitrogen_dioxide)) ? Math.round(Number(aq.nitrogen_dioxide) * 10) / 10 : null;
    const aqi = Number.isFinite(Number(aq.european_aqi)) ? Math.round(Number(aq.european_aqi)) : null;

    const windSpeed = Number.isFinite(Number(wx.wind_speed_10m)) ? Math.round(Number(wx.wind_speed_10m)) : null;
    const windDir = Number.isFinite(Number(wx.wind_direction_10m)) ? Math.round(Number(wx.wind_direction_10m)) : null;
    const weatherCode = Number.isFinite(Number(wx.weather_code)) ? Number(wx.weather_code) : null;
    const cape = Number.isFinite(Number(wx.cape)) ? Math.round(Number(wx.cape)) : null;

    let level = "normal";
    if ((pm2_5 ?? 0) >= 110 || (pm10 ?? 0) >= 180 || (so2 ?? 0) >= 350 || (aqi ?? 0) >= 100) {
      level = "alert";
    } else if ((pm2_5 ?? 0) >= 50 || (pm10 ?? 0) >= 90 || (so2 ?? 0) >= 125 || (aqi ?? 0) >= 75) {
      level = "elevated";
    }

    const downwind_deg = windDir != null ? Math.round((windDir + 180) % 360) : null;
    const plume_note_pl =
      level !== "normal" && windSpeed != null && windSpeed >= 4 && windDir != null && downwind_deg != null
        ? `Wiatr z ${compassPl(windDir)} (${windSpeed} km/h) niesie smugę w kier. ${compassPl(downwind_deg)}`
        : null;

    const g = gminaAt(h.lat, h.lon);
    stations.push({
      id: h.id,
      name: h.name,
      lat: h.lat,
      lon: h.lon,
      gios_id: h.gios_id ?? null,
      voivodeship: g?.woj || voivodeshipAt(h.lat, h.lon) || null,
      pm2_5,
      pm10,
      so2,
      no2,
      aqi,
      level,
      wind_kmh: windSpeed,
      wind_deg: windDir,
      downwind_deg,
      plume_note_pl,
    });

    const isThunder = [95, 96, 99].includes(weatherCode);
    if (isThunder || (cape != null && cape >= 900)) {
      lightningCells.push({
        id: `lt-${h.id}`,
        name: h.name,
        lat: h.lat,
        lon: h.lon,
        weather_code: weatherCode,
        cape,
        thunderstorm: isThunder,
      });
    }
  }

  const enrichedFires = (Array.isArray(fires) ? fires : []).map((f) => {
    let nearest = null;
    let bestKm = Infinity;
    for (const s of stations) {
      const km = distKm(f.lat, f.lon, s.lat, s.lon);
      if (km < bestKm) {
        bestKm = km;
        nearest = s;
      }
    }
    if (!nearest || nearest.wind_kmh == null || nearest.wind_deg == null) return f;
    const dw = Math.round((nearest.wind_deg + 180) % 360);
    return {
      ...f,
      wind_kmh: nearest.wind_kmh,
      downwind_deg: dw,
      plume_note_pl: `Wiatr ${compassPl(nearest.wind_deg)} (${nearest.wind_kmh} km/h) → smuga w kier. ${compassPl(dw)}`,
    };
  });

  const validAqi = stations.map((s) => s.aqi).filter((v) => v != null);
  const validPm = stations.map((s) => s.pm2_5).filter((v) => v != null);
  const elevated = stations.filter((s) => s.level !== "normal");
  const alertStations = stations.filter((s) => s.level === "alert");
  const maxAqi = validAqi.length ? Math.max(...validAqi) : null;
  const maxPm25 = validPm.length ? Math.max(...validPm) : null;

  let status = "normal";
  let label_pl = stations.length
    ? `Jakość powietrza w normie (maks. EU AQI ${maxAqi ?? "—"}, PM2.5 ${maxPm25 != null ? String(maxPm25).replace(".", ",") : "—"} µg/m³)`
    : "Brak odczytów jakości powietrza";
  if (alertStations.length > 0) {
    status = "alert";
    const worst = [...alertStations].sort((a, b) => (b.pm2_5 ?? 0) - (a.pm2_5 ?? 0))[0];
    label_pl = `Wysokie stężenie zanieczyszczeń/dymu: ${worst.name} (PM2.5 ${worst.pm2_5 ?? "?"} µg/m³)${worst.plume_note_pl ? ` — ${worst.plume_note_pl}` : ""}`;
  } else if (elevated.length > 0) {
    status = "elevated";
    const worst = [...elevated].sort((a, b) => (b.pm2_5 ?? 0) - (a.pm2_5 ?? 0))[0];
    label_pl = `Podwyższone pyły/smug dymowy na ${elevated.length} stacjach (maks. ${worst.name}: PM2.5 ${worst.pm2_5 ?? "?"} µg/m³)`;
  }

  return {
    air: {
      status,
      label_pl,
      station_count: stations.length,
      elevated_count: elevated.length,
      max_aqi: maxAqi,
      max_pm25: maxPm25,
      stations,
    },
    lightningCells,
    enrichedFires,
  };
}

/** Parse EMSC FDSNWS GeoJSON events inside Poland & border belt within last 72 h. */
export function parseSeismicGeoJson(payload, now = Date.now()) {
  let obj = payload;
  if (typeof payload === "string") {
    try {
      obj = JSON.parse(payload);
    } catch {
      return { status: "normal", count_24h: 0, max_mag: null, label_pl: "Błąd odczytu danych sejsmicznych", items: [] };
    }
  }
  const features = Array.isArray(obj?.features) ? obj.features : [];
  const items = [];
  for (const f of features) {
    const p = f?.properties || {};
    const coords = f?.geometry?.coordinates || [];
    const lat = Number(p.lat ?? coords[1]);
    const lon = Number(p.lon ?? coords[0]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (lat < BOX.minLat || lat > BOX.maxLat || lon < BOX.minLon || lon > BOX.maxLon) continue;
    const ts = Date.parse(p.time || p.lastupdate || "");
    if (!Number.isFinite(ts) || now - ts > 72 * 3_600_000) continue;
    const mag = Number(p.mag);
    if (!Number.isFinite(mag)) continue;
    const depth = Number(p.depth);
    const depth_km = Number.isFinite(depth) ? Math.round(Math.abs(depth) * 10) / 10 : null;
    const g = gminaAt(lat, lon);
    const voiv = g?.woj || voivodeshipAt(lat, lon) || null;
    items.push({
      id: String(f.id || p.unid || p.source_id || `seis-${ts}-${lat}`).slice(0, 64),
      lat: Math.round(lat * 1e4) / 1e4,
      lon: Math.round(lon * 1e4) / 1e4,
      mag: Math.round(mag * 10) / 10,
      depth_km,
      time: new Date(ts).toISOString(),
      auth: String(p.auth || p.source_catalog || "EMSC").slice(0, 32),
      kind: depth_km != null && depth_km <= 15 && mag < 4.2 ? "mining_or_local" : "tectonic",
      place_name: String(g?.name || p.flynn_region || "region przygraniczny").slice(0, 80),
      powiat: g?.pow || null,
      voivodeship: voiv,
    });
  }
  items.sort((a, b) => Date.parse(b.time) - Date.parse(a.time));

  const last24 = items.filter((it) => now - Date.parse(it.time) <= 24 * 3_600_000);
  const maxMag = last24.length ? Math.max(...last24.map((it) => it.mag)) : null;
  const top24 = last24.length ? [...last24].sort((a, b) => b.mag - a.mag)[0] : null;
  const status = maxMag != null && maxMag >= 4.0 ? "elevated" : "normal";
  const label_pl =
    last24.length && top24
      ? `Ostatnie 24 h: ${last24.length} wstrząs${last24.length === 1 ? "" : last24.length < 5 ? "y" : "ów"} regionaln${last24.length === 1 ? "y/górniczy" : "ych/górniczych"} (maks. M${top24.mag.toFixed(1).replace(".", ",")} — ${top24.place_name})`
      : "Brak odczuwalnych wstrząsów sejsmicznych w ostatnich 24 h";

  return {
    status,
    count_24h: last24.length,
    max_mag: maxMag,
    label_pl,
    items: items.slice(0, 30),
  };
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
  air: {
    enabled: AIR_ENABLED,
    ok: false,
    ...evaluateAirAndPlumes([], [], [], []).air,
  },
  seismic: {
    enabled: SEISMIC_ENABLED,
    ok: false,
    ...parseSeismicGeoJson({ features: [] }),
  },
  lightning: {
    enabled: AIR_ENABLED || !!LIGHTNING_URL,
    ok: false,
    active_cells: 0,
    cells: [],
  },
};
let timer = null;

/** Correlate civic `huk` report against recent regional/mining seismic events within 45 km & 90 min. */
export function correlateSeismicAt(lat, lon, items = snap.seismic?.items, now = Date.now()) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Array.isArray(items)) return null;
  const hits = items
    .map((it) => {
      const ts = Date.parse(it.time || "");
      const minAgo = Number.isFinite(ts) ? Math.round((now - ts) / 60_000) : Infinity;
      const km = Math.round(distKm(lat, lon, it.lat, it.lon));
      return { it, minAgo, km };
    })
    .filter((x) => x.minAgo >= -5 && x.minAgo <= 90 && x.km <= 45)
    .sort((a, b) => a.km - b.km || a.minAgo - b.minAgo);
  if (!hits.length) return null;
  const top = hits[0];
  const magStr = Number(top.it.mag).toFixed(1).replace(".", ",");
  const kindPl = top.it.kind === "mining_or_local" ? "wstrząs sejsmiczny/górniczy" : "wstrząs sejsmiczny";
  return {
    active: true,
    mag: top.it.mag,
    place_name: top.it.place_name,
    closest_km: top.km,
    minutes_ago: Math.max(0, top.minAgo),
    auth: top.it.auth || "EMSC",
    note_pl: `W promieniu ${top.km} km zarejestrowano ${kindPl} M${magStr} (${Math.max(0, top.minAgo)} min temu, ${top.it.place_name}, ${top.it.auth || "EMSC"}) — prawdopodobna przyczyna odczuwalnego huku lub drgań.`,
  };
}

/** Correlate civic `huk` / `brak_pradu` report against active convective/lightning cells within 45 km. */
export function correlateLightningAt(lat, lon, cells = snap.lightning?.cells) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Array.isArray(cells)) return null;
  const hits = cells
    .map((c) => ({ c, km: Math.round(distKm(lat, lon, c.lat, c.lon)) }))
    .filter((x) => x.km <= 45)
    .sort((a, b) => a.km - b.km);
  if (!hits.length) return null;
  const top = hits[0];
  return {
    active: true,
    count: hits.length,
    title: "Wyładowania atmosferyczne / burza konwekcyjna",
    level: top.c.thunderstorm ? 2 : 1,
    note_pl: `Aktywna burza / wyładowania atmosferyczne w promieniu ${top.km} km (${top.c.name}) — możliwa przyczyna huku lub wahań napięcia.`,
  };
}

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

  let fireItems = snap.fires.items || [];
  let fires = snap.fires;
  if (FIRMS_KEY) {
    try {
      const bbox = `${BOX.minLon},${BOX.minLat},${BOX.maxLon},${BOX.maxLat}`;
      const csv = await fetchText(`${FIRMS_BASE}/${encodeURIComponent(FIRMS_KEY)}/VIIRS_SNPP_NRT/${bbox}/1`, {
        timeout: 25_000,
      });
      fireItems = parseFirmsCsv(csv);
      fires = {
        enabled: true,
        ok: true,
        fetched_at: new Date(now).toISOString(),
        error: null,
        items: fireItems,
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

  let air = snap.air;
  let lightning = snap.lightning;
  if (AIR_ENABLED) {
    try {
      const lats = AIR_HUBS.map((h) => h.lat).join(",");
      const lons = AIR_HUBS.map((h) => h.lon).join(",");
      const aqUrl = `${AIR_AQ_URL}?latitude=${lats}&longitude=${lons}&current=pm10,pm2_5,sulphur_dioxide,nitrogen_dioxide,european_aqi`;
      const wxUrl = `${AIR_WX_URL}?latitude=${lats}&longitude=${lons}&current=wind_speed_10m,wind_direction_10m,weather_code,cape`;
      const [aqTxt, wxTxt] = await Promise.all([
        fetchText(aqUrl, { timeout: 15_000 }),
        fetchText(wxUrl, { timeout: 15_000 }),
      ]);
      const evaluated = evaluateAirAndPlumes(AIR_HUBS, JSON.parse(aqTxt), JSON.parse(wxTxt), fireItems);
      air = {
        enabled: true,
        ok: true,
        fetched_at: new Date(now).toISOString(),
        error: null,
        ...evaluated.air,
      };
      let extraStrikes = [];
      if (LIGHTNING_URL) {
        try {
          const ltData = JSON.parse(await fetchText(LIGHTNING_URL, { timeout: 10_000 }));
          extraStrikes = (Array.isArray(ltData) ? ltData : ltData?.strikes || [])
            .filter((s) => Number.isFinite(Number(s?.lat)) && Number.isFinite(Number(s?.lon)))
            .slice(0, 60)
            .map((s, idx) => ({
              id: `lt-ext-${idx}`,
              name: String(s.name || "wyładowanie Blitzortung"),
              lat: Number(s.lat),
              lon: Number(s.lon),
              weather_code: 95,
              cape: null,
              thunderstorm: true,
            }));
        } catch {
          /* ignore external lightning error */
        }
      }
      const cells = [...evaluated.lightningCells, ...extraStrikes];
      lightning = {
        enabled: true,
        ok: true,
        fetched_at: new Date(now).toISOString(),
        active_cells: cells.length,
        cells,
      };
      if (fires.ok) {
        fires = { ...fires, items: evaluated.enrichedFires };
      }
    } catch (err) {
      air = {
        ...air,
        enabled: true,
        ok: false,
        error: String(err.message || err).slice(0, 120),
      };
    }
  }

  let seismic = snap.seismic;
  if (SEISMIC_ENABLED) {
    try {
      const seisTxt = await fetchText(SEISMIC_URL, { timeout: 15_000 });
      const parsed = parseSeismicGeoJson(seisTxt, now);
      seismic = {
        enabled: true,
        ok: true,
        fetched_at: new Date(now).toISOString(),
        error: null,
        ...parsed,
      };
    } catch (err) {
      seismic = {
        ...seismic,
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
    air,
    seismic,
    lightning,
  };
}

export function startEnvironment() {
  if (!ENV_ENABLED || timer) return;
  void pollEnvironment();
  timer = setInterval(() => void pollEnvironment(), EVERY_MS);
  timer.unref?.();
}

export function environmentSnapshot() {
  return snap;
}
