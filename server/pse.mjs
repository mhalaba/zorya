/**
 * National power grid status from PSE S.A. (Polskie Sieci Elektroenergetyczne — Krajowy System Elektroenergetyczny)
 * via the open OData JSON API at https://api.raporty.pse.pl/api/his-wlk-cal (no API key required).
 *
 * Provides national context next to local DSO outages: current 15-min demand (MW), domestic generation (MW),
 * wind + PV share, cross-border exchange balance, and calm system status ("normal" | "elevated" | "strained").
 */

import { envFlag, fetchText, warsawDate } from "./util.mjs";

export const PSE_ENABLED = envFlag("ZORYA_PSE_ENABLED");
const BASE = (process.env.ZORYA_PSE_BASE || "https://api.raporty.pse.pl/api").replace(/\/$/, "");
const EVERY_MS = 15 * 60_000;
const LINK = "https://raporty.pse.pl/";

const pad2 = (n) => String(n).padStart(2, "0");
const ymdWarsaw = (ms) => {
  const { y, mo, d } = warsawDate(ms);
  return `${y}-${pad2(mo)}-${pad2(d)}`;
};

/** Parse PSE `his-wlk-cal` payload (`{ value: [...] }`) into a clean KSE summary snapshot. */
export function parsePseSnapshot(payload, now = Date.now()) {
  const rows = Array.isArray(payload?.value) ? payload.value : Array.isArray(payload) ? payload : [];
  const valid = rows.filter((r) => r && Number.isFinite(Number(r.demand)) && Number(r.demand) > 1000);
  if (!valid.length) return null;

  // Rows are ordered chronologically by dtime; take the most recent published 15-min interval.
  const latest = [...valid].sort((a, b) => String(a.dtime_utc || a.dtime || "").localeCompare(String(b.dtime_utc || b.dtime || "")))[
    valid.length - 1
  ];
  const demand = Math.round(Number(latest.demand));
  const generation = Math.round(Number(latest.jg || 0));
  const wind = Math.max(0, Math.round(Number(latest.wi || 0)));
  const pv = Math.max(0, Math.round(Number(latest.pv || 0)));
  const swmP = Number.isFinite(Number(latest.swm_p)) ? Number(latest.swm_p) : 0;
  const swmNp = Number.isFinite(Number(latest.swm_np)) ? Number(latest.swm_np) : 0;
  // Positive exchange = net import into Poland; negative = net export.
  const netImport = Math.round(swmP + swmNp);
  const resShare = demand > 0 ? Math.round(((wind + pv) / demand) * 1000) / 10 : 0;
  const domesticCoveragePct = demand > 0 ? Math.round((generation / demand) * 1000) / 10 : 100;

  let status = "normal";
  let label_pl = "Praca normalna KSE";
  if (domesticCoveragePct < 82 || netImport > 3500) {
    status = "strained";
    label_pl = "Wysoki import / napięty bilans KSE";
  } else if (domesticCoveragePct < 90 || netImport > 2200) {
    status = "elevated";
    label_pl = "Podwyższony import mocy w KSE";
  }

  return {
    ok: true,
    enabled: true,
    status,
    label_pl,
    business_date: latest.business_date || ymdWarsaw(now),
    period: latest.period || null,
    dtime_warsaw: latest.dtime || null,
    demand_mw: demand,
    generation_mw: generation,
    wind_mw: wind,
    pv_mw: pv,
    oze_share_pct: resShare,
    net_import_mw: netImport,
    domestic_coverage_pct: domesticCoveragePct,
    url: LINK,
    fetched_at: new Date(now).toISOString(),
    error: null,
  };
}

let snap = {
  ok: false,
  enabled: PSE_ENABLED,
  status: "unknown",
  label_pl: PSE_ENABLED ? "Ładowanie danych PSE…" : "Wyłączone (ZORYA_PSE_ENABLED=0)",
  demand_mw: null,
  generation_mw: null,
  wind_mw: null,
  pv_mw: null,
  oze_share_pct: null,
  net_import_mw: null,
  domestic_coverage_pct: null,
  url: LINK,
  fetched_at: null,
  error: PSE_ENABLED ? "jeszcze nie pobrano" : "wyłączone",
};
let timer = null;

async function pollPse() {
  const now = Date.now();
  // Around 00:00–00:25 Warsaw time today's table can still be empty; fall back to yesterday's table cleanly.
  const dates = [ymdWarsaw(now), ymdWarsaw(now - 24 * 3600_000)];
  let parsed = null;
  let lastErr = null;
  for (const d of dates) {
    try {
      const filter = encodeURIComponent(`business_date eq '${d}'`);
      const text = await fetchText(`${BASE}/his-wlk-cal?$filter=${filter}`, {
        timeout: 20_000,
        headers: { Accept: "application/json" },
      });
      parsed = parsePseSnapshot(JSON.parse(text), now);
      if (parsed) break;
    } catch (err) {
      lastErr = err;
    }
  }
  if (parsed) {
    snap = parsed;
  } else {
    snap = {
      ...snap,
      ok: false,
      fetched_at: new Date(now).toISOString(),
      error: String(lastErr?.message || "brak aktualnych rekordów PSE").slice(0, 120),
    };
  }
}

export function startPse() {
  if (!PSE_ENABLED || timer) return;
  void pollPse();
  timer = setInterval(() => void pollPse(), EVERY_MS);
  timer.unref?.();
}

export function pseSnapshot() {
  return snap;
}
