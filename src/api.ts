import eventsFile from "./fixtures/events.json";
import signalsFile from "./fixtures/signals.json";
import sourcesFile from "./fixtures/sources.json";
import statusFile from "./fixtures/status.json";
import areasFile from "./fixtures/areas.json";
import type { AreaRef, AreaStatus, EventItem, HorizonPayload, Level, Signal, Source, StatusPayload } from "./model";
import { SOURCE_KIND } from "./model";
import { fixtureParam } from "./nav";
import { liveUrl, onceUrl } from "./net";
import { useStore } from "./store";
import type { AdsbContext, FeedRevs, FusionState, HistoryBundle, SeismicContext, StormContext } from "./types";

const eventsAll = (eventsFile as { events: EventItem[] }).events;
const signalsAll = (signalsFile as { signals: Signal[] }).signals;
const sourcesAll = (sourcesFile as { sources: Source[] }).sources;
const areasAll = (areasFile as { areas: AreaRef[] }).areas;
const statusAll = statusFile as StatusPayload & { area_status: AreaStatus[] };

export const SAMPLE_AREAS = areasAll;
export const SAMPLE_SOURCES = sourcesAll;

export type Scenario =
  | "alarm"
  | "obserwacja"
  | "ostrzezenie"
  | "odwolanie"
  | "cisza"
  | "stale"
  | "offline";

export function activeScenario(): Scenario | null {
  const v = fixtureParam();
  if (v === null) return null;
  if (v === "1" || v === "true" || v === "alarm") return "alarm";
  if (v === "obserwacja" || v === "ostrzezenie" || v === "odwolanie" || v === "cisza" || v === "stale" || v === "offline") {
    return v;
  }
  return "alarm";
}

function clone<T>(x: T): T {
  return JSON.parse(JSON.stringify(x)) as T;
}

export function fixtureHorizon(areaId: string | null, scenario: Scenario = "alarm"): HorizonPayload {
  const events = clone(eventsAll);
  const signals = clone(signalsAll);
  const sources = clone(sourcesAll);
  const areas = clone(areasAll);
  const area = areas.find((a) => a.id === areaId) ?? areas[0];

  let outEvents = events;
  let outSignals = signals.filter((s) => !s.event_id);
  let level: Level = "alarm";
  let since = "2026-09-20T05:37:04+02:00";
  let stale = false;
  let dataAsOf = "2026-09-20T05:41:00+02:00";
  let active = 1;

  if (scenario === "obserwacja") {
    outEvents = events.filter((e) => e.id === "2026-0920-016");
    outSignals = signals.filter((s) => !s.event_id);
    level = "obserwacja";
    since = "2026-09-20T04:52:00+02:00";
    dataAsOf = "2026-09-20T05:40:00+02:00";
  } else if (scenario === "ostrzezenie") {
    outEvents = events
      .filter((e) => e.id === "2026-0920-016")
      .map((e) => ({ ...e, level: "ostrzezenie" as const, confidence: "prawdopodobne" as const }));
    outSignals = signals.filter((s) => !s.event_id);
    level = "ostrzezenie";
    since = "2026-09-20T04:52:00+02:00";
  } else if (scenario === "odwolanie") {
    outEvents = events
      .filter((e) => e.id === "2026-0920-017")
      .map((e) => ({
        ...e,
        level: "odwolanie" as const,
        state: "cancelled" as const,
        cancelled_at: "2026-09-20T06:14:00+02:00",
        title: e.title,
      }));
    outSignals = signals.filter((s) => !s.event_id);
    level = "odwolanie";
    since = "2026-09-20T06:14:00+02:00";
  } else if (scenario === "cisza") {
    outEvents = [];
    outSignals = [];
    level = "cisza";
    since = dataAsOf;
    active = 0;
  } else if (scenario === "stale") {
    stale = true;
    dataAsOf = "2026-09-20T04:20:00+02:00";
    outEvents = events.filter((e) => e.id === "2026-0920-016");
    outSignals = signals.filter((s) => !s.event_id);
    level = "obserwacja";
    since = "2026-09-20T04:52:00+02:00";
  } else {
    // alarm — full sample. Below-horizon: items not fused, plus fused-only extras that mock shows (ADS-B 05:36, 14 reports)
    outEvents = events;
    const belowIds = new Set(["s-0920-033", "s-0920-032", "s-0920-030", "s-0920-020", "s-0920-040", "s-0920-043"]);
    outSignals = signals.filter((s) => belowIds.has(s.id) || !s.event_id);
    // app-02 shows only two below-horizon rows
    outSignals = signals.filter((s) => s.id === "s-0920-040" || s.id === "s-0920-043");
  }

  if (scenario === "obserwacja") {
    outSignals = signals.filter((s) => ["s-0920-033", "s-0920-032", "s-0920-030", "s-0920-020"].includes(s.id));
  }

  const srcOn = useStore.getState().sourceOn;
  const sourcesView = sources.map((src) => {
    if (src.id === "radio_ews") {
      const on = srcOn.radio_ews === true;
      return { ...src, enabled: on, health: on ? src.health : ("disabled" as const) };
    }
    if (src.id === "zgloszenia") {
      const on = srcOn.zgloszenia !== false;
      return { ...src, enabled: on, health: on ? src.health : ("disabled" as const) };
    }
    return src;
  });
  const counting = sourcesView.filter((src) => src.id !== "radio_ews" && src.enabled);
  const activeSources = counting.filter((src) => src.health === "fresh" || src.health === "stale").length;

  const status: AreaStatus = {
    area,
    level,
    since,
    active_events: outEvents.length || active,
    sources_active: activeSources || sourcesView.length,
    sources_total: sourcesView.length,
    data_as_of: dataAsOf,
    stale,
  };

  return { status, events: outEvents, signals: outSignals, sources: sourcesView, sample: true };
}

