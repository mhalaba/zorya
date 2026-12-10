/**
 * Baltic Sea navigational warnings & closed maritime zones (Southern Baltic / Polish maritime areas):
 * - parses Polish & English coastal warnings from Urzędy Morskie (Gdynia RSS `umgdy.gov.pl/feed/`, Szczecin) and
 *   optional BHMW / WWNWS Baltic Sub-Area feeds (`ZORYA_BALTIC_URLS`);
 * - extracts nautical coordinates (`54°35.4'N 018°42.0'E`, `54-35.40N 018-42.00E`, `54°35'24"N 018°42'00"E`) and
 *   radii (`PROMIEŃ 3 NM`, `RADIUS 5 MILES`) into GeoJSON Polygons / Points;
 * - classifies gunnery/missile firings, naval/NATO exercises, closed LNG/Baltic Pipe zones and underwater hazards.
 * Informational layer exposed at `GET /api/baltic`: does not alter land voivodeship threat scores unless RCB fires.
 */

import WebSocket from "ws";
import { envFlag, fetchText, hash, parseFeed, stripHtml } from "./util.mjs";

export const BALTIC_ENABLED = envFlag("ZORYA_BALTIC_ENABLED");
const AIS_URL = String(process.env.ZORYA_AIS_URL || "").trim();
const AISSTREAM_KEY = String(process.env.AISSTREAM_API_KEY || "").trim();
const DEFAULT_FEEDS = [
  { id: "umgdy", name: "Urząd Morski w Gdyni", url: "https://www.umgdy.gov.pl/feed/", kind: "rss" },
];
const EXTRA_URLS = (() => {
  const raw = String(process.env.ZORYA_BALTIC_URLS || "").trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return raw
      .split(",")
      .map((u, i) => u.trim() && { id: `baltic-${i + 1}`, name: "Ostrzeżenia Bałtyk (BHMW)", url: u.trim(), kind: "auto" })
      .filter(Boolean);
  }
})();

const EVERY_MS = 30 * 60_000;
const MAX_AGE_MS = 14 * 86_400_000;
const BALTIC_BOX = { minLat: 53.3, maxLat: 56.6, minLon: 13.8, maxLon: 21.8 };

const MARITIME_RX =
  /ostrzeżeni\p{L}*\s+nawigacyjn|navigational\s+warning|navwarn|strzela\p{L}*\s+(?:artyleryjsk|rakietow|morsk)|gunnery|missile\s+firing|stref\p{L}*\s+zamknięt|closed\s+area|ćwiczeni\p{L}*\s+(?:morsk|marynarki|nato)|naval\s+exercise|niewybuch|unexploded|min\p{L}*\s+morsk|baltic\s+pipe|terminal\p{L}*\s+lng|akwen/iu;

export function classifyBaltic(text) {
  const s = String(text || "");
  if (/strzela|gunnery|missile|rakiet|artyleryj|torped/iu.test(s)) return { category: "firing", label_pl: "Strzelania morskie" };
  if (/zamknięt|prohibited|closed\s+area|zakaz\s+żeglugi|lng|baltic\s+pipe/iu.test(s)) return { category: "closure", label_pl: "Strefa zamknięta" };
  if (/ćwiczeni|manewr|exercise|marynarki|naval/iu.test(s)) return { category: "exercise", label_pl: "Ćwiczenia morskie" };
  if (/niewybuch|min\p{L}*|unexploded|wrak|wreck|kabel|cable|dryfuj/iu.test(s)) return { category: "hazard", label_pl: "Zagrożenie nawigacyjne" };
  return { category: "notice", label_pl: "Komunikat morski" };
}

/**
 * Parse nautical coordinate pairs inside Southern/Central Baltic bounds:
 * - `54°35.4'N 018°42.0'E` or `54°35,4'N 18°42,0'E`
 * - `54-35.4N 018-42.0E`
 * - `54°35'24"N 018°42'00"E`
 */
