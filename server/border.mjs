/**
 * Border-belt situational awareness (`GET /api/border`, `GET /api/shelters`):
 * 1. Public civilian webcams across Poland (frontier belt + deep Śląsk & Małopolska coverage via `cameras-catalog.json`), with an automatic
 *    **OPSEC blackout kill-switch**: whenever a camera's powiat OR voivodeship reaches `priority` (alarm),
 *    or `ZORYA_CAMERAS_BLACKOUT=1`, its external URL and snapshot URL are redacted server-side.
 * 2. Eastern border crossings (UA / BY / RU) with road numbers and optional wait-time feed (`ZORYA_BORDER_WAIT_URL`).
 * 3. MSWiA / Border Guard buffer zone polygon near the Belarus frontier (informational layer).
 * 4. Aviation weather METAR for border-belt airfields (EPRZ Rzeszów, EPLB Lublin, EPSY Olsztyn-Mazury, EPGD Gdańsk)
 *    with acoustic/visibility context notes (`aviationweather.gov/api/data/metar`).
 * 5. Border-corridor road disruptions extracted from local/RSO feeds (or `ZORYA_ROADS_URL`).
 * 6. Public PSP shelters / MDS lookup (`$ZORYA_DATA_DIR/shelters.json`) + ADS-B flight correlation (`correlateAdsbAt`).
 */

import fs from "node:fs";
import path from "node:path";
import { gminaAt } from "./admin.mjs";
import { assertSafeUpstreamUrl, safeHttpUrl } from "./security.mjs";
import { STATE_DATA_DIR } from "./state-db.mjs";
import { envFlag, fetchText, stripHtml } from "./util.mjs";

export const BORDER_ENABLED = envFlag("ZORYA_BORDER_ENABLED");
const METAR_ENABLED = envFlag("ZORYA_METAR_ENABLED");
const METAR_URL =
  process.env.ZORYA_METAR_URL || "https://aviationweather.gov/api/data/metar?ids=EPRZ,EPLB,EPSY,EPGD&format=json";
const WAIT_URL = String(process.env.ZORYA_BORDER_WAIT_URL || "").trim();
const ROADS_URL = String(process.env.ZORYA_ROADS_URL || "").trim();
const KPD_DATEX_URL = String(process.env.ZORYA_KPD_DATEX_URL || "").trim();
const CAM_HEALTHCHECK = process.env.ZORYA_CAMERAS_HEALTHCHECK === "1";
const EVERY_MS = 15 * 60_000;
const HEALTHCHECK_EVERY_MS = 24 * 3_600_000;

function haversineKm(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const a =
    Math.sin(((lat2 - lat1) * r) / 2) ** 2 +
    Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(a)));
}

// ---- 1. Public civilian webcams + OPSEC blackout kill-switch -----------------------------------------

const CATALOG_PATH = new URL("./cameras-catalog.json", import.meta.url);
export const CAMERAS_CATALOG = JSON.parse(fs.readFileSync(CATALOG_PATH, "utf8"));
const SHELTERS_SEED_PATH = new URL("./shelters-seed.json", import.meta.url);
const SEED_SHELTERS = JSON.parse(fs.readFileSync(SHELTERS_SEED_PATH, "utf8"));
let unreachableCams = new Set();

/**
 * Checks non-blacked-out camera links (SSRF-safe) in batches of 6 with 5s timeout,
 * returning IDs whose URL fails with HTTP >= 404 or network error.
 */
export async function probeCameraBatch(cameras, fetchFn = fetch, { lookup } = {}) {
  const dead = new Set();
  const list = (Array.isArray(cameras) ? cameras : []).filter((c) => !c.blackout && c.url);
  for (let i = 0; i < list.length; i += 6) {
    const chunk = list.slice(i, i + 6);
    await Promise.all(
      chunk.map(async (c) => {
        try {
          await assertSafeUpstreamUrl(c.url, lookup ? { lookup } : {});
          let res = await fetchFn(c.url, { method: "HEAD", redirect: "follow", signal: AbortSignal.timeout(5000) });
          if (res.status === 405 || res.status === 403) {
            res = await fetchFn(c.url, { method: "GET", redirect: "follow", signal: AbortSignal.timeout(5000) });
          }
          if (res.status >= 404) dead.add(c.id);
        } catch {
          dead.add(c.id);
        }
      })
    );
  }
  return dead;
}

