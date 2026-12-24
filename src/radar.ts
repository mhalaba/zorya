import { azimuthDeg, haversineKm } from "./lib";
import { uaDead, uaDrawn, uaFreshness, uaGroup, uaTypeLabel, type UaGroup } from "./mapaua";
import type { FusionState, UaThreat } from "./types";

export type BlipKind = UaGroup | "mil";

export interface Blip {
  id: string;
  kind: BlipKind;
  label: string;
  km: number;
  az: number;
  /** Course over ground in degrees, when the source reports one. */
  course: number | null;
  /** Reported course points at the centre (±30°). */
  towards: boolean;
  /** 0…1: how recent the last report is. */
  fresh: number;
  amount: number;
}

const norm = (d: number) => ((d % 360) + 360) % 360;

export function pointsAt(course: number | null, bearingToTarget: number, tolerance = 30): boolean {
  if (course == null || !Number.isFinite(course)) return false;
  return Math.abs(((course - bearingToTarget + 540) % 360) - 180) <= tolerance;
}

const NEPTUN_LABEL: Record<string, string> = {
  shahed: "Shahed",
  drone: "dron",
  cruise: "pocisk manewrujący",
  ballistic: "pocisk balistyczny",
  mig31k: "MiG-31K",
};

/**
 * Everything the map draws as a threat, as distance and bearing from one point, nearest first: the Ukraine
 * tracker (same filter as the map), NEPTUN objects outside Ukraine, and military aircraft that broadcast ADS-B.
 */
export function blipsAround(
  lat: number,
  lon: number,
  ua: UaThreat[] | undefined,
  state: FusionState | null,
  inUa: (lon: number, lat: number) => boolean,
  now = Date.now()
): Blip[] {
  const out: Blip[] = [];
  const add = (b: Omit<Blip, "km" | "az" | "towards">, la: number, lo: number) => {
    out.push({
      ...b,
      km: haversineKm(lat, lon, la, lo),
      az: norm(azimuthDeg(lat, lon, la, lo)),
      towards: b.kind !== "mil" && pointsAt(b.course, azimuthDeg(la, lo, lat, lon)),
    });
  };
  for (const o of uaDrawn(ua, { missile: true, bomb: true, drone: true }, inUa, now)) {
    if (uaDead(o)) continue;
    add(
      { id: `ua-${o.id}`, kind: uaGroup(o.kind), label: uaTypeLabel(o), course: o.heading, fresh: uaFreshness(o, now), amount: Math.max(1, o.amount || 1) },
      o.lat,
      o.lon
    );
  }
  for (const o of state?.objects ?? []) {
    if (inUa(o.lon, o.lat)) continue;
    const kind: BlipKind = o.type === "cruise" || o.type === "ballistic" ? "missile" : "drone";
    const age = (now - Date.parse(o.ts)) / 60_000;
    add({ id: `n-${o.id}`, kind, label: NEPTUN_LABEL[o.type] ?? "obiekt", course: o.course, fresh: age <= 5 ? 1 : Math.max(0.3, 1 - age / 60), amount: 1 }, o.lat, o.lon);
  }
  for (const a of state?.adsb ?? []) {
    if (!a.mil) continue;
    add({ id: `a-${a.id}`, kind: "mil", label: `samolot wojskowy${a.callsign ? ` ${a.callsign}` : ""}`, course: a.heading, fresh: 1, amount: 1 }, a.lat, a.lon);
  }
  return out.sort((a, b) => a.km - b.km);
}

/** Screen position (y down) for a distance and bearing; `r` is the radius that `range` km maps to. */
export function polar(km: number, az: number, range: number, r: number): [number, number] {
  const d = (km / range) * r;
  const a = (az * Math.PI) / 180;
  return [Math.sin(a) * d, -Math.cos(a) * d];
}

/** Azimuthal outline of polygon rings around a centre, thinned to what is visible at this size. */
export function outlinePath(rings: [number, number][][], lat: number, lon: number, range: number, r: number, minStep = 1.4): string {
  let d = "";
  for (const ring of rings) {
    let pen = false;
    let px = Infinity;
    let py = Infinity;
    for (const [lo, la] of ring) {
      // Cheap reject before trigonometry: 1° of latitude ≈ 111 km.
      if (Math.abs(la - lat) * 111 > range * 1.25) {
        pen = false;
        continue;
      }
      const km = haversineKm(lat, lon, la, lo);
      if (km > range * 1.25) {
        pen = false;
        continue;
      }
      const [x, y] = polar(km, azimuthDeg(lat, lon, la, lo), range, r);
      if (pen && Math.hypot(x - px, y - py) < minStep) continue;
      d += `${pen ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
      pen = true;
      px = x;
      py = y;
    }
  }
  return d;
}

const DIRS = ["na północ", "na północny wschód", "na wschód", "na południowy wschód", "na południe", "na południowy zachód", "na zachód", "na północny zachód"];
export function directionPl(az: number): string {
  return DIRS[Math.round(norm(az) / 45) % 8];
}

// ---- 12 h strip ------------------------------------------------------------------------------------

export interface StripRow {
  id: string;
  peak: number;
  peakBin: number;
  bins: number[];
}

/** Maximum points per time bin and voivodeship; rows with the highest peak first. */
export function stripRows(series: Record<string, number[]>, n: number, binCount: number): StripRow[] {
  const per = Math.max(1, n / binCount);
  return Object.entries(series)
    .map(([id, arr]) => {
      const bins = Array.from({ length: binCount }, (_, b) => {
        let m = 0;
        for (let i = Math.floor(b * per); i < Math.min(n, Math.floor((b + 1) * per)); i++) m = Math.max(m, arr[i] || 0);
        return m;
      });
      const peak = Math.max(0, ...bins);
      return { id, peak, peakBin: Math.max(0, bins.indexOf(peak)), bins };
    })
    .sort((a, b) => b.peak - a.peak || a.id.localeCompare(b.id));
}