export function parseMaritimeCoords(text) {
  const s = String(text || "").replace(/,/g, ".");
  const out = [];
  const re =
    /(\d{2})\s*[°\-]\s*(\d{1,2}(?:\.\d+)?)\s*(?:['′](?:\s*(\d{1,2}(?:\.\d+)?)\s*["″]?)?)?\s*([NS])[\s,;:/\-]+0?(\d{2})\s*[°\-]\s*(\d{1,2}(?:\.\d+)?)\s*(?:['′](?:\s*(\d{1,2}(?:\.\d+)?)\s*["″]?)?)?\s*([EW])/gi;
  for (const m of s.matchAll(re)) {
    const lat = (+m[1] + +m[2] / 60 + (+(m[3] || 0)) / 3600) * (m[4].toUpperCase() === "S" ? -1 : 1);
    const lon = (+m[5] + +m[6] / 60 + (+(m[7] || 0)) / 3600) * (m[8].toUpperCase() === "W" ? -1 : 1);
    if (lat >= BALTIC_BOX.minLat && lat <= BALTIC_BOX.maxLat && lon >= BALTIC_BOX.minLon && lon <= BALTIC_BOX.maxLon) {
      out.push([Math.round(lon * 1e5) / 1e5, Math.round(lat * 1e5) / 1e5]);
    }
  }
  return out;
}

function circlePolygon([lon, lat], radiusNm, steps = 24) {
  const dLat = radiusNm / 60;
  const dLon = dLat / Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const ring = [];
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    ring.push([Math.round((lon + Math.cos(a) * dLon) * 1e5) / 1e5, Math.round((lat + Math.sin(a) * dLat) * 1e5) / 1e5]);
  }
  return { type: "Polygon", coordinates: [ring] };
}

export function geometryFromMaritimeText(text) {
  const pts = parseMaritimeCoords(text);
  if (!pts.length) return { geometry: null, center: null };
  const radMatch = String(text || "").replace(/,/g, ".").match(/(?:promie\p{L}*|radius)\s+(\d+(?:\.\d+)?)\s*(?:nm|mm|mil|miles|km)/iu);
  if (pts.length === 1) {
    if (radMatch) {
      const raw = Number(radMatch[1]);
      const nm = /km/i.test(radMatch[0]) ? raw / 1.852 : raw;
      return { geometry: circlePolygon(pts[0], Math.min(60, Math.max(0.5, nm))), center: pts[0] };
    }
    return { geometry: { type: "Point", coordinates: pts[0] }, center: pts[0] };
  }
  if (pts.length === 2) {
    const mid = [Math.round(((pts[0][0] + pts[1][0]) / 2) * 1e5) / 1e5, Math.round(((pts[0][1] + pts[1][1]) / 2) * 1e5) / 1e5];
    return { geometry: { type: "LineString", coordinates: pts }, center: mid };
  }
  const ring = [...pts];
  if (ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1]) ring.push(ring[0]);
  const cx = Math.round((pts.reduce((a, p) => a + p[0], 0) / pts.length) * 1e5) / 1e5;
  const cy = Math.round((pts.reduce((a, p) => a + p[1], 0) / pts.length) * 1e5) / 1e5;
  return { geometry: { type: "Polygon", coordinates: [ring] }, center: [cx, cy] };
}

function coastalVoivForLon(lon) {
  if (!Number.isFinite(lon)) return ["pomorskie"];
  if (lon < 16.85) return ["zachodniopomorskie"];
  if (lon > 19.25) return ["pomorskie", "warminsko-mazurskie"];
  return ["pomorskie"];
}

export function toBalticItem(raw, sourceName = "BHMW / Urząd Morski", now = Date.now()) {
  if (!raw) return null;
  const title = stripHtml(raw.title || "").slice(0, 180);
  const body = stripHtml(raw.desc || raw.summary || raw.text || "");
  const full = `${title} ${body}`.trim();
  if (!full) return null;
  const coords = geometryFromMaritimeText(full);
  // Filter general port office HR/tender posts from RSS feeds unless they carry maritime warning keywords or coordinates.
  if (!coords.center && !MARITIME_RX.test(full)) return null;
  const ts = Number(raw.ts) || Date.parse(raw.published_at || raw.date || "") || now;
  if (now - ts > MAX_AGE_MS) return null;
  const cls = classifyBaltic(full);
  const voiv = coastalVoivForLon(coords.center?.[0]);

  return {
    id: String(raw.id || `baltic-${hash(`${title}:${ts}`)}`).slice(0, 100),
    source: sourceName,
    category: cls.category,
    label_pl: cls.label_pl,
    title: title || cls.label_pl,
    summary: body.slice(0, 500),
    url: raw.url || "https://www.bhmw.gov.pl/",
    published_at: new Date(ts).toISOString(),
    center: coords.center,
    geometry: coords.geometry,
    voivodeships: voiv,
  };
}

export function parseBalticPayload(bodyText, feed = { id: "baltic", name: "BHMW", kind: "auto" }, now = Date.now()) {
  const trimmed = String(bodyText || "").trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    const json = JSON.parse(trimmed);
    const list = Array.isArray(json) ? json : json?.items || json?.warnings || [];
    return list.map((r) => toBalticItem(r, feed.name, now)).filter(Boolean);
  }
  if (/<(?:rss|feed|rdf:RDF)[\s>]/i.test(trimmed)) {
    return parseFeed(trimmed, feed.id, 60)
      .map((e) => toBalticItem(e, feed.name, now))
      .filter(Boolean);
  }
  // Plain text / HTML table of BHMW warnings split by warning numbers ("OSTRZEŻENIE NR 124/26" / "BALTIC SEA NAV WARN 045/26")
  const blocks = trimmed.split(/(?=(?:OSTRZEŻENIE|BALTIC\s+SEA\s+NAV\s+WARN|COASTAL\s+WARNING)\s+(?:NR\s*)?\d+\/\d{2,4})/iu);
  return blocks
    .map((b) => {
      const clean = stripHtml(b);
      const head = clean.slice(0, 100);
      return toBalticItem({ title: head, text: clean, ts: now }, feed.name, now);
    })
    .filter(Boolean);
}

