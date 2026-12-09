/**
 * IMGW-PIB warnings & live hydrological gauges from the public API (danepubliczne.imgw.pl, read every 10 min):
 * - meteorological warnings (warningsmeteo): event, level 1–3, probability, window, powiats (TERYT) → voivodeships;
 * - hydrological warnings (warningshydro): rises of water levels (level 1–3) and hydrological drought (level -1);
 * - live hydrological river gauges (hydro): exact point [lon, lat] stations where `stan_wody` currently reaches or
 *   exceeds `stan_ostrzegawczy` (level 2) or `stan_alarmowy` (level 3), plus national gauge summary counters;
 * - storm correlation helper (`correlateStormAt`): checks active thunderstorm/gale warnings at a reported location
 *   so civic reports of `huk` or `brak_pradu` get calm meteorological context.
 *
 * Published as local alerts with categories "meteo" / "hydro". Informational only: never changes the air-threat level.
 */
import { voivodeshipAt } from "./fusion.mjs";
import { localStore, VOIV_IDS } from "./local.mjs";
import { gminaAt, unitsForPoints, unitsFromTeryt, unitsFromText } from "./admin.mjs";
import { envFlag, fetchText, hash, parseWarsawTime, voivFromTeryt, voivFromText } from "./util.mjs";

const BASE = (process.env.ZORYA_IMGW_BASE || "https://danepubliczne.imgw.pl/api/data").replace(/\/$/, "");
const EVERY_MS = 10 * 60_000;
const HOUR = 3600_000;
const DAY = 24 * HOUR;
/** "do odwołania" (9999-12-31) is shown as an open window, re-extended on every read. */
const OPEN_END_MS = 30 * DAY;
const GAUGE_MAX_AGE_MS = 36 * HOUR;
const LINK_METEO = "https://meteo.imgw.pl/";
const LINK_HYDRO = "https://hydro.imgw.pl/";