function extraCamerasFromEnv() {
  const raw = String(process.env.ZORYA_CAMERAS_JSON || "").trim();
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr
      .map((c) => {
        if (!c || !c.id || !Number.isFinite(Number(c.lat)) || !Number.isFinite(Number(c.lon))) return null;
        const lat = Number(c.lat);
        const lon = Number(c.lon);
        const g = gminaAt(lat, lon);
        return {
          id: String(c.id).slice(0, 64),
          name: String(c.name || c.id).slice(0, 100),
          lat,
          lon,
          voivodeship: String(c.voivodeship || g?.woj || ""),
          powiat: String(c.powiat || g?.pow || ""),
          azimuth_deg: Number.isFinite(Number(c.azimuth_deg)) ? Number(c.azimuth_deg) : 90,
          view_label: String(c.view_label || "kamera publiczna").slice(0, 120),
          operator: String(c.operator || "operator publiczny").slice(0, 80),
          url: safeHttpUrl(c.url),
          snapshot_url: safeHttpUrl(c.snapshot_url),
          kind: ["road", "weather", "city"].includes(c.kind) ? c.kind : "city",
        };
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Evaluates civilian cameras against current threat state.
 * OPSEC kill-switch: if the camera's powiat OR voivodeship is at `priority` (alarm),
 * or `forceBlackout` / `ZORYA_CAMERAS_BLACKOUT=1` is active, URLs are stripped server-side.
 */
export function evaluateCameras(
  fusionState,
  extraCams = extraCamerasFromEnv(),
  { forceBlackout = process.env.ZORYA_CAMERAS_BLACKOUT === "1" } = {}
) {
  const alarmVoivs = new Set(
    (fusionState?.voivodeships || []).filter((v) => v.level === "priority").map((v) => v.id)
  );
  const alarmPowiats = new Set(
    (fusionState?.powiaty?.list || []).filter((row) => row[1] === "p").map((row) => String(row[0]))
  );

  const byId = new Map();
  for (const c of [...CAMERAS_CATALOG, ...(extraCams || [])]) byId.set(c.id, c);

  return [...byId.values()].map((c) => {
    const blackout =
      !!forceBlackout || alarmVoivs.has(c.voivodeship) || (c.powiat ? alarmPowiats.has(c.powiat) : false);
    const safeUrl = blackout ? null : safeHttpUrl(c.url);
    const safeSnap = blackout ? null : safeHttpUrl(c.snapshot_url);
    return {
      id: c.id,
      name: c.name,
      lat: c.lat,
      lon: c.lon,
      voivodeship: c.voivodeship,
      powiat: c.powiat,
      azimuth_deg: c.azimuth_deg,
      view_label: c.view_label,
      operator: c.operator,
      kind: c.kind,
      blackout,
      unreachable: !blackout && unreachableCams.has(c.id),
      status: blackout ? "blackout" : safeSnap ? "snapshot" : "link",
      url: safeUrl,
      snapshot_url: safeSnap,
      note: blackout
        ? "Podgląd wstrzymany na czas alarmu w powiecie/województwie (ochrona OPSEC)"
        : "Publiczna kamera cywilna — otwiera się u zewnętrznego operatora",
    };
  });
}

// ---- 2. Eastern border crossings ---------------------------------------------------------------------

export const BORDER_CROSSINGS = [
  { id: "dorohusk", name: "Dorohusk – Jagodzin", neighbor: "UA", voivodeship: "lubelskie", road: "DK12", lat: 51.168, lon: 23.816, status: "open" },
  { id: "hrebenne", name: "Hrebenne – Rawa Ruska", neighbor: "UA", voivodeship: "lubelskie", road: "DK17", lat: 50.281, lon: 23.597, status: "open" },
  { id: "zosim", name: "Zosin – Uściług", neighbor: "UA", voivodeship: "lubelskie", road: "DK74", lat: 50.858, lon: 24.115, status: "open" },
  { id: "dolhobyczow", name: "Dołhobyczów – Uhrynów", neighbor: "UA", voivodeship: "lubelskie", road: "DW844", lat: 50.587, lon: 24.061, status: "open" },
  { id: "korczowa", name: "Korczowa – Krakowiec", neighbor: "UA", voivodeship: "podkarpackie", road: "A4 / DK94", lat: 49.956, lon: 23.111, status: "open" },
  { id: "medyka", name: "Medyka – Szeginie", neighbor: "UA", voivodeship: "podkarpackie", road: "DK28", lat: 49.803, lon: 22.948, status: "open" },
  { id: "budomierz", name: "Budomierz – Hruszów", neighbor: "UA", voivodeship: "podkarpackie", road: "DW866", lat: 50.118, lon: 23.275, status: "open" },
  { id: "kroscienko", name: "Krościenko – Smolnica", neighbor: "UA", voivodeship: "podkarpackie", road: "DK84", lat: 49.476, lon: 22.681, status: "open" },
  { id: "terespol", name: "Terespol – Brześć", neighbor: "BY", voivodeship: "lubelskie", road: "DK2", lat: 52.073, lon: 23.628, status: "open" },
  { id: "kukuryki", name: "Kukuryki – Kozłowicze (towarowe)", neighbor: "BY", voivodeship: "lubelskie", road: "DK68", lat: 52.123, lon: 23.609, status: "open" },
  { id: "slawatycze", name: "Sławatycze – Domaczewo", neighbor: "BY", voivodeship: "lubelskie", road: "DK63", lat: 51.758, lon: 23.568, status: "closed" },
  { id: "bobrowniki", name: "Bobrowniki – Bierestowica", neighbor: "BY", voivodeship: "podlaskie", road: "DK65", lat: 53.124, lon: 23.903, status: "closed" },
  { id: "kuznica", name: "Kuźnica – Bruzgi", neighbor: "BY", voivodeship: "podlaskie", road: "S19 / DK19", lat: 53.524, lon: 23.671, status: "closed" },
  { id: "polowce", name: "Połowce – Pieszczatka", neighbor: "BY", voivodeship: "podlaskie", road: "DK66", lat: 52.473, lon: 23.384, status: "closed" },
  { id: "bezledy", name: "Bezledy – Bagrationowsk", neighbor: "RU", voivodeship: "warminsko-mazurskie", road: "DK51", lat: 54.377, lon: 20.669, status: "open" },
  { id: "grzechotki", name: "Grzechotki – Mamonowo II", neighbor: "RU", voivodeship: "warminsko-mazurskie", road: "S22", lat: 54.414, lon: 19.947, status: "open" },
];

// ---- 3. MSWiA Belarus-border buffer zone (informational polygon) -------------------------------------

export const BUFFER_ZONES = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      id: "mswia-strefa-buforowa-by",
      properties: {
        id: "mswia-strefa-buforowa-by",
        name: "Strefa buforowa przy granicy z Białorusią (MSWiA)",
        summary: "Strefa czasowego zakazu przebywania w pasie przygranicznym (pow. hajnowski i białostocki, woj. podlaskie).",
        url: "https://www.strazgraniczna.pl/",
      },
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [23.35, 52.45],
            [23.88, 52.63],
            [23.95, 52.85],
            [23.94, 53.14],
            [23.79, 53.14],
            [23.76, 52.87],
            [23.66, 52.66],
            [23.25, 52.52],
            [23.35, 52.45],
          ],
        ],
      },
    },
  ],
};

