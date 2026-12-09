/**
 * Grid operators' public outage lists, as local alerts (category "power"):
 * - TAURON Dystrybucja: /waapi/outages/items (śląskie, małopolskie, opolskie, dolnośląskie, parts of podkarpackie/świętokrzyskie/łódzkie);
 * - PGE Dystrybucja: power-outage.gkpge.pl/api/power-outage (lubelskie, podkarpackie, podlaskie, łódzkie, świętokrzyskie, mazowieckie outside Warsaw);
 * - ENERGA-OPERATOR: rss.energa-operator.pl/rss/wylaczenia_{biezace,planowane}?id=2,3,4,5,6,8 (pomorskie, warmińsko-mazurskie, kujawsko-pomorskie, parts of wielkopolskie/zachodniopomorskie/mazowieckie);
 * - ENEA Operator: wylaczenia.operator.enea.pl (wielkopolskie, zachodniopomorskie, lubuskie, kujawsko-pomorskie);
 * - STOEN Operator (Warszawa): optional mirror/feed via ZORYA_STOEN_URL (awaria.stoen.pl requires an account token; Warsaw RSO notices always flow via local.mjs).
 *
 * Each run replaces the source's items (revoked/withdrawn outages disappear). Planned works are kept within
 * OPERATOR_HORIZON_MS (ZORYA_OPERATOR_HORIZON_H, default 72 h). Informational only: never changes the air-threat level.
 */
import { voivodeshipAt } from "./fusion.mjs";
import { adminSearchEntries, fold, mergeUnits, unitsForPoints, unitsFromTeryt, unitsFromText } from "./admin.mjs";
import { localStore, OPERATOR_HORIZON_MS, VOIV_IDS } from "./local.mjs";
import { envFlag, fetchText, hash, parseFeed, parseWarsawTime, stripHtml, voivFromTeryt, voivFromText, warsawToUtc } from "./util.mjs";

const H = 3600_000;
const SUMMARY_MAX = 300;

const TAURON_URL = process.env.ZORYA_TAURON_URL || "https://www.tauron-dystrybucja.pl/waapi/outages/items";
const TAURON_LINK = "https://www.tauron-dystrybucja.pl/wylaczenia";
const PGE_URL = process.env.ZORYA_PGE_URL || "https://power-outage.gkpge.pl/api/power-outage";
const PGE_LINK_PLANNED = "https://pgedystrybucja.pl/wylaczenia/planowane-wylaczenia";
const PGE_LINK_NOW = "https://pgedystrybucja.pl/wylaczenia/aktualne-przerwy-w-dostawie-energii";
const ENERGA_BASE = (process.env.ZORYA_ENERGA_BASE || "https://rss.energa-operator.pl/rss").replace(/\/$/, "");
const ENERGA_LINK = "https://energa-operator.pl/uslugi/awarie-i-wylaczenia";
const ENEA_BASE = (process.env.ZORYA_ENEA_BASE || "https://wylaczenia.operator.enea.pl").replace(/\/$/, "");
const STOEN_URL = String(process.env.ZORYA_STOEN_URL || "").trim();
const STOEN_LINK = "https://awaria.stoen.pl/";

const iso = (ms) => new Date(ms).toISOString();
const clip = (s, n) => {
  const t = String(s || "").replace(/\s+/g, " ").replace(/(?:,\s*){2,}/g, ", ").trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};

// Pre-indexed gmina names for reversed operator phrasing ("Gdańsk gmina miejska", "Obszar Czerwieńsk, Zielona Góra").
const GMINA_ENTRIES = adminSearchEntries().filter((e) => e.type === "gmina");
const GMINA_BY_KEY = new Map();
for (const e of GMINA_ENTRIES) {
  const k = fold(e.name);
  if (!GMINA_BY_KEY.has(k)) GMINA_BY_KEY.set(k, []);
  GMINA_BY_KEY.get(k).push(e);
}

