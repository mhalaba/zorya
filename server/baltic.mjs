/**
 * Baltic Sea navigational warnings & closed maritime zones (Southern Baltic / Polish maritime areas):
 * - parses Polish & English coastal warnings from Urzędy Morskie (Gdynia RSS `umgdy.gov.pl/feed/`, Szczecin) and
 *   optional BHMW / WWNWS Baltic Sub-Area feeds (`ZORYA_BALTIC_URLS`);
 * - extracts nautical coordinates (`54°35.4'N 018°42.0'E`, `54-35.40N 018-42.00E`, `54°35'24"N 018°42'00"E`) and
 *   radii (`PROMIEŃ 3 NM`, `RADIUS 5 MILES`) into GeoJSON Polygons / Points;
 * - classifies gunnery/missile firings, naval/NATO exercises, closed LNG/Baltic Pipe zones and underwater hazards.
 * Informational layer exposed at `GET /api/baltic`: does not alter land voivodeship threat scores unless RCB fires.
 */

import { envFlag, fetchText, hash, parseFeed, stripHtml } from "./util.mjs";

export const BALTIC_ENABLED = envFlag("ZORYA_BALTIC_ENABLED");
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

let snap = {
  enabled: BALTIC_ENABLED,
  ok: false,
  fetched_at: null,
  error: BALTIC_ENABLED ? "jeszcze nie pobrano" : "wyłączone (ZORYA_BALTIC_ENABLED=0)",
  items: [],
};
let timer = null;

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
  timer = setInterval(() => void pollBaltic(), EVERY_MS);
  timer.unref?.();
}

export function balticSnapshot() {
  return snap;
}