export const SUBSEA_CORRIDORS = [
  { id: "lng-swinoujscie", name: "Terminal LNG Świnoujście", lat: 53.922, lon: 14.283, radius_km: 6 },
  { id: "baltic-pipe", name: "Baltic Pipe (Niechorze/Pogorzelica)", lat: 54.115, lon: 15.085, radius_km: 6 },
  { id: "swepol-ustka", name: "Kabel podmorski SwePol (Ustka)", lat: 54.595, lon: 16.825, radius_km: 6 },
  { id: "naftoport-gdansk", name: "Naftoport / Port Północny Gdańsk", lat: 54.405, lon: 18.715, radius_km: 5 },
];

function kmBetween(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r;
  const dLon = (lon2 - lon1) * r * Math.cos(((lat1 + lat2) / 2) * r);
  return 6371 * Math.hypot(dLat, dLon);
}

function pointInRing(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const hit = yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi || 1e-12) + xi;
    if (hit) inside = !inside;
  }
  return inside;
}

function inGeometryPolygon(lon, lat, geom) {
  if (!geom || geom.type !== "Polygon" || !Array.isArray(geom.coordinates?.[0])) return false;
  return pointInRing(lon, lat, geom.coordinates[0]);
}

/**
 * Evaluates Southern Baltic AIS vessel tracks against:
 * 1. BHMW / Maritime Office closed / firing zones (`balticItems`)
 * 2. Slow loitering (< 1.5 kn) near subsea cables, LNG terminal or Baltic Pipe (`SUBSEA_CORRIDORS`)
 * 3. Active GNSS jamming / spoofing cells (`gnssCells`)
 */