function matchGminaPhrase(name, kindHint, voivScope = []) {
  const bucket = GMINA_BY_KEY.get(fold(name));
  if (!bucket) return null;
  const scoped = voivScope.length ? bucket.filter((e) => voivScope.includes(e.voivodeship)) : bucket;
  const pool = scoped.length ? scoped : bucket.length === 1 ? bucket : [];
  if (!pool.length) return null;
  if (kindHint) {
    const byKind = pool.filter((e) => e.context.includes(`gmina ${kindHint}`));
    if (byKind.length === 1) return byKind[0];
  }
  const powSet = new Set(pool.map((e) => e.powiat));
  if (powSet.size === 1) return pool[0];
  return null;
}

/**
 * Place name from an outage message: "Jastrzębie-Zdrój: Norwida …" / "W miejscowości Jaczowice, posesje …" /
 * "Prószków ul. Osiedle 5B" / "Wierzchowiny - od numeru 68" → the town; otherwise the first words.
 */
export function placeOf(message) {
  const m = String(message || "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:w\s+)?miejscowo\p{L}*\s+/iu, "");
  const head = m
    .split(/[:;,(]|\s[-–]\s?|\s(?:ul\.|ulica|ulice|al\.|aleja|os\.|osiedle|pl\.|stacja|stacje|posesj\p{L}*|dz\.|działk\p{L}*|nr|od|do|w kierunku|kierunek|pozbawion\p{L}*|obręb|gmina|gm\.)(?=\s|$)|\s\d/iu)[0]
    .trim();
  if (head && head.length <= 48) return head;
  return clip(m, 48);
}

/** [lon, lat] rounded to ~1 m, or null. */
const pointOf = (lat, lon) =>
  Number.isFinite(lat) && Number.isFinite(lon) ? [Math.round(lon * 1e5) / 1e5, Math.round(lat * 1e5) / 1e5] : null;

function baseItem({ id, source, source_name, kind, title, summary, url, published, start, end, voivodeships, units, point }) {
  return {
    id: String(id).slice(0, 120),
    source,
    source_name,
    categories: ["power"],
    category: "power",
    kind,
    title: clip(title, 160),
    summary: clip(summary, SUMMARY_MAX),
    url,
    published_at: iso(published || start),
    starts_at: iso(start),
    ends_at: iso(end),
    window: "source",
    voivodeships: voivodeships.filter((v) => VOIV_IDS.has(v)),
    gminy: units?.gminy ?? [],
    powiaty: units?.powiaty ?? [],
    point: point ?? null,
  };
}

const keep = (start, end, now) => Number.isFinite(start) && Number.isFinite(end) && end > now && start <= now + OPERATOR_HORIZON_MS;

// ---- TAURON ------------------------------------------------------------------------------------------

/** Tauron WAAPI row → local alert (TypeId 1 = planned, 2 = failure), or null (ended, too far ahead, unreadable). */
export function tauronItem(r, now = Date.now()) {
  if (!r || !r.OutageId || r.IsActive === false) return null;
  const start = Date.parse(r.StartDate);
  const end = Date.parse(r.EndDate);
  if (!keep(start, end, now)) return null;
  const kind = r.TypeId === 1 ? "planned" : "outage";
  const msg = String(r.Message || "");
  const pt = r.Center || (Array.isArray(r.Coordinates) ? r.Coordinates[0] : null);
  const at = pt ? voivodeshipAt(Number(pt.lat), Number(pt.lng)) : null;
  const point = pt ? pointOf(Number(pt.lat), Number(pt.lng)) : null;
  const pts = (Array.isArray(r.Coordinates) ? r.Coordinates : []).map((c) => [Number(c?.lng), Number(c?.lat)]);
  const units = unitsForPoints(point ? [point, ...pts] : pts);
  return baseItem({
    id: `tauron-${r.OutageId}`,
    source: "tauron",
    source_name: "TAURON Dystrybucja",
    kind,
    title: `${kind === "planned" ? "Planowane wyłączenie prądu" : "Awaria — przerwa w dostawie prądu"}: ${placeOf(msg) || "obszar Tauron"}`,
    summary: msg,
    url: TAURON_LINK,
    published: Date.parse(r.Modified) || start,
    start,
    end,
    voivodeships: at ? [at] : voivFromText(msg),
    units: units.gminy.length ? units : unitsFromText(msg, at ? [at] : []),
    point,
  });
}

export function tauronItems(rows, now = Date.now()) {
  const byId = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    const it = tauronItem(r, now);
    if (!it) continue;
    const prev = byId.get(it.id);
    if (!prev) byId.set(it.id, it);
    else {
      for (const v of it.voivodeships) if (!prev.voivodeships.includes(v)) prev.voivodeships.push(v);
      Object.assign(prev, mergeUnits(prev, it));
    }
  }
  return [...byId.values()];
}

export function tauronUrl(now = Date.now()) {
  const u = new URL(TAURON_URL);
  u.searchParams.set("fromDate", iso(now));
  u.searchParams.set("toDate", iso(now + OPERATOR_HORIZON_MS));
  return u.toString();
}

// ---- PGE ---------------------------------------------------------------------------------------------

export function pgeItem(r, now = Date.now()) {
  if (!r || r.revoked === true || r.deleted === true) return null;
  const ranges = Array.isArray(r.dateRanges) && r.dateRanges.length ? r.dateRanges : [{ startAt: r.startAt, stopAt: r.stopAt }];
  const starts = ranges.map((x) => parseWarsawTime(x.startAt)).filter(Boolean);
  const ends = ranges.map((x) => parseWarsawTime(x.stopAt)).filter(Boolean);
  if (!starts.length || !ends.length) return null;
  const live = ranges
    .map((x) => ({ s: parseWarsawTime(x.startAt), e: parseWarsawTime(x.stopAt) }))
    .filter((x) => x.s && x.e && x.e > now)
    .sort((a, b) => a.s - b.s);
  const win = live[0] || { s: Math.min(...starts), e: Math.max(...ends) };
  if (!keep(win.s, win.e, now)) return null;
  const kind = r.type === 1 ? "outage" : "planned";
  const addr = Array.isArray(r.addresses) ? r.addresses : [];
  const teryt = addr.map((a) => a?.teryt?.voivodeshipCode || a?.teryt?.communeCode).filter(Boolean);
  let voiv = voivFromTeryt(teryt);
  const coords = (Array.isArray(r.coordinates) ? r.coordinates : []).map((c) => [Number(c?.longitude), Number(c?.latitude)]);
  if (!voiv.length && coords[0]) {
    const at = voivodeshipAt(coords[0][1], coords[0][0]);
    if (at) voiv = [at];
  }
  const desc = String(r.description || "");
  if (!voiv.length) voiv = voivFromText(desc);
  let units = mergeUnits(
    unitsFromTeryt(addr.flatMap((a) => [a?.teryt?.communeCode, a?.teryt?.districtCode, a?.teryt?.countyCode])),
    unitsForPoints(coords)
  );
  if (!units.gminy.length && !units.powiaty.length) units = unitsFromText(desc, voiv);
  const point = coords[0] ? pointOf(coords[0][1], coords[0][0]) : null;
  const place = addr[0]?.teryt?.cityName || placeOf(desc) || r.regionName || "obszar PGE";
  const more = live.length > 1 ? ` (+${live.length - 1} kolejne terminy)` : "";
  return baseItem({
    id: `pge-${r.uuid || r.id}`,
    source: "pge",
    source_name: `PGE Dystrybucja${r.regionName ? ` · RE ${r.regionName}` : ""}`,
    kind,
    title: `${kind === "planned" ? "Planowane wyłączenie prądu" : "Awaria — przerwa w dostawie prądu"}: ${place}`,
    summary: `${desc}${more}`,
    url: kind === "planned" ? PGE_LINK_PLANNED : PGE_LINK_NOW,
    published: parseWarsawTime(r.updatedAt) || parseWarsawTime(r.createdAt) || win.s,
    start: win.s,
    end: win.e,
    voivodeships: voiv,
    units,
    point,
  });
}

export function pgeItems(rows, now = Date.now()) {
  const list = Array.isArray(rows) ? rows : rows?.content || rows?.items || [];
  return list.map((r) => pgeItem(r, now)).filter(Boolean);
}

// ---- ENERGA-OPERATOR (RSS across 6 branches) ---------------------------------------------------------

export const ENERGA_BRANCHES = [
  { id: 2, name: "Gdańsk", voiv: ["pomorskie", "warminsko-mazurskie"] },
  { id: 3, name: "Kalisz", voiv: ["wielkopolskie", "lodzkie", "dolnoslaskie"] },
  { id: 4, name: "Koszalin", voiv: ["zachodniopomorskie", "pomorskie"] },
  { id: 5, name: "Olsztyn", voiv: ["warminsko-mazurskie", "podlaskie", "mazowieckie"] },
  { id: 6, name: "Płock", voiv: ["mazowieckie", "lodzkie", "kujawsko-pomorskie"] },
  { id: 8, name: "Toruń", voiv: ["kujawsko-pomorskie", "warminsko-mazurskie", "pomorskie"] },
];

/**
 * Parse Energa's date window in description:
 * - "11.12.2026 09:00-13:00"
 * - "11.12.2026 08:00 - 12.12.2026 15:00"
 */
function parseEnergaWindow(desc, fallbackTs, kind) {
  const s = String(desc || "");
  let m = s.match(/(\d{1,2})\.(\d{1,2})\.(\d{4})\s+(\d{1,2}):(\d{2})\s*[-–]\s*(\d{1,2})\.(\d{1,2})\.(\d{4})\s+(\d{1,2}):(\d{2})/);
  if (m) {
    return {
      start: warsawToUtc(+m[3], +m[2], +m[1], +m[4], +m[5]),
      end: warsawToUtc(+m[8], +m[7], +m[6], +m[9], +m[10]),
    };
  }
  m = s.match(/(\d{1,2})\.(\d{1,2})\.(\d{4})\s+(?:w\s+godz\.?\s*)?(\d{1,2}):(\d{2})\s*[-–]\s*(\d{1,2}):(\d{2})/);
  if (m) {
    const start = warsawToUtc(+m[3], +m[2], +m[1], +m[4], +m[5]);
    let end = warsawToUtc(+m[3], +m[2], +m[1], +m[6], +m[7]);
    if (end <= start) end += 24 * H;
    return { start, end };
  }
  if (!fallbackTs) return null;
  return { start: fallbackTs, end: fallbackTs + (kind === "outage" ? 6 * H : 12 * H) };
}

/** Energa RSS XML → local alerts for one branch and feed type ("outage" | "planned"). */
export function energaItems(xml, branch = ENERGA_BRANCHES[0], kind = "planned", now = Date.now()) {
  const entries = parseFeed(xml, `energa-${branch.id}-${kind}`, 300);
  const out = [];
  for (const e of entries) {
    const win = parseEnergaWindow(e.desc, e.ts || now, kind);
    if (!win || !keep(win.start, win.end, now)) continue;
    // Title pattern: "Wyłączenie planowane - Region Gdańsk - Gdańsk gmina miejska"
    const parts = e.title.split(/\s+[-–]\s+/);
    const tail = parts[parts.length - 1] || "";
    const gmMatch = tail.match(/^(.+?)\s+gmina\s+(miejsko-wiejska|miejska|wiejska)/i);
    const gminaName = gmMatch ? gmMatch[1].trim() : tail.replace(/\s*gmina.*$/i, "").trim();
    const kindHint = gmMatch ? gmMatch[2].toLowerCase() : null;
    const hit = gminaName ? matchGminaPhrase(gminaName, kindHint, branch.voiv) : null;

    let voiv = hit ? [hit.voivodeship] : voivFromText(`${e.title} ${e.desc}`);
    if (!voiv.length) voiv = [branch.voiv[0]];
    const units = hit
      ? { gminy: [hit.gmina], powiaty: [hit.powiat] }
      : unitsFromText(`gmina ${gminaName}; ${e.desc}`, voiv);
    const point = hit && Number.isFinite(hit.lat) && Number.isFinite(hit.lon) ? pointOf(hit.lat, hit.lon) : null;
    const place = hit?.name || gminaName || branch.name;
    const cleanSummary = e.desc.replace(/^.+?\d{1,2}\.\d{1,2}\.\d{4}\s+\d{1,2}:\d{2}\s*[-–]\s*(?:\d{1,2}\.\d{1,2}\.\d{4}\s+)?\d{1,2}:\d{2}\s*[-–]?\s*/, "").trim() || e.desc;

    out.push(
      baseItem({
        id: `energa-${hash(e.url || `${branch.id}:${kind}:${e.title}:${win.start}`)}`,
        source: "energa",
        source_name: `Energa-Operator · Oddział ${branch.name}`,
        kind,
        title: `${kind === "planned" ? "Planowane wyłączenie prądu" : "Awaria — przerwa w dostawie prądu"}: ${place}`,
        summary: cleanSummary,
        url: e.url || ENERGA_LINK,
        published: e.ts || win.start,
        start: win.start,
        end: win.end,
        voivodeships: voiv,
        units,
        point,
      })
    );
  }
  return out;
}

async function fetchEnerga(now = Date.now()) {
  const byId = new Map();
  let okCount = 0;
  let lastErr = null;
  for (const b of ENERGA_BRANCHES) {
    for (const [feedPath, kind] of [
      ["wylaczenia_biezace", "outage"],
      ["wylaczenia_planowane", "planned"],
    ]) {
      try {
        const xml = await fetchText(`${ENERGA_BASE}/${feedPath}?id=${b.id}`, { timeout: 20_000 });
        for (const it of energaItems(xml, b, kind, now)) byId.set(it.id, it);
        okCount++;
      } catch (err) {
        lastErr = err;
      }
    }
  }
  if (!okCount && lastErr) throw lastErr;
  return [...byId.values()];
}

// ---- ENEA OPERATOR (wylaczenia.operator.enea.pl) -----------------------------------------------------

const PL_MONTHS = {
  stycznia: 1, lutego: 2, marca: 3, kwietnia: 4, maja: 5, czerwca: 6,
  lipca: 7, sierpnia: 8, września: 9, wrzesnia: 9, października: 10, pazdziernika: 10,
  listopada: 11, grudnia: 12,
};

/** Extract active `rejon` numbers from Enea's overview map (`class="city-point red"`). */
export function eneaRegionsFromIndex(html) {
  const ids = new Set();
  for (const m of String(html || "").matchAll(/<a\b[^>]*href="index\.php\?rejon=(\d+)"[^>]*>/gi)) {
    const tag = m[0];
    if (/brak\s+planowanych\s+wyłączeń/i.test(tag) && !/\bred\b/i.test(tag)) continue;
    ids.add(Number(m[1]));
  }
  return [...ids].sort((a, b) => a - b);
}

function parseEneaTimes(block) {
  // Prefer Enea's machine-readable HTML comment: <!-- 2026-12-09, w godz. 2026-12-09 08:30 - 2026-12-09 13:30 -->
  let m = block.match(/<!--[^>]*?(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})\s*-\s*(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})\s*-->/);
  if (m) {
    const start = parseWarsawTime(m[1]);
    const end = parseWarsawTime(m[2]);
    if (start && end) return { start, end };
  }
  // Fallback: Polish prose "9 grudnia 2026 r. w godz. 08:30 - 13:30"
  m = block.match(/(\d{1,2})\s+([\p{L}]+)\s+(\d{4})\s*(?:r\.)?\s*w\s*godz\.?\s*(\d{1,2}):(\d{2})\s*[-–]\s*(\d{1,2}):(\d{2})/iu);
  if (m) {
    const mo = PL_MONTHS[m[2].toLowerCase()];
    if (mo) {
      const start = warsawToUtc(+m[3], mo, +m[1], +m[4], +m[5]);
      let end = warsawToUtc(+m[3], mo, +m[1], +m[6], +m[7]);
      if (end <= start) end += 24 * H;
      return { start, end };
    }
  }
  return null;
}