// ---- 4. Aviation METAR (border-belt airfields) -------------------------------------------------------

export function parseMetar(rows, now = Date.now()) {
  const list = Array.isArray(rows) ? rows : [];
  return list
    .filter((r) => r && r.icaoId)
    .map((r) => {
      const clouds = Array.isArray(r.clouds) ? r.clouds : [];
      const ceilings = clouds
        .filter((c) => ["BKN", "OVC", "VV"].includes(String(c?.cover || "").toUpperCase()) && Number.isFinite(Number(c?.base)))
        .map((c) => Number(c.base));
      const ceilingFt = ceilings.length ? Math.min(...ceilings) : null;
      const rawVis = r.visib;
      let visibKm = null;
      if (typeof rawVis === "number" && Number.isFinite(rawVis)) {
        visibKm = Math.round(rawVis * 1.60934 * 10) / 10;
      } else if (typeof rawVis === "string") {
        const cleaned = rawVis.replace("+", "");
        const num = Number(cleaned);
        if (Number.isFinite(num)) visibKm = Math.round(num * 1.60934 * 10) / 10;
      }
      const lowVisibility = (ceilingFt != null && ceilingFt <= 1500) || (visibKm != null && visibKm <= 5);
      return {
        icao: String(r.icaoId).toUpperCase(),
        name: String(r.name || r.icaoId).replace(/,\s*PL$/i, ""),
        lat: Number.isFinite(Number(r.lat)) ? Number(r.lat) : null,
        lon: Number.isFinite(Number(r.lon)) ? Number(r.lon) : null,
        temp_c: Number.isFinite(Number(r.temp)) ? Number(r.temp) : null,
        wind_dir: Number.isFinite(Number(r.wdir)) ? Number(r.wdir) : null,
        wind_kt: Number.isFinite(Number(r.wspd)) ? Number(r.wspd) : null,
        visib_km: visibKm,
        ceiling_ft: ceilingFt,
        flt_cat: String(r.fltCat || "").toUpperCase() || null,
        raw: String(r.rawOb || "").slice(0, 160),
        acoustic_note_pl: lowVisibility
          ? "Niska podstawa chmur lub ograniczona widzialność — przeloty statków powietrznych mogą być słyszalne bez możliwości obserwacji wzrokowej."
          : null,
        observed_at: r.reportTime || (Number.isFinite(Number(r.obsTime)) ? new Date(Number(r.obsTime) * 1000).toISOString() : new Date(now).toISOString()),
      };
    });
}

