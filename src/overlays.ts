import { useEffect, useRef } from "react";
import { fmtDayTime } from "./format";
import { liveUrl } from "./net";
import { useStore } from "./store";
import type {
  AirspaceSnapshot,
  BalticSnapshot,
  BorderSnapshot,
  ContextSnapshot,
  EnvironmentSnapshot,
  GnssSnapshot,
  LocalAlert,
  LocalAlertsSnapshot,
  LocalCategory,
  NetOutagesSnapshot,
  Notam,
  NotamCategory,
  PseSnapshot,
  UaThreatsSnapshot,
} from "./types";

/**
 * Fetches `path` immediately when the server pushes a new WebSocket revision (`feedRevs[revKey]`),
 * with calm fallback polling (`ms` when offline, `2.5 * ms` when WS is live) while the tab is visible.
 */
function usePolled<T>(path: string, ms: number, apply: (data: T) => void, revKey?: string) {
  const rev = useStore((s) => (revKey ? s.feedRevs[revKey] : undefined));
  const lastRev = useRef<string | undefined>(undefined);
  const inflight = useRef(false);

  useEffect(() => {
    let stop = false;
    let t: ReturnType<typeof setTimeout> | undefined;
    const loadNow = async () => {
      if (stop || inflight.current || document.visibilityState !== "visible") return;
      inflight.current = true;
      try {
        const base = (useStore.getState().backendUrl || "").replace(/\/$/, "");
        const r = await fetch(liveUrl(`${base}${path}`));
        if (r.ok && !stop) apply((await r.json()) as T);
      } catch {
        /* keep the last snapshot (or Service Worker offline cache) */
      } finally {
        inflight.current = false;
      }
    };
    const tick = async () => {
      if (stop) return;
      await loadNow();
      const wsHealthy = !useStore.getState().offline && !!revKey;
      if (!stop) t = setTimeout(tick, wsHealthy ? Math.round(ms * 2.5) : ms);
    };
    void tick();
    const onVis = () => {
      if (document.visibilityState === "visible") {
        clearTimeout(t);
        void tick();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      stop = true;
      clearTimeout(t);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [path, ms, apply, revKey]);

  useEffect(() => {
    if (!rev || rev === lastRev.current) return;
    const isInitial = lastRev.current === undefined;
    lastRev.current = rev;
    if (isInitial) return; // initial mount already fetched above
    if (document.visibilityState !== "visible") return;
    const base = (useStore.getState().backendUrl || "").replace(/\/$/, "");
    fetch(liveUrl(`${base}${path}`))
      .then((r) => (r.ok ? (r.json() as Promise<T>) : null))
      .then((d) => {
        if (d) apply(d);
      })
      .catch(() => undefined);
  }, [rev, path, apply]);
}

const applyUa = (d: UaThreatsSnapshot) => useStore.getState().setUaThreats(d);
const applyLocal = (d: LocalAlertsSnapshot) => useStore.getState().setLocalAlerts(d);
const applyNet = (d: NetOutagesSnapshot) => useStore.getState().setNetOutages(d);
const applyGnss = (d: GnssSnapshot) => useStore.getState().setGnss(d);
const applyAirspace = (d: AirspaceSnapshot) => useStore.getState().setAirspace(d);
const applyPse = (d: PseSnapshot) => useStore.getState().setPse(d);
const applyBaltic = (d: BalticSnapshot) => useStore.getState().setBaltic(d);
const applyEnv = (d: EnvironmentSnapshot) => useStore.getState().setEnvironment(d);
const applyBorder = (d: BorderSnapshot) => useStore.getState().setBorder(d);

const applyContext = (d: ContextSnapshot) => useStore.getState().setContext(d);

/** Map & resilience side feeds: driven by WebSocket revisions with fallback timer. */
export function useMapFeeds() {
  usePolled("/api/ua-threats", 30_000, applyUa, "ua");
  usePolled("/api/local-alerts", 120_000, applyLocal, "local");
  usePolled("/api/airspace", 300_000, applyAirspace, "airspace");
  usePolled("/api/net-outages", 300_000, applyNet, "net");
  usePolled("/api/gnss", 120_000, applyGnss, "gnss");
  usePolled("/api/pse", 300_000, applyPse, "pse");
  usePolled("/api/baltic", 300_000, applyBaltic, "baltic");
  usePolled("/api/environment", 300_000, applyEnv, "env");
  usePolled("/api/border", 120_000, applyBorder, "border");
  usePolled("/api/context", 600_000, applyContext, "context");
}

// ---- local alerts ----------------------------------------------------------------------------

export const LOCAL_META: Record<LocalCategory, { label: string; short: string; color: string; icon: string }> = {
  power: { label: "Prąd", short: "prąd", color: "#F2C14E", icon: "loc-power" },
  water: { label: "Woda", short: "woda", color: "#4FA3E0", icon: "loc-water" },
  gas: { label: "Gaz", short: "gaz", color: "#F0783A", icon: "loc-gas" },
  exercise: { label: "Ćwiczenia", short: "ćwiczenia", color: "#B48CF0", icon: "loc-exercise" },
  meteo: { label: "Pogoda (IMGW)", short: "pogoda", color: "#7DD3FC", icon: "loc-meteo" },
  hydro: { label: "Hydro (IMGW)", short: "hydro", color: "#2E7BD6", icon: "loc-hydro" },
};
export const LOCAL_ORDER: LocalCategory[] = ["power", "water", "gas", "exercise", "meteo", "hydro"];

export function localKindLabel(a: Pick<LocalAlert, "kind" | "category" | "level">): string {
  if (a.kind === "exercise") return "zapowiedź";
  if (a.kind === "warning") {
    if (a.level === -1) return "ostrzeżenie o suszy";
    return a.level && a.level > 0 ? `ostrzeżenie ${a.level}. stopnia` : "ostrzeżenie";
  }
  return a.kind === "planned" ? "planowane wyłączenie" : "awaria";
}

export function localStateLabel(a: Pick<LocalAlert, "state">): string {
  return a.state === "active" ? "trwa" : a.state === "upcoming" ? "zaplanowane" : "zakończone";
}

/** Items the map and lists show: not ended, category switched on. */
export function visibleLocal(snap: LocalAlertsSnapshot | null, cats: Record<LocalCategory, boolean>): LocalAlert[] {
  return (snap?.items ?? []).filter((a) => a.state !== "ended" && a.categories.some((c) => cats[c]));
}

/** "15.10, 08:00 – 14:00" style window; a default window says only when it was published. */
export function localWindow(a: LocalAlert): string {
  if (a.window === "default") return `komunikat z ${fmtDayTime(a.published_at)}`;
  const s = fmtDayTime(a.starts_at);
  if (a.until_cancelled) return `od ${s} do odwołania`;
  const e = fmtDayTime(a.ends_at);
  return s === e ? s : `${s} – ${e}`;
}

// ---- NOTAM -----------------------------------------------------------------------------------

export const NOTAM_META: Record<NotamCategory, { label: string; color: string }> = {
  prohibited: { label: "zakazana (P)", color: "#FF3B30" },
  restricted: { label: "ograniczona (R)", color: "#FF5A4E" },
  danger: { label: "niebezpieczna (D)", color: "#F0783A" },
  temporary: { label: "czasowo ograniczona", color: "#FF2D7A" },
  reserved: { label: "rezerwacja (TSA/TRA)", color: "#E0A100" },
  military: { label: "działania wojskowe", color: "#E0A100" },
  exercise: { label: "ćwiczenia", color: "#B48CF0" },
  firing: { label: "strzelania", color: "#FF8A3D" },
  uas: { label: "drony (BSP)", color: "#3FD0E0" },
  parachute: { label: "skoki spadochronowe", color: "#9AA8B8" },
  display: { label: "pokazy lotnicze", color: "#9AA8B8" },
  warning: { label: "ostrzeżenie", color: "#9AA8B8" },
  gnss: { label: "zakłócenia GNSS", color: "#7DD3FC" },
  airspace: { label: "organizacja przestrzeni", color: "#9AA8B8" },
  other: { label: "inne", color: "#9AA8B8" },
};

export function notamWindow(n: Pick<Notam, "from" | "to" | "permanent" | "estimated">): string {
  const s = n.from ? fmtDayTime(n.from) : "?";
  const e = n.permanent ? "bezterminowo" : n.to ? `${fmtDayTime(n.to)}${n.estimated ? " (szac.)" : ""}` : "?";
  return `${s} – ${e}`;
}

export function notamLimits(n: Pick<Notam, "lower" | "upper">): string {
  if (!n.lower && !n.upper) return "";
  return `${n.lower ?? "?"} – ${n.upper ?? "?"}`;
}

export function geometrySourceLabel(src: Notam["geometry_source"]): string {
  if (src === "text") return "obszar z treści NOTAM";
  if (src === "circle") return "okrąg z treści NOTAM";
  if (src === "qline") return "okrąg z linii Q — przybliżenie";
  if (src === "aup") return "granice strefy z mapy PAŻP (AUP/UUP)";
  return "bez geometrii (tylko lista)";
}

// ---- internet outages + GNSS interference --------------------------------------------------------

export const NET_COLORS = ["#9AA8B8", "#F2C14E", "#F0783A", "#FF3B30"];
export const NET_LEVEL_PL = ["brak", "drobne", "wyraźne", "poważne"];
export const GNSS_COLORS = { low: "#F2C14E", high: "#FF3B30", live: "#3FD0E0" };
export const IODA_URL = "https://ioda.inetintel.cc.gatech.edu/";
export const GPSJAM_URL = "https://gpsjam.org/";