const ENEA_VOIV_SCOPE = ["wielkopolskie", "zachodniopomorskie", "lubuskie", "kujawsko-pomorskie", "pomorskie"];

/** Parse `<div class="unpl block ...">` cards from an Enea region page (`index.php?rejon=N`). */
export function eneaItemsFromHtml(html, rejonId = 0, now = Date.now()) {
  const out = [];
  const blocks = String(html || "").split(/<div\s+class="unpl\s+block\b[^"]*"[^>]*>/i).slice(1);
  for (const raw of blocks) {
    const card = raw.split(/<div\s+class="clear"|<\/div>\s*<\/div>/i)[0] || raw;
    const win = parseEneaTimes(card);
    if (!win || !keep(win.start, win.end, now)) continue;
    const titleRaw = stripHtml((card.match(/<h4[^>]*>([\s\S]*?)<\/h4>/i)?.[1] || "").replace(/<span[\s\S]*?<\/span>/gi, ""));
    const desc = stripHtml(card.match(/<p\s+class="description"[^>]*>([\s\S]*?)<\/p>/i)?.[1] || "");
    const uuid = card.match(/<!--\s*([0-9a-f]{8}-[0-9a-f-]{27})\s*-->/i)?.[1];
    const areaText = titleRaw.replace(/^Obszar\s+/i, "").trim();
    const areaNames = areaText.split(/\s*,\s*/).map((s) => s.trim()).filter(Boolean);

    const matchedEntries = areaNames.map((n) => matchGminaPhrase(n, null, ENEA_VOIV_SCOPE)).filter(Boolean);
    let voiv = [...new Set(matchedEntries.map((e) => e.voivodeship))];
    if (!voiv.length) voiv = voivFromText(`${areaText} ${desc}`).filter((v) => ENEA_VOIV_SCOPE.includes(v));
    if (!voiv.length) voiv = ["wielkopolskie"];

    let units = matchedEntries.length
      ? {
          gminy: [...new Set(matchedEntries.map((e) => e.gmina))].sort(),
          powiaty: [...new Set(matchedEntries.map((e) => e.powiat))].sort(),
        }
      : unitsFromText(`${areaNames.map((n) => `gmina ${n}`).join(", ")}; ${desc}`, voiv);
    units = mergeUnits(units, unitsFromText(desc, voiv));

    const firstHit = matchedEntries[0];
    const point = firstHit && Number.isFinite(firstHit.lat) && Number.isFinite(firstHit.lon) ? pointOf(firstHit.lat, firstHit.lon) : null;
    const kind = /awari|nieplanowan/i.test(`${titleRaw} ${desc}`) ? "outage" : "planned";
    const place = areaNames[0] || placeOf(desc) || "obszar Enea";

    out.push(
      baseItem({
        id: `enea-${uuid || hash(`${rejonId}:${areaText}:${win.start}:${desc.slice(0, 80)}`)}`,
        source: "enea",
        source_name: "Enea Operator",
        kind,
        title: `${kind === "planned" ? "Planowane wyłączenie prądu" : "Awaria — przerwa w dostawie prądu"}: ${place}`,
        summary: desc || areaText,
        url: rejonId ? `${ENEA_BASE}/index.php?rejon=${rejonId}` : `${ENEA_BASE}/`,
        published: Math.min(now, win.start),
        start: win.start,
        end: win.end,
        voivodeships: voiv,
        units,
        point,
      })
    );
  }
  return out;
}