// ---- 5. Transport disruptions: GDDKiA KPD DATEX II XML + national roads & PKP PLK rail --------------

const ROAD_CORRIDOR_RX = /\b(?:A[12468]|S\d{1,2}|DK\d{1,2})\b/u;
const ROAD_BORDER_RX =
  /\b(?:przejści\p{L}*\s+graniczn|dorohusk|hrebenne|korczowa|medyka|terespol|kukuryki|zosin|bezledy)\b/iu;
const DISRUPTION_RX = /zablokowan|zamknięt|wypadek|utrudnieni|objazd|kolizj|karambol|przejści\p{L}*\s+graniczn/iu;
const RAIL_CORRIDOR_RX =
  /\b(?:pkp|kolej\p{L}*|pociąg\p{L}*|pociag\p{L}*|torowisk\p{L}*|trakcj\p{L}*|szlak\p{L}*\s+kolej|intercity|polregio)\b/iu;
const RAIL_DISRUPTION_RX =
  /wstrzyman|zablokowan|awari|utrudnieni|opóźnieni|opoznieni|ewakuacj|wykolejeni|zerwan/iu;

/** Parse GDDKiA KPD DATEX II v2/v3 `<situationRecord>` XML blocks into BorderRoadAlert items. */
export function parseDatex2Xml(xmlText, now = Date.now()) {
  const xml = String(xmlText || "");
  if (!xml.includes("situationRecord")) return [];
  const records = xml.match(/<situationRecord\b[\s\S]*?<\/situationRecord>/gi) || [];
  const items = [];
  for (const rec of records.slice(0, 60)) {
    const idMatch = rec.match(/\bid="([^"]+)"/i);
    const latMatch = rec.match(/<latitude>([0-9.-]+)<\/latitude>/i);
    const lonMatch = rec.match(/<longitude>([0-9.-]+)<\/longitude>/i);
    const startMatch = rec.match(/<(?:overallStartTime|validityStartTime)>([^<]+)<\//i);
    const endMatch = rec.match(/<overallEndTime>([^<]+)<\//i);
    const roadMatch = rec.match(/<roadNumber>([^<]+)<\/roadNumber>/i) || rec.match(/\b(A[12468]|S\d{1,2}|DK\d{1,2})\b/);
    const commentMatches = [...rec.matchAll(/<value[^>]*>([^<]+)<\/value>/gi)].map((m) => stripHtml(m[1]).trim()).filter(Boolean);

    const lat = Number(latMatch?.[1]);
    const lon = Number(lonMatch?.[1]);
    const g = Number.isFinite(lat) && Number.isFinite(lon) ? gminaAt(lat, lon) : null;
    const road = roadMatch?.[1]?.trim() || "Droga krajowa";
    const place = g ? `${g.name} (${g.woj})` : "";
    const comment = commentMatches.find((c) => c.length > 6) || "Utrudnienia w ruchu drogowym";
    const startTs = startMatch?.[1] ? Date.parse(startMatch[1]) : now;
    const endTs = endMatch?.[1] ? Date.parse(endMatch[1]) : now + 6 * 3_600_000;
    if (Number.isFinite(endTs) && endTs < now) continue;

    items.push({
      id: `kpd-${String(idMatch?.[1] || `${road}-${lat}-${lon}`).slice(0, 64)}`,
      title: `${road}${place ? ` · ${place}` : ""} — KPD GDDKiA`,
      summary: comment.slice(0, 260),
      starts_at: Number.isFinite(startTs) ? new Date(startTs).toISOString() : new Date(now).toISOString(),
      ends_at: Number.isFinite(endTs) ? new Date(endTs).toISOString() : new Date(now + 6 * 3_600_000).toISOString(),
      url: "https://kpd.gddkia.gov.pl/",
      voivodeships: g ? [g.woj] : [],
    });
  }
  return items;
}

/** Extract both national road (A/S/DK + border) and PKP rail corridor disruptions from RSO/local feeds. */
export function extractTransportAlerts(localSnapshot) {
  const roads = [];
  const rail = [];
  for (const it of localSnapshot?.items || []) {
    if (!it || it.state === "ended") continue;
    const text = `${it.title || ""} ${it.summary || ""}`;
    const mapped = {
      id: it.id,
      title: it.title,
      summary: it.summary,
      starts_at: it.starts_at,
      ends_at: it.ends_at,
      url: it.url,
      voivodeships: it.voivodeships,
    };
    if (RAIL_CORRIDOR_RX.test(text) && RAIL_DISRUPTION_RX.test(text) && rail.length < 20) {
      rail.push(mapped);
    }
    const isRoad = (ROAD_CORRIDOR_RX.test(text) && DISRUPTION_RX.test(text)) || ROAD_BORDER_RX.test(text);
    if (isRoad && roads.length < 20) {
      roads.push(mapped);
    }
  }
  return { roads, rail };
}

export function extractBorderRoads(localSnapshot) {
  return extractTransportAlerts(localSnapshot).roads;
}

// ---- 6. Public shelters / SOR / MDS lookup (seed + $ZORYA_DATA_DIR/shelters.json) --------------------

let cachedShelters = null;
function loadSheltersFromDisk() {
  if (cachedShelters) return cachedShelters;
  const byId = new Map();
  const file = path.join(STATE_DATA_DIR, "shelters.json");
  if (fs.existsSync(file)) {
    try {
      const data = JSON.parse(fs.readFileSync(file, "utf8"));
      const rows = Array.isArray(data) ? data : data?.items || [];
      for (const r of rows) {
        if (!r || !Number.isFinite(Number(r.lat)) || !Number.isFinite(Number(r.lon))) continue;
        const id = String(r.id || `${r.lat},${r.lon}`);
        byId.set(id, r);
      }
    } catch {
      /* ignore corrupt custom shelters */
    }
  }
  for (const s of SEED_SHELTERS) {
    if (!byId.has(s.id)) byId.set(s.id, s);
  }
  cachedShelters = [...byId.values()];
  return cachedShelters;
}

export function queryShelters(lat, lon, radiusKm = 20, list = loadSheltersFromDisk()) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return { ready: list.length > 0, total_loaded: list.length, items: [], official_url: "https://schrony.straz.gov.pl/" };
  }
  const rad = Math.min(60, Math.max(0.5, Number(radiusKm) || 20));
  const hits = list
    .map((s) => ({
      id: String(s.id || `${s.lat},${s.lon}`),
      name: String(s.name || s.kind || "Miejsce schronienia"),
      kind: String(s.kind || "MDS"),
      address: String(s.address || ""),
      capacity: Number.isFinite(Number(s.capacity)) ? Number(s.capacity) : null,
      lat: Number(s.lat),
      lon: Number(s.lon),
      dist_km: Math.round(haversineKm(lat, lon, Number(s.lat), Number(s.lon)) * 100) / 100,
    }))
    .filter((s) => s.dist_km <= rad)
    .sort((a, b) => a.dist_km - b.dist_km)
    .slice(0, 20);
  return {
    ready: list.length > 0,
    total_loaded: list.length,
    items: hits,
    official_url: "https://schrony.straz.gov.pl/",
  };
}