const iso = (ms) => new Date(ms).toISOString();
const clip = (s, n) => {
  const t = String(s || "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};
const levelOf = (v) => {
  const n = Number.parseInt(String(v ?? "").trim(), 10);
  return Number.isFinite(n) ? n : null;
};
/** End of window; "9999-…" (until cancelled) → now + OPEN_END_MS, flagged. */
function endOf(s, now) {
  if (/^9999/.test(String(s || ""))) return { end: Math.ceil((now + OPEN_END_MS) / DAY) * DAY, open: true };
  return { end: parseWarsawTime(s), open: false };
}

export function levelLabel(level) {
  if (level === -1) return "ostrzeżenie o suszy";
  if (level >= 1 && level <= 3) return `${level}. stopień`;
  return "ostrzeżenie";
}

/** warningsmeteo row → local alert, or null (ended, unreadable). */
export function meteoItem(r, now = Date.now()) {
  if (!r || !r.nazwa_zdarzenia) return null;
  const start = parseWarsawTime(r.obowiazuje_od);
  const { end, open } = endOf(r.obowiazuje_do, now);
  if (!start || !end || end <= now) return null;
  const level = levelOf(r.stopien);
  const teryt = Array.isArray(r.teryt) ? r.teryt : [];
  const voiv = voivFromTeryt(teryt).filter((v) => VOIV_IDS.has(v));
  const prob = r.prawdopodobienstwo ? ` Prawdopodobieństwo ${r.prawdopodobienstwo}%.` : "";
  const comment = r.komentarz && !/^brak\.?$/i.test(String(r.komentarz).trim()) ? ` ${r.komentarz}` : "";
  return {
    id: `imgw-meteo-${String(r.id || hash(`${r.nazwa_zdarzenia}${r.opublikowano}${teryt.join()}`)).slice(0, 80)}`,
    source: "imgw-meteo",
    source_name: "IMGW-PIB · ostrzeżenia meteorologiczne",
    categories: ["meteo"],
    category: "meteo",
    kind: "warning",
    level,
    title: clip(`${r.nazwa_zdarzenia} — ${levelLabel(level)}`, 160),
    summary: clip(`${r.tresc || ""}${prob}${comment} Powiaty: ${teryt.length}.`, 500),
    url: LINK_METEO,
    published_at: iso(parseWarsawTime(r.opublikowano) || start),
    starts_at: iso(start),
    ends_at: iso(end),
    until_cancelled: open,
    window: "source",
    voivodeships: voiv,
    powiaty: unitsFromTeryt(teryt).powiaty,
    gminy: [],
    point: null,
  };
}

/** warningshydro row → local alert, or null. Drought ("Susza hydrologiczna", level -1) stays until cancelled. */
export function hydroItem(r, now = Date.now()) {
  const event = r?.zdarzenie;
  if (!event) return null;
  const level = levelOf(r["stopień"] ?? r.stopien);
  const start = parseWarsawTime(r.data_od) || parseWarsawTime(r.opublikowano);
  const { end, open } = endOf(r.data_do, now);
  if (!start || !end || end <= now) return null;
  const areas = Array.isArray(r.obszary) ? r.obszary : [];
  const voiv = [];
  for (const a of areas) for (const v of voivFromText(String(a?.wojewodztwo || ""))) if (VOIV_IDS.has(v) && !voiv.includes(v)) voiv.push(v);
  const where = [...new Set(areas.map((a) => String(a?.opis || "").replace(/^[^,]+,\s*/, "").replace(/,\s*[^,]*$/, "").trim()).filter(Boolean))];
  const prob = r.prawdopodobienstwo ? ` Prawdopodobieństwo ${r.prawdopodobienstwo}%.` : "";
  return {
    id: `imgw-hydro-${hash(`${r.biuro}|${r.numer}|${event}|${r.opublikowano}`)}`,
    source: "imgw-hydro",
    source_name: "IMGW-PIB · ostrzeżenia hydrologiczne",
    categories: ["hydro"],
    category: "hydro",
    kind: "warning",
    level,
    title: clip(`${event}${level === -1 ? "" : ` — ${levelLabel(level)}`}${r.numer ? ` (nr ${r.numer})` : ""}`, 160),
    summary: clip(`${where.length ? `${where.join("; ")}. ` : ""}${r.przebieg || ""}${prob}`, 500),
    url: LINK_HYDRO,
    published_at: iso(parseWarsawTime(r.opublikowano) || start),
    starts_at: iso(start),
    ends_at: iso(end),
    until_cancelled: open,
    window: "source",
    voivodeships: voiv,
    powiaty: unitsFromText(areas.map((a) => String(a?.opis || "")).join("; "), voiv).powiaty,
    gminy: [],
    point: null,
  };
}

/**
 * IMGW `hydro` live river gauge row → point local alert ONLY when `stan_wody` >= `stan_ostrzegawczy` or `stan_alarmowy`.
 * Normal water levels stay out of the alert list so the map only highlights genuine flood/high-water exceedances.
 */
export function hydroGaugeItem(r, now = Date.now()) {
  if (!r || !r.id_stacji || !r.stacja) return null;
  const levelCm = Number(r.stan_wody);
  if (!Number.isFinite(levelCm)) return null;
  const alarmCm = r.stan_alarmowy != null && r.stan_alarmowy !== "" ? Number(r.stan_alarmowy) : null;
  const warnCm = r.stan_ostrzegawczy != null && r.stan_ostrzegawczy !== "" ? Number(r.stan_ostrzegawczy) : null;
  const isAlarm = Number.isFinite(alarmCm) && alarmCm > 0 && levelCm >= alarmCm;
  const isWarn = !isAlarm && Number.isFinite(warnCm) && warnCm > 0 && levelCm >= warnCm;
  if (!isAlarm && !isWarn) return null;

  const measuredAt = parseWarsawTime(r.stan_wody_data_pomiaru) || now;
  if (now - measuredAt > GAUGE_MAX_AGE_MS) return null;

  const lat = Number(r.lat);
  const lon = Number(r.lon);
  const point =
    Number.isFinite(lat) && Number.isFinite(lon) && lat >= 48.5 && lat <= 55.2 && lon >= 13.5 && lon <= 24.5
      ? [Math.round(lon * 1e5) / 1e5, Math.round(lat * 1e5) / 1e5]
      : null;

  let voiv = voivFromText(String(r.wojewodztwo || r["województwo"] || "")).filter((v) => VOIV_IDS.has(v));
  if (!voiv.length && point) {
    const at = voivodeshipAt(point[1], point[0]);
    if (at) voiv = [at];
  }
  const units = point ? unitsForPoints([point]) : { gminy: [], powiaty: [] };
  const river = String(r.rzeka || "").trim();
  const threshold = isAlarm ? alarmCm : warnCm;
  const diff = Math.round(levelCm - threshold);
  const flow = r.przeplyw != null && r.przeplyw !== "" && Number.isFinite(Number(r.przeplyw)) ? `, przepływ ${r.przeplyw} m³/s` : "";

  return {
    id: `imgw-gauge-${String(r.id_stacji).slice(0, 32)}`,
    source: "imgw-gauge",
    source_name: "IMGW-PIB · wodowskazy na żywo",
    categories: ["hydro"],
    category: "hydro",
    kind: "warning",
    level: isAlarm ? 3 : 2,
    title: clip(
      `${isAlarm ? "Przekroczony stan alarmowy" : "Przekroczony stan ostrzegawczy"}: ${r.stacja}${river ? ` (${river})` : ""}`,
      160
    ),
    summary: clip(
      `Stan wody: ${Math.round(levelCm)} cm (${diff >= 0 ? `+${diff}` : diff} cm powyżej stanu ${
        isAlarm ? `alarmowego ${alarmCm}` : `ostrzegawczego ${warnCm}`
      } cm${flow}). Pomiar: ${r.stan_wody_data_pomiaru || "bieżący"}.`,
      500
    ),
    url: `${LINK_HYDRO}#/station/hydro/${encodeURIComponent(String(r.id_stacji))}`,
    published_at: iso(measuredAt),
    starts_at: iso(measuredAt),
    // Refreshed every 10 min; expires 6 h after last reading if the gauge stops reporting.
    ends_at: iso(Math.ceil((now + 6 * HOUR) / HOUR) * HOUR),
    until_cancelled: false,
    window: "source",
    voivodeships: voiv,
    powiaty: units.powiaty,
    gminy: units.gminy,
    point,
  };
}

export function hydroGaugeItems(rows, now = Date.now()) {
  const list = Array.isArray(rows) ? rows : [];
  let total = 0;
  let alarm = 0;
  let warning = 0;
  const items = [];
  for (const r of list) {
    if (r && Number.isFinite(Number(r.stan_wody))) total++;
    const it = hydroGaugeItem(r, now);
    if (!it) continue;
    if (it.level === 3) alarm++;
    else warning++;
    items.push(it);
  }
  return { items, stats: { total_gauges: total, alarm_gauges: alarm, warning_gauges: warning } };
}

export const meteoItems = (rows, now = Date.now()) => (Array.isArray(rows) ? rows : []).map((r) => meteoItem(r, now)).filter(Boolean);
export const hydroItems = (rows, now = Date.now()) => (Array.isArray(rows) ? rows : []).map((r) => hydroItem(r, now)).filter(Boolean);

const STORM_RX = /burz|wyładowa|grad|nawałnic|trąb|silny\s+wiatr|wichur/iu;

/**
 * Checks if active IMGW meteorological warnings cover `(lat, lon)` with thunderstorm or severe wind phenomena.
 * Used to give calm, factual context on civic `huk` / `brak_pradu` reports.
 */
export function correlateStormAt(lat, lon, store = localStore, now = Date.now()) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const g = gminaAt(lat, lon);
  const voiv = g?.woj || voivodeshipAt(lat, lon);
  const pow = g?.pow || null;
  const snap = store?.snapshot?.(now);
  const hits = (snap?.items || []).filter((it) => {
    if (it.source !== "imgw-meteo" || it.state !== "active") return false;
    if (!STORM_RX.test(`${it.title} ${it.summary}`)) return false;
    if (pow && Array.isArray(it.powiaty) && it.powiaty.length) return it.powiaty.includes(pow);
    return voiv ? (it.voivodeships || []).includes(voiv) : false;
  });
  if (!hits.length) return null;
  return {
    active: true,
    count: hits.length,
    title: hits[0].title,
    level: hits[0].level ?? 1,
    note_pl: `W tym rejonie obowiązuje ostrzeżenie IMGW (${hits[0].title}) — odgłosy huku lub przerwy w zasilaniu mogą mieć przyczynę pogodową.`,
  };
}

let gaugeStats = { total_gauges: 0, alarm_gauges: 0, warning_gauges: 0, updated_at: null };
export function hydroGaugeStats() {
  return gaugeStats;
}

const FEEDS = [
  { id: "imgw-meteo", name: "IMGW-PIB ostrzeżenia meteorologiczne", path: "warningsmeteo", map: meteoItems },
  { id: "imgw-hydro", name: "IMGW-PIB ostrzeżenia hydrologiczne", path: "warningshydro", map: hydroItems },
];

export function startImgw(store = localStore) {
  if (!envFlag("ZORYA_IMGW_ENABLED") || !envFlag("ZORYA_LOCAL_ENABLED")) return;
  const run = async () => {
    for (const f of FEEDS) {
      try {
        const rows = JSON.parse(await fetchText(`${BASE}/${f.path}`, { timeout: 20_000, headers: { Accept: "application/json" } }));
        if (!Array.isArray(rows)) throw new Error("odpowiedź nie jest listą");
        const now = Date.now();
        const items = f.map(rows, now);
        store.replaceSource(f.id, items, now);
        store.setStatus(f.id, { name: f.name, ok: true, at: new Date(now).toISOString(), records: items.length, error: null });
      } catch (err) {
        store.setStatus(f.id, { name: f.name, ok: false, at: new Date().toISOString(), records: 0, error: String(err.message || err).slice(0, 120) });
      }
    }
    if (envFlag("ZORYA_IMGW_GAUGES_ENABLED")) {
      try {
        const rows = JSON.parse(await fetchText(`${BASE}/hydro`, { timeout: 25_000, headers: { Accept: "application/json" } }));
        if (!Array.isArray(rows)) throw new Error("odpowiedź wodowskazów nie jest listą");
        const now = Date.now();
        const { items, stats } = hydroGaugeItems(rows, now);
        gaugeStats = { ...stats, updated_at: new Date(now).toISOString() };
        store.replaceSource("imgw-gauge", items, now);
        store.setStatus("imgw-gauge", {
          name: `IMGW-PIB wodowskazy (${stats.total_gauges} stacji)`,
          ok: true,
          at: new Date(now).toISOString(),
          records: items.length,
          error: null,
        });
      } catch (err) {
        store.setStatus("imgw-gauge", {
          name: "IMGW-PIB wodowskazy",
          ok: false,
          at: new Date().toISOString(),
          records: 0,
          error: String(err.message || err).slice(0, 120),
        });
      }
    }
    store.save();
  };
  void run();
  setInterval(() => void run(), EVERY_MS).unref();
}