export function evaluateBalticAis(
  rawVessels,
  balticItems = [],
  gnssCells = [],
  now = Date.now(),
  { configured = !!(AIS_URL || AISSTREAM_KEY) } = {}
) {
  const arr = Array.isArray(rawVessels) ? rawVessels : rawVessels instanceof Map ? [...rawVessels.values()] : [];
  const restrictedItems = (Array.isArray(balticItems) ? balticItems : []).filter(
    (it) => (it.category === "closure" || it.category === "firing") && it.geometry?.type === "Polygon"
  );
  const badGnss = (Array.isArray(gnssCells) ? gnssCells : []).filter((c) => Number.isFinite(c?.lat) && Number.isFinite(c?.lon));

  const vessels = [];
  for (const v of arr) {
    if (!v) continue;
    const lat = Number(v.lat ?? v.latitude ?? v.geometry?.coordinates?.[1]);
    const lon = Number(v.lon ?? v.lng ?? v.longitude ?? v.geometry?.coordinates?.[0]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (lat < BALTIC_BOX.minLat || lat > BALTIC_BOX.maxLat || lon < BALTIC_BOX.minLon || lon > BALTIC_BOX.maxLon) continue;
    const ts = Number(v.ts) || Date.parse(v.updated_at || "") || now;
    if (now - ts > 45 * 60_000) continue;

    const mmsi = String(v.mmsi || v.id || `${lat.toFixed(3)},${lon.toFixed(3)}`).slice(0, 32);
    const sog = Number.isFinite(Number(v.sog_kn ?? v.sog)) ? Math.round(Number(v.sog_kn ?? v.sog) * 10) / 10 : null;
    const cog = Number.isFinite(Number(v.cog_deg ?? v.cog)) ? Math.round(Number(v.cog_deg ?? v.cog)) : null;

    const reasons = [];
    for (const it of restrictedItems) {
      if (inGeometryPolygon(lon, lat, it.geometry)) {
        reasons.push(`Statek w strefie zamkniętej/strzelań BHMW (${it.title.slice(0, 48)})`);
        break;
      }
    }
    if (sog != null && sog < 1.5) {
      for (const cor of SUBSEA_CORRIDORS) {
        if (kmBetween(lat, lon, cor.lat, cor.lon) <= cor.radius_km) {
          reasons.push(`Dryfowanie/postój (<1,5 w.) w pobliżu: ${cor.name}`);
          break;
        }
      }
    }
    const nearGnss = badGnss.find((c) => kmBetween(lat, lon, c.lat, c.lon) <= 25);
    if (nearGnss) {
      reasons.push(nearGnss.spoof ? "W rejonie podejrzenia spoofingu GPS" : "W rejonie zakłóceń GPS");
    }

    vessels.push({
      mmsi,
      name: String(v.name || `MMSI ${mmsi}`).slice(0, 64),
      ship_type: String(v.ship_type || "statek").slice(0, 32),
      lat: Math.round(lat * 1e4) / 1e4,
      lon: Math.round(lon * 1e4) / 1e4,
      sog_kn: sog,
      cog_deg: cog,
      updated_at: new Date(ts).toISOString(),
      anomaly: reasons.length > 0,
      anomaly_note_pl: reasons.length ? reasons.join(" · ") : null,
    });
  }

  vessels.sort((a, b) => Number(b.anomaly) - Number(a.anomaly) || Date.parse(b.updated_at) - Date.parse(a.updated_at));
  const anomalies = vessels.filter((v) => v.anomaly);

  return {
    configured,
    ok: vessels.length > 0,
    vessel_count: vessels.length,
    anomaly_count: anomalies.length,
    vessels: vessels.slice(0, 300),
    anomalies: anomalies.slice(0, 50),
  };
}

let snap = {
  enabled: BALTIC_ENABLED,
  ok: false,
  fetched_at: null,
  error: BALTIC_ENABLED ? "jeszcze nie pobrano" : "wyłączone (ZORYA_BALTIC_ENABLED=0)",
  items: [],
};
let timer = null;
const aisVessels = new Map();
let aisWs = null;
let aisReconnectTimer = null;
let aisBackoffMs = 5_000;

function connectAisStream() {
  if (!BALTIC_ENABLED || !AISSTREAM_KEY || aisWs) return;
  try {
    const ws = new WebSocket("wss://stream.aisstream.io/v0/stream");
    aisWs = ws;
    ws.on("open", () => {
      aisBackoffMs = 5_000;
      ws.send(
        JSON.stringify({
          APIKey: AISSTREAM_KEY,
          BoundingBoxes: [[[53.3, 13.8], [56.2, 21.8]]],
          FilterMessageTypes: ["PositionReport"],
        })
      );
    });
    ws.on("message", (buf) => {
      try {
        const msg = JSON.parse(String(buf));
        const rep = msg?.Message?.PositionReport;
        const meta = msg?.MetaData;
        const lat = Number(rep?.Latitude ?? meta?.latitude);
        const lon = Number(rep?.Longitude ?? meta?.longitude);
        const mmsi = String(meta?.MMSI ?? rep?.UserID ?? "");
        if (!mmsi || !Number.isFinite(lat) || !Number.isFinite(lon)) return;
        aisVessels.set(mmsi, {
          mmsi,
          name: String(meta?.ShipName || `MMSI ${mmsi}`).trim(),
          ship_type: "AIS",
          lat,
          lon,
          sog_kn: Number(rep?.Sog),
          cog_deg: Number(rep?.Cog),
          ts: Date.now(),
        });
        if (aisVessels.size > 600) {
          const oldestKey = aisVessels.keys().next().value;
          if (oldestKey) aisVessels.delete(oldestKey);
        }
      } catch {
        /* ignore malformed AIS frame */
      }
    });
    const scheduleReconnect = () => {
      aisWs = null;
      if (aisReconnectTimer || !BALTIC_ENABLED || !AISSTREAM_KEY) return;
      aisReconnectTimer = setTimeout(() => {
        aisReconnectTimer = null;
        connectAisStream();
      }, aisBackoffMs);
      aisReconnectTimer.unref?.();
      aisBackoffMs = Math.min(120_000, aisBackoffMs * 2);
    };
    ws.on("close", scheduleReconnect);
    ws.on("error", () => {
      try {
        ws.close();
      } catch {
        scheduleReconnect();
      }
    });
  } catch {
    aisWs = null;
  }
}

async function pollBaltic() {
  const now = Date.now();
  const feeds = [...DEFAULT_FEEDS, ...EXTRA_URLS];
  const byId = new Map();
  let okCount = 0;
  let lastErr = null;
  for (const f of feeds) {
    try {
      const text = await fetchText(f.url, { timeout: 20_000 });
      for (const it of parseBalticPayload(text, f, now)) byId.set(it.id, it);
      okCount++;
    } catch (err) {
      lastErr = err;
    }
  }
  if (AIS_URL) {
    try {
      const raw = JSON.parse(await fetchText(AIS_URL, { timeout: 15_000 }));
      const list = Array.isArray(raw) ? raw : raw?.features || raw?.vessels || [];
      for (const row of list.slice(0, 500)) {
        const mmsi = String(row?.mmsi || row?.id || row?.properties?.mmsi || "");
        if (!mmsi) continue;
        aisVessels.set(mmsi, {
          mmsi,
          name: row?.name || row?.properties?.name || `MMSI ${mmsi}`,
          ship_type: row?.ship_type || row?.properties?.ship_type || "AIS",
          lat: row?.lat ?? row?.geometry?.coordinates?.[1],
          lon: row?.lon ?? row?.geometry?.coordinates?.[0],
          sog_kn: row?.sog_kn ?? row?.sog ?? row?.properties?.sog,
          cog_deg: row?.cog_deg ?? row?.cog ?? row?.properties?.cog,
          ts: now,
        });
      }
    } catch {
      /* keep cached vessels */
    }
  }
  for (const [k, v] of aisVessels) {
    if (now - v.ts > 45 * 60_000) aisVessels.delete(k);
  }
  snap = {
    enabled: BALTIC_ENABLED,
    ok: okCount > 0,
    fetched_at: new Date(now).toISOString(),
    error: okCount > 0 ? null : String(lastErr?.message || "brak odpowiedzi źródeł morskich").slice(0, 120),
    items: [...byId.values()],
  };
}

export function startBaltic() {
  if (!BALTIC_ENABLED || timer) return;
  void pollBaltic();
  if (AISSTREAM_KEY) connectAisStream();
  timer = setInterval(() => void pollBaltic(), EVERY_MS);
  timer.unref?.();
}

export function balticSnapshot(gnssSnap = null) {
  const ais = evaluateBalticAis(aisVessels, snap.items, gnssSnap?.live?.cells || [], Date.now());
  return { ...snap, ais };
}