async function fetchEnea(now = Date.now()) {
  const indexHtml = await fetchText(`${ENEA_BASE}/`, { timeout: 25_000 });
  const regions = eneaRegionsFromIndex(indexHtml).slice(0, 36);
  const byId = new Map();
  for (const r of regions) {
    try {
      const html = await fetchText(`${ENEA_BASE}/index.php?rejon=${r}`, { timeout: 20_000 });
      for (const it of eneaItemsFromHtml(html, r, now)) byId.set(it.id, it);
      await new Promise((res) => setTimeout(res, 250));
    } catch {
      /* skip single failed region */
    }
  }
  return [...byId.values()];
}

// ---- STOEN OPERATOR (Warszawa — optional feed/mirror via ZORYA_STOEN_URL) ----------------------------

export function stoenItems(payload, now = Date.now()) {
  const rows = Array.isArray(payload) ? payload : payload?.items || payload?.content || payload?.data || [];
  const out = [];
  for (const r of rows) {
    if (!r) continue;
    const start = parseWarsawTime(r.startAt || r.startDate || r.from || r.starts_at) || Date.parse(r.startAt || r.startDate || r.from);
    const end = parseWarsawTime(r.endAt || r.stopAt || r.endDate || r.to || r.ends_at) || Date.parse(r.endAt || r.stopAt || r.endDate || r.to);
    if (!keep(start, end, now)) continue;
    const kind = r.kind === "outage" || r.type === "failure" || r.type === 1 ? "outage" : "planned";
    const desc = String(r.description || r.addresses || r.streets || r.summary || "").trim();
    const district = String(r.district || r.dzielnica || "").trim();
    const place = district ? `Warszawa (${district})` : "Warszawa";
    const lat = Number(r.lat ?? r.latitude);
    const lon = Number(r.lon ?? r.lng ?? r.longitude);
    out.push(
      baseItem({
        id: `stoen-${r.id || r.uuid || hash(`${district}:${start}:${desc.slice(0, 60)}`)}`,
        source: "stoen",
        source_name: "Stoen Operator · Warszawa",
        kind,
        title: `${kind === "planned" ? "Planowane wyłączenie prądu" : "Awaria — przerwa w dostawie prądu"}: ${place}`,
        summary: desc || place,
        url: STOEN_LINK,
        published: start,
        start,
        end,
        voivodeships: ["mazowieckie"],
        units: { gminy: ["1465011"], powiaty: ["1465"] },
        point: pointOf(lat, lon) || [21.0122, 52.2297],
      })
    );
  }
  return out;
}