// ---- 7. ADS-B flight correlation for civic sightings -------------------------------------------------

/**
 * Checks whether active ADS-B traffic is flying within 40 km of a civic report (`huk` / `dron_samolot`).
 * Helps distinguish routine patrol/training/commercial aircraft from unconfirmed aerial threats.
 */
export function correlateAdsbAt(lat, lon, fusionState) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Array.isArray(fusionState?.adsb)) return null;
  const near = fusionState.adsb
    .map((a) => ({
      callsign: a.callsign || a.id,
      type: a.type || "",
      mil: !!a.mil,
      alt_ft: a.alt_ft,
      km: Math.round(haversineKm(lat, lon, a.lat, a.lon)),
    }))
    .filter((x) => x.km <= 40)
    .sort((a, b) => a.km - b.km);
  if (!near.length) return null;
  const milCount = near.filter((x) => x.mil).length;
  const top = near[0];
  const label = `${top.callsign}${top.type ? ` (${top.type})` : ""}`;
  return {
    active: true,
    count: near.length,
    military: milCount,
    closest_km: top.km,
    callsigns: near.slice(0, 3).map((x) => x.callsign),
    note_pl:
      milCount > 0
        ? `W promieniu ${top.km} km od tego miejsca leci statek powietrzny widoczny w ADS-B (${label}, lot wojskowy/państwowy; łącznie ${near.length} w promieniu 40 km).`
        : `W promieniu ${top.km} km od tego miejsca leci cywilny statek powietrzny widoczny w ADS-B (${label}; łącznie ${near.length} w promieniu 40 km).`,
  };
}