export function fixtureStatus(scenario: Scenario = "alarm"): StatusPayload {
  const h = fixtureHorizon(null, scenario);
  return {
    level_max: h.status.level,
    sources: h.sources,
    data_as_of: h.status.data_as_of,
    version: statusAll.version || "0.1",
    sample: true,
    area_status: [h.status],
  };
}

export function landingHeroHorizon(): HorizonPayload {
  // site-copy: sample state is obserwacja
  return fixtureHorizon("2401011", "obserwacja");
}

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(liveUrl(url));
  if (!r.ok) throw new Error(`${url} ${r.status}`);
  return r.json() as Promise<T>;
}

export async function fetchStatus(): Promise<StatusPayload> {
  const sc = activeScenario();
  if (sc) return fixtureStatus(sc === "offline" ? "alarm" : sc);
  const live = await getJson<StatusPayload>("/api/status");
  if (!live?.sources) throw new Error("status");
  return { ...live, sample: Boolean(live.sample) };
}

/** Live civic feed only. Empty events are valid cisza — never substitute fixtures. */
export async function fetchHorizon(areaId: string | null): Promise<HorizonPayload> {
  const sc = activeScenario();
  if (sc) return fixtureHorizon(areaId, sc === "offline" ? "alarm" : sc);
  const q = areaId ? `?area=${encodeURIComponent(areaId)}` : "";
  const live = await getJson<HorizonPayload>(`/api/horizon${q}`);
  if (!live?.status) throw new Error("horizon");
  return { ...live, sample: Boolean(live.sample) };
}

export async function fetchEvent(id: string): Promise<EventItem | null> {
  const sc = activeScenario();
  if (sc) {
    const h = fixtureHorizon(null, sc === "offline" ? "alarm" : sc);
    return h.events.find((e) => e.id === id) ?? eventsAll.find((e) => e.id === id) ?? null;
  }
  try {
    return await getJson<EventItem>(`/api/events/${encodeURIComponent(id)}`);
  } catch {
    return eventsAll.find((e) => e.id === id) ?? useStore.getState().horizon?.events.find((e) => e.id === id) ?? null;
  }
}