// ---- polling -----------------------------------------------------------------------------------------

/** JSON list from an operator; a non-JSON answer (they sometimes return an XML/HTML error page) is retried once. */
async function jsonList(url, opts) {
  for (let attempt = 0; ; attempt++) {
    const text = await fetchText(url, { ...opts, headers: { Accept: "application/json" } });
    const t = text.trimStart();
    if (t.startsWith("[") || t.startsWith("{")) return JSON.parse(t);
    if (attempt >= 1) throw new Error(`odpowiedź nie-JSON: ${t.slice(0, 60).replace(/\s+/g, " ")}`);
    await new Promise((r) => setTimeout(r, 20_000));
  }
}

const SOURCES = [
  {
    id: "tauron",
    name: "TAURON Dystrybucja (wyłączenia)",
    flag: "ZORYA_TAURON_ENABLED",
    every: 15 * 60_000,
    fetch: async (now) => tauronItems(await jsonList(tauronUrl(now), { timeout: 45_000 }), now),
  },
  {
    id: "pge",
    name: "PGE Dystrybucja (wyłączenia)",
    flag: "ZORYA_PGE_ENABLED",
    every: 30 * 60_000,
    fetch: async (now) => pgeItems(await jsonList(PGE_URL, { timeout: 150_000, max: 24 * 1024 * 1024 }), now),
  },
  {
    id: "energa",
    name: "Energa-Operator (RSS wyłączeń — 6 oddziałów)",
    flag: "ZORYA_ENERGA_ENABLED",
    every: 20 * 60_000,
    fetch: fetchEnerga,
  },
  {
    id: "enea",
    name: "Enea Operator (wyłączenia w rejonach)",
    flag: "ZORYA_ENEA_ENABLED",
    every: 30 * 60_000,
    fetch: fetchEnea,
  },
  ...(STOEN_URL
    ? [
        {
          id: "stoen",
          name: "Stoen Operator · Warszawa",
          flag: "ZORYA_STOEN_ENABLED",
          every: 20 * 60_000,
          fetch: async (now) => stoenItems(await jsonList(STOEN_URL, { timeout: 30_000 }), now),
        },
      ]
    : []),
];

export function startOperators(store = localStore) {
  for (const src of SOURCES) {
    if (!envFlag(src.flag) || !envFlag("ZORYA_LOCAL_ENABLED")) continue;
    let fails = 0;
    const run = async () => {
      try {
        const now = Date.now();
        const items = await src.fetch(now);
        store.replaceSource(src.id, items, Date.now());
        store.setStatus(src.id, { name: src.name, ok: true, at: new Date().toISOString(), records: items.length, error: null });
        fails = 0;
      } catch (err) {
        fails++;
        store.setStatus(src.id, { name: src.name, ok: false, at: new Date().toISOString(), records: 0, error: String(err.message || err).slice(0, 120) });
      }
      store.save();
      setTimeout(() => void run(), fails ? Math.min(src.every * 2 ** fails, 3 * H) : src.every).unref();
    };
    void run();
  }
}