// ---- Polling state & snapshot ------------------------------------------------------------------------

let metarState = { ok: false, fetched_at: null, error: METAR_ENABLED ? "jeszcze nie pobrano" : "wyłączone", stations: [] };
let waitOverrides = new Map();
let extraRoads = [];
let kpdRoads = [];
let timer = null;
let healthTimer = null;

async function pollBorder() {
  const now = Date.now();
  if (METAR_ENABLED) {
    try {
      const txt = await fetchText(METAR_URL, { timeout: 15_000, headers: { Accept: "application/json" } });
      const stations = parseMetar(JSON.parse(txt), now);
      metarState = { ok: true, fetched_at: new Date(now).toISOString(), error: null, stations };
    } catch (err) {
      metarState = {
        ...metarState,
        ok: false,
        fetched_at: new Date(now).toISOString(),
        error: String(err.message || err).slice(0, 120),
      };
    }
  }
  if (WAIT_URL) {
    try {
      const data = JSON.parse(await fetchText(WAIT_URL, { timeout: 15_000, headers: { Accept: "application/json" } }));
      const next = new Map();
      for (const row of Array.isArray(data) ? data : data?.items || []) {
        if (row?.id) next.set(String(row.id), row);
      }
      waitOverrides = next;
    } catch {
      /* keep previous overrides */
    }
  }
  if (ROADS_URL) {
    try {
      const data = JSON.parse(await fetchText(ROADS_URL, { timeout: 15_000, headers: { Accept: "application/json" } }));
      extraRoads = Array.isArray(data) ? data.slice(0, 20) : Array.isArray(data?.items) ? data.items.slice(0, 20) : [];
    } catch {
      /* keep previous */
    }
  }
  if (KPD_DATEX_URL) {
    try {
      const xml = await fetchText(KPD_DATEX_URL, { timeout: 15_000 });
      kpdRoads = parseDatex2Xml(xml, now).slice(0, 30);
    } catch {
      /* keep previous KPD items */
    }
  }
}

export function startBorder() {
  if (!BORDER_ENABLED || timer) return;
  void pollBorder();
  timer = setInterval(() => void pollBorder(), EVERY_MS);
  timer.unref?.();
  if (CAM_HEALTHCHECK && !healthTimer) {
    void probeCameraBatch(CAMERAS_CATALOG).then((dead) => {
      unreachableCams = dead;
    });
    healthTimer = setInterval(() => {
      void probeCameraBatch(CAMERAS_CATALOG).then((dead) => {
        unreachableCams = dead;
      });
    }, HEALTHCHECK_EVERY_MS);
    healthTimer.unref?.();
  }
}

export function borderSnapshot(fusionState = null, localSnapshot = null) {
  const cameras = evaluateCameras(fusionState);
  const crossings = BORDER_CROSSINGS.map((c) => {
    const ov = waitOverrides.get(c.id);
    return {
      ...c,
      status: ov?.status === "closed" || ov?.status === "open" ? ov.status : c.status,
      wait_h: Number.isFinite(Number(ov?.wait_h)) ? Number(ov.wait_h) : null,
      url: "https://granica.gov.pl/",
    };
  });
  const transport = extractTransportAlerts(localSnapshot);
  const roads = [...kpdRoads, ...extraRoads, ...transport.roads].slice(0, 30);
  return {
    enabled: BORDER_ENABLED,
    generated_at: new Date().toISOString(),
    cameras,
    cameras_blackout: cameras.filter((c) => c.blackout).length,
    crossings,
    buffer_zones: BUFFER_ZONES,
    metar: metarState,
    roads,
    rail: transport.rail,
    shelters_url: "https://schrony.straz.gov.pl/",
  };
}