export async function fetchSourceItems(id: string): Promise<{ source: Source; items: Signal[] }> {
  const sources = clone(sourcesAll);
  const source = sources.find((s) => s.id === id) ?? sources[0];
  const items = clone(signalsAll)
    .filter((s) => s.source === id)
    .sort((a, b) => a.observed_at.localeCompare(b.observed_at))
    .slice(-20);
  const sc = activeScenario();
  if (sc) return { source, items };
  try {
    return await getJson(`/api/sources/${encodeURIComponent(id)}`);
  } catch {
    return { source, items };
  }
}

function leadingZeros(bytes: Uint8Array): number {
  let bits = 0;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b === 0) {
      bits += 8;
      continue;
    }
    bits += Math.clz32(b) - 24;
    break;
  }
  return bits;
}

async function solveBrowserPow(challenge: string, bits: number): Promise<string> {
  if (!bits || bits <= 0 || !globalThis.crypto?.subtle) return "0";
  const enc = new TextEncoder();
  for (let i = 0; ; i++) {
    const nonce = i.toString(36);
    const digest = await globalThis.crypto.subtle.digest("SHA-256", enc.encode(`${challenge}:${nonce}`));
    if (leadingZeros(new Uint8Array(digest)) >= bits) return nonce;
    if (i > 0 && i % 4096 === 0) await new Promise((r) => setTimeout(r, 0));
  }
}

interface ReportBody {
  kind: string;
  observed_at: string;
  location: { lat: number; lon: number; rounded_m: 500 };
  note: string;
  area_id?: string;
}
export interface ReportResult {
  id: string;
  withdraw_until?: string;
  storm_context?: StormContext;
  adsb_context?: AdsbContext;
  seismic_context?: SeismicContext;
  queued?: boolean;
}

/** The server answered and said no: sending the same report again will not help. */
export class ReportRejected extends Error {}

async function sendReport(body: ReportBody): Promise<ReportResult> {
  const base = root(useStore.getState().backendUrl || "");
  let pow: { challenge: string; nonce: string } | undefined;
  const chRes = await fetch(onceUrl(`${base}/api/reports/challenge`), { cache: "no-store" });
  if (chRes.ok) {
    const ch = (await chRes.json()) as { challenge: string; bits: number };
    if (ch?.challenge && ch.bits > 0) pow = { challenge: ch.challenge, nonce: await solveBrowserPow(ch.challenge, ch.bits) };
  }
  const r = await fetch(`${base}/api/reports`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(pow ? { ...body, pow } : body),
  });
  if (r.ok) return r.json();
  if (r.status === 400 || r.status === 413) {
    const msg = await r.json().then((d: { error?: string }) => d.error, () => undefined);
    throw new ReportRejected(msg || "serwer odrzucił zgłoszenie");
  }
  throw new Error(`report ${r.status}`);
}

const QUEUE_KEY = "zorya-report-queue";
type QueuedReport = ReportBody & { id: string };

function readQueue(): QueuedReport[] {
  try {
    const q = JSON.parse(localStorage.getItem(QUEUE_KEY) || "[]");
    return Array.isArray(q) ? q : [];
  } catch {
    return [];
  }
}
function writeQueue(q: QueuedReport[]) {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(q.slice(-30)));
  } catch {
    /* storage full or blocked */
  }
}

/** Sends the report, or keeps it on the device when there is no connection (see flushReportQueue). */
export async function postReport(body: ReportBody): Promise<ReportResult> {
  try {
    return await sendReport(body);
  } catch (err) {
    if (err instanceof ReportRejected) throw err;
    const id = `r-${Date.now().toString(36)}`;
    writeQueue([...readQueue(), { ...body, id }]);
    return { id, queued: true };
  }
}

/** Reports older than this say nothing about the current situation and are dropped instead of sent late. */
const QUEUE_MAX_AGE_MS = 2 * 3600_000;
let flushing = false;

/** Sends the reports saved while offline, oldest first; stops at the first network failure. */
export async function flushReportQueue(): Promise<void> {
  if (flushing || !readQueue().length) return;
  flushing = true;
  try {
    for (const { id, ...body } of readQueue()) {
      const drop = () => writeQueue(readQueue().filter((r) => r.id !== id));
      const known = useStore.getState().reports.find((r) => r.id === id);
      if (known?.state === "withdrawn" || !(Date.now() - Date.parse(body.observed_at) <= QUEUE_MAX_AGE_MS)) {
        useStore.getState().withdrawReport(id);
        drop();
        continue;
      }
      try {
        const res = await sendReport(body);
        useStore.getState().reportSent(id, { id: res.id, withdraw_until: res.withdraw_until });
        drop();
      } catch (err) {
        if (!(err instanceof ReportRejected)) return;
        useStore.getState().withdrawReport(id);
        drop();
      }
    }
  } finally {
    flushing = false;
  }
}

export async function deleteReport(id: string): Promise<void> {
  writeQueue(readQueue().filter((r) => r.id !== id));
  try {
    await fetch(`/api/reports/${encodeURIComponent(id)}`, { method: "DELETE" });
  } catch {
    /* local only */
  }
}

export function searchAreas(q: string): AreaRef[] {
  const n = q.trim().toLowerCase();
  const extra: AreaRef[] = [
    { id: "12", name: "małopolskie", kind: "wojewodztwo" },
    { id: "14", name: "mazowieckie", kind: "wojewodztwo" },
    { id: "24", name: "śląskie", kind: "wojewodztwo" },
    { id: "06", name: "lubelskie", kind: "wojewodztwo" },
    { id: "20", name: "podlaskie", kind: "wojewodztwo" },
    { id: "18", name: "podkarpackie", kind: "wojewodztwo" },
  ];
  const all = [...areasAll, ...extra];
  if (!n) return all;
  return all.filter((a) => a.name.toLowerCase().includes(n) || a.id.includes(n));
}

export function sourceChip(id: string): string {
  const map: Record<string, string> = {
    rcb: "RSO/RCB",
    neptun: "NEPTUN",
    ua: "alarmy UA",
    adsb: "ADS-B",
    media: "media",
    zgloszenia: "zgłoszenia",
  };
  return map[id] ?? id;
}

export function signalKindGroup(source: string): string {
  return SOURCE_KIND[source as keyof typeof SOURCE_KIND] ?? "osint";
}

export { eventsAll, signalsAll, sourcesAll, statusAll };

function root(backendUrl: string) {
  return backendUrl.replace(/\/$/, "");
}

export async function fetchState(backendUrl: string): Promise<FusionState> {
  const r = await fetch(liveUrl(`${root(backendUrl) || ""}/api/state`));
  if (!r.ok) throw new Error(`state ${r.status}`);
  return r.json();
}

export async function fetchHistory(backendUrl: string, hours = 12): Promise<HistoryBundle> {
  const r = await fetch(liveUrl(`${root(backendUrl) || ""}/api/history/bundle?hours=${hours}`, 60_000));
  if (!r.ok) throw new Error(`history ${r.status}`);
  return r.json();
}

export function isValidBackendUrl(backendUrl: string) {
  const base = root(backendUrl.trim());
  if (!base) return true;
  try {
    return /^https?:$/.test(new URL(base).protocol);
  } catch {
    return false;
  }
}

/** Same-origin (or configured backend) WebSocket for live fusion frames and side-feed revision tags. */
export function openStateSocket(
  backendUrl: string,
  onState: (s: FusionState) => void,
  onClose: () => void,
  onRevs?: (revs: FeedRevs) => void
) {
  const base = root(backendUrl);
  let url: string;
  if (base) {
    if (!isValidBackendUrl(base)) return null;
    const u = new URL(base);
    u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
    u.pathname = `${u.pathname.replace(/\/$/, "")}/api/ws`;
    url = u.toString();
  } else {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    url = `${proto}://${location.host}/api/ws`;
  }
  let ws: WebSocket;
  try {
    ws = new WebSocket(url);
  } catch {
    return null;
  }
  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === "state" && msg.state) onState(msg.state);
      else if (msg.type === "rev" && msg.revs && onRevs) onRevs(msg.revs as FeedRevs);
    } catch {
      /* ignore */
    }
  };
  ws.onclose = onClose;
  ws.onerror = () => ws.close();
  return ws;
}
