import { useEffect, useRef, useState } from "react";
import maplibregl, { type Map as MLMap, type GeoJSONSource } from "maplibre-gl";
import { CAMERA, COLORS } from "../config";
import { azimuthDeg, circlePoly, destPoint, haversineKm, prefersReducedMotion } from "../lib";
import { iconForType, registerMapIcons } from "./icons";
import { uaDead, uaDrawn, uaFreshness, uaIcon, uaType } from "../mapaua";
import { UA_COLORS } from "./icons";
import { inUkraine, nearUkraine, onUaAreaReady, useUaAreaReady } from "./uaArea";
import { uaThreatLayers } from "./uaLayers";
import { GNSS_COLORS, LOCAL_META, LOCAL_ORDER, NET_COLORS, NET_LEVEL_PL, NOTAM_META, visibleLocal } from "../overlays";
import { loadAdmin, loadGminy, powiatLevels as decodePowiaty, wojInView, type AdminLayers } from "../admin";
import { openGmina } from "../place";
import { useStore } from "../store";
import type { FusionState, LocalCategory, VoivodeshipState } from "../types";
import type { Feature, FeatureCollection } from "geojson";

function hatch(color: string) {
  const c = document.createElement("canvas");
  c.width = 16;
  c.height = 16;
  const g = c.getContext("2d")!;
  g.strokeStyle = color;
  g.lineWidth = 1.2;
  g.beginPath();
  g.moveTo(-2, 10);
  g.lineTo(10, -2);
  g.moveTo(6, 18);
  g.lineTo(18, 6);
  g.stroke();
  return g.getImageData(0, 0, 16, 16);
}

/** 16-segment camera field-of-view sector cone for clicked public webcams. */
function cameraFovFeature(lon: number, lat: number, azimuthDeg: number, radiusKm = 4.5, spreadDeg = 60): Feature {
  const half = spreadDeg / 2;
  const steps = 16;
  const ring: [number, number][] = [[lon, lat]];
  for (let i = 0; i <= steps; i++) {
    const a = (azimuthDeg - half + (spreadDeg * i) / steps + 360) % 360;
    ring.push(destPoint(lon, lat, radiusKm, a));
  }
  ring.push([lon, lat]);
  return {
    type: "Feature",
    properties: {},
    geometry: { type: "Polygon", coordinates: [ring] },
  };
}

/** 20-minute forward heading uncertainty cone (sector polygon) so users can see at a glance where an object is heading. */
function courseConePoly(lon: number, lat: number, uncKm: number, courseDeg: number, speedKmh: number | null): number[][][] {
  const v = speedKmh && speedKmh > 30 ? speedKmh : 185;
  const reachKm = Math.min(130, Math.max(22, (v * 20) / 60 + Math.min(25, uncKm)));
  const halfAngle = 18;
  const steps = 10;
  const startLeft = destPoint(lon, lat, Math.max(2, uncKm * 0.35), (courseDeg - 90 + 360) % 360);
  const startRight = destPoint(lon, lat, Math.max(2, uncKm * 0.35), (courseDeg + 90) % 360);
  const ring: [number, number][] = [startLeft];
  for (let i = 0; i <= steps; i++) {
    const a = courseDeg - halfAngle + (2 * halfAngle * i) / steps;
    ring.push(destPoint(lon, lat, reachKm, (a + 360) % 360));
  }
  ring.push(startRight, startLeft);
  return [ring];
}

const OFFLINE_FALLBACK_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  name: "Zorya Offline Contour",
  sources: {},
  layers: [{ id: "background", type: "background", paint: { "background-color": "#0b0f17" } }],
};

function voivPaint(state: FusionState | null, hist: Record<string, number> | null) {
  const map = new Map<string, VoivodeshipState>();
  if (state) for (const v of state.voivodeships) map.set(v.id, v);
  return (id: string) => {
    if (hist && hist[id] != null) {
      const p = hist[id];
      const paint = p >= 4 ? "priority" : p >= 2 ? "watch" : "info";
      return { paint, points: p };
    }
    const v = map.get(id);
    return { paint: v?.paint ?? "info", points: v?.points ?? 0 };
  };
}

export function MapCanvas() {
  const ref = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MLMap | null>(null);
  const ready = useRef(false);
  const hasFresh = useRef(false);

  const state = useStore((s) => s.state);
  const hover = useStore((s) => s.hoverVoiv);
  const selected = useStore((s) => s.selectedVoiv);
  const selectedObj = useStore((s) => s.selectedObj);
  const objTrack = useStore((s) => s.objTrack);
  const uaThreats = useStore((s) => s.uaThreats);
  const uaAreaReady = useUaAreaReady();
  const [, crash] = useState(null);
  const [mapReadyTick, setMapReadyTick] = useState(0);
  const [adminTick, setAdminTick] = useState(0);
  const adminRef = useRef<AdminLayers | null>(null);
  /** Gmina features loaded so far, per voivodeship. */
  const gminyRef = useRef(new Map<string, Feature[]>());
  const uaMissilesOn = useStore((s) => s.uaMissilesOn);
  const uaBombsOn = useStore((s) => s.uaBombsOn);
  const uaDronesOn = useStore((s) => s.uaDronesOn);
  const selectedUa = useStore((s) => s.selectedUa);
  const labelDensity = useStore((s) => s.labelDensity);
  const preset = useStore((s) => s.cameraPreset);
  const nonce = useStore((s) => s.cameraNonce);
  const lang = useStore((s) => s.lang);
  const airspace = useStore((s) => s.airspace);
  const notamOn = useStore((s) => s.notamOn);
  const netOutages = useStore((s) => s.netOutages);
  const gnss = useStore((s) => s.gnss);
  const netOn = useStore((s) => s.netOn);
  const gnssOn = useStore((s) => s.gnssOn);
  const baltic = useStore((s) => s.baltic);
  const balticOn = useStore((s) => s.balticOn);
  const border = useStore((s) => s.border);
  const camerasOn = useStore((s) => s.camerasOn);
  const camKinds = useStore((s) => s.camKinds);
  const borderOn = useStore((s) => s.borderOn);
  const showCivAdsb = useStore((s) => s.showCivAdsb);
  const showMilAdsb = useStore((s) => s.showMilAdsb);
  const showTracks = useStore((s) => s.showTracks);
  const showNeptun = useStore((s) => s.showNeptun);
  const showUaAlerts = useStore((s) => s.showUaAlerts);
  const historyMode = useStore((s) => s.historyMode);
  const history = useStore((s) => s.history);
  const historyIdx = useStore((s) => s.historyIdx);
  const watchGminy = useStore((s) => s.watchGminy);
  const zonesOn = useStore((s) => s.zonesOn);
  const selectedNotams = useStore((s) => s.selectedNotams);
  const localAlerts = useStore((s) => s.localAlerts);
  const localOn = useStore((s) => s.localOn);
  const localCats = useStore((s) => s.localCats);
  const focus = useStore((s) => s.focus);
  const selectedGmina = useStore((s) => s.selectedGmina);
  const searchPin = useStore((s) => s.searchPin);

  useEffect(() => {
    if (!ref.current || mapRef.current) return;
    let map: MLMap;
    try {
      map = new maplibregl.Map({
        container: ref.current,
        style: "https://tiles.openfreemap.org/styles/dark",
        bounds: CAMERA.defaultBounds,
        fitBoundsOptions: { padding: CAMERA.padding, pitch: 0, bearing: 0 },
        minZoom: CAMERA.minZoom,
        maxZoom: CAMERA.maxZoom,
        maxBounds: CAMERA.maxBounds,
        attributionControl: false,
        fadeDuration: prefersReducedMotion() ? 0 : 180,
        pitchWithRotate: false,
        dragRotate: false,
        renderWorldCopies: false,
      });
    } catch (err) {
      console.error("Zorya map init", err);
      // Thrown during render, so MapErrorBoundary switches to the text mode instead of leaving a black screen.
      crash(() => {
        throw err instanceof Error ? err : new Error("WebGL niedostępny");
      });
      return;
    }
    mapRef.current = map;
    let offlineFallbackUsed = false;
    const styleWatchdog = window.setTimeout(() => {
      if (!ready.current && !offlineFallbackUsed) {
        offlineFallbackUsed = true;
        map.setStyle(OFFLINE_FALLBACK_STYLE);
      }
    }, 4500);
    map.once("remove", () => window.clearTimeout(styleWatchdog));
    map.on("error", (e) => {
      console.error("Zorya map", e.error || e);
      if (!ready.current && !offlineFallbackUsed && !navigator.onLine) {
        offlineFallbackUsed = true;
        map.setStyle(OFFLINE_FALLBACK_STYLE);
      }
    });
    // The canvas can be created before the layout settles (fonts, panels): keep it sized to its box,
    // otherwise the map stays black until something else forces a resize.
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(() => map.resize());
      ro.observe(ref.current);
      map.once("remove", () => ro.disconnect());
    }
    for (const ms of [300, 1500]) setTimeout(() => map.resize(), ms);
    // Map licences are always visible in MapFooter, so the built-in attribution box is not added.
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");
    map.addControl(new FitAllControl(), "bottom-right");

    map.on("load", () => {
      // Settings may have been restored from storage (or changed) before the style loaded; the
      // effects that sync them skip while !ready, so the layers below start from the store.
      const initial = useStore.getState();
      registerMapIcons(map);
      // Safety net: if a style reload ever drops our images, re-register them instead of rendering nothing.
      map.on("styleimagemissing", (e: { id: string }) => {
        if (/^(mua|obj|loc)-/.test(e.id) && !map.hasImage("mua-drone")) registerMapIcons(map);
      });
      if (map.getLayer("place_state")) {
        map.setLayoutProperty("place_state", "visibility", "none");
      }
      map.resize();
      if (!map.hasImage("hatch-amber")) map.addImage("hatch-amber", hatch("rgba(224,161,0,0.85)"));
      if (!map.hasImage("hatch-gray")) map.addImage("hatch-gray", hatch("rgba(154,168,184,0.7)"));

      map.addSource("ua", { type: "geojson", data: "/geo/ua-oblasts.geojson", promoteId: "id" });
      map.addSource("pl", { type: "geojson", data: "/geo/pl-voivodeships.geojson", promoteId: "id" });
      map.addSource("objects", { type: "geojson", data: emptyFc() });
      map.addSource("unc", { type: "geojson", data: emptyFc() });
      map.addSource("cones", { type: "geojson", data: emptyFc() });
      map.addSource("baltic", { type: "geojson", data: emptyFc() });
      map.addSource("baltic-ais", { type: "geojson", data: emptyFc() });
      map.addSource("tracks", { type: "geojson", data: emptyFc() });
      map.addSource("track-hl", { type: "geojson", data: emptyFc() });
      map.addSource("mua", { type: "geojson", data: emptyFc() });
      map.addSource("mua-lines", { type: "geojson", data: emptyFc() });
      map.addSource("adsb", { type: "geojson", data: emptyFc() });
      map.addSource("zones", { type: "geojson", data: emptyFc() });
      map.addSource("aszones", { type: "geojson", data: emptyFc() });
      map.addSource("notam", { type: "geojson", data: emptyFc() });
      map.addSource("notam-pts", { type: "geojson", data: emptyFc() });
      map.addSource("local", { type: "geojson", data: emptyFc() });
      map.addSource("gnss", { type: "geojson", data: emptyFc() });
      map.addSource("net", { type: "geojson", data: emptyFc() });
      // Alerts with an exact place or a gmina/powiat (outage points, named gminy), clustered when zoomed out.
      map.addSource("local-pts", { type: "geojson", data: emptyFc(), cluster: true, clusterRadius: 36, clusterMaxZoom: 11 });
      map.addSource("powiaty", { type: "geojson", data: emptyFc(), promoteId: "id" });
      map.addSource("gminy", { type: "geojson", data: emptyFc(), promoteId: "id" });
      map.addSource("search-pin", { type: "geojson", data: emptyFc() });
      map.addSource("cam-fov", { type: "geojson", data: emptyFc() });
      map.addSource("cameras", {
        type: "geojson",
        data: emptyFc(),
        cluster: true,
        clusterRadius: 42,
        clusterMaxZoom: 10,
      });
      map.addSource("border-buffer", { type: "geojson", data: emptyFc() });
      map.addSource("border-crossings", { type: "geojson", data: emptyFc() });

      map.addLayer({
        id: "ua-fill",
        type: "fill",
        source: "ua",
        paint: {
          "fill-color": [
            "case",
            ["boolean", ["feature-state", "alert"], false],
            COLORS.uaAlert,
            COLORS.uaRest,
          ],
          "fill-opacity": [
            "case",
            ["boolean", ["feature-state", "alert"], false],
            0.16,
            0.55,
          ],
        },
      });
      map.addLayer({
        id: "ua-line",
        type: "line",
        source: "ua",
        paint: {
          "line-color": [
            "case",
            ["boolean", ["feature-state", "alert"], false],
            COLORS.crimson,
            "#2A1C38",
          ],
          "line-width": ["case", ["boolean", ["feature-state", "alert"], false], 1.8, 0.6],
        },
      });
      map.addLayer({
        id: "ua-label",
        type: "symbol",
        source: "ua",
        minzoom: 6,
        layout: {
          "text-field": ["get", initial.lang === "en" ? "name_en" : "name_pl"],
          "text-font": ["Noto Sans Regular"],
          "text-size": 11,
          "text-padding": 8,
        },
        paint: {
          "text-color": "#C9B8D8",
          "text-halo-color": "#070B12",
          "text-halo-width": 1.3,
        },
      });

      map.addLayer({
        id: "pl-fill",
        type: "fill",
        source: "pl",
        paint: {
          // Above POWIAT_ZOOM the powiaty carry the colour — but only once they are painted ("pp"); until then (or if
          // the boundaries or powiat levels never arrive) the voivodeship keeps its level colour.
          "fill-color": ["step", ["zoom"], LEVEL_COLOR, POWIAT_ZOOM, ["case", ["boolean", ["feature-state", "pp"], false], COLORS.navy, LEVEL_COLOR]],
          "fill-opacity": [
            "interpolate",
            ["linear"],
            ["zoom"],
            POWIAT_ZOOM - 0.4,
            [
              "case",
              ["boolean", ["feature-state", "hover"], false],
              0.72,
              ["match", ["coalesce", ["feature-state", "paint"], "info"], "priority", 0.45, "watch", 0.35, "transfer", 0.2, 0.42],
            ],
            // Powiaty carry the level colour from here (when painted); the voivodeship keeps only the dark base.
            POWIAT_ZOOM,
            [
              "case",
              ["boolean", ["feature-state", "pp"], false],
              ["case", ["boolean", ["feature-state", "hover"], false], 0.5, 0.42],
              [
                "case",
                ["boolean", ["feature-state", "hover"], false],
                0.72,
                ["match", ["coalesce", ["feature-state", "paint"], "info"], "priority", 0.45, "watch", 0.35, "transfer", 0.2, 0.42],
              ],
            ],
          ],
        },
      });
      // Powiaty: coloured by their own level from POWIAT_ZOOM; below it the voivodeship fill carries the colour.
      map.addLayer({
        id: "pow-fill",
        type: "fill",
        source: "powiaty",
        paint: {
          "fill-color": LEVEL_COLOR,
          "fill-opacity": [
            "interpolate",
            ["linear"],
            ["zoom"],
            POWIAT_ZOOM - 0.4,
            0,
            POWIAT_ZOOM,
            ["match", ["coalesce", ["feature-state", "paint"], "info"], "priority", 0.45, "watch", 0.35, "transfer", 0.2, 0],
          ],
        },
      });
      map.addLayer({
        id: "pow-line",
        type: "line",
        source: "powiaty",
        minzoom: POWIAT_ZOOM - 0.5,
        paint: {
          "line-color": ["case", ["boolean", ["feature-state", "selected"], false], "#E8EEF7", "#4A5A70"],
          "line-width": [
            "interpolate",
            ["linear"],
            ["zoom"],
            5.5,
            ["case", ["boolean", ["feature-state", "selected"], false], 1.8, 0.4],
            8,
            ["case", ["boolean", ["feature-state", "selected"], false], 2.2, 1],
          ],
          "line-opacity": ["case", ["boolean", ["feature-state", "selected"], false], 0.9, 0.7],
        },
      });
      // Gminy: outlines and a (nearly) invisible fill for taps, from GMINA_ZOOM; the chosen one is highlighted.
      map.addLayer({
        id: "gminy-fill",
        type: "fill",
        source: "gminy",
        minzoom: GMINA_ZOOM - 0.3,
        paint: {
          "fill-color": "#E8EEF7",
          "fill-opacity": ["case", ["boolean", ["feature-state", "selected"], false], 0.16, 0.01],
        },
      });
      map.addLayer({
        id: "gminy-line",
        type: "line",
        source: "gminy",
        minzoom: GMINA_ZOOM - 0.3,
        paint: {
          "line-color": ["case", ["boolean", ["feature-state", "selected"], false], "#FFFFFF", "#8796AB"],
          "line-width": [
            "interpolate",
            ["linear"],
            ["zoom"],
            7,
            ["case", ["boolean", ["feature-state", "selected"], false], 2.6, 0.3],
            10,
            ["case", ["boolean", ["feature-state", "selected"], false], 3, 0.9],
          ],
          "line-opacity": ["case", ["boolean", ["feature-state", "selected"], false], 1, 0.55],
        },
      });
      map.addLayer({
        id: "pl-line",
        type: "line",
        source: "pl",
        paint: {
          "line-color": [
            "case",
            ["boolean", ["feature-state", "selected"], false],
            "#FFFFFF",
            [
              "match",
              ["coalesce", ["feature-state", "paint"], "info"],
              "priority",
              COLORS.crimson,
              "watch",
              COLORS.amber,
              "transfer",
              COLORS.olive,
              COLORS.border,
            ],
          ],
          "line-width": [
            "case",
            ["boolean", ["feature-state", "selected"], false],
            2.2,
            ["match", ["coalesce", ["feature-state", "paint"], "info"], "priority", 2.2, "watch", 2, 1],
          ],
        },
      });
      map.addLayer({
        id: "pl-label",
        type: "symbol",
        source: "pl",
        layout: {
          "text-field": ["get", "name"],
          "text-font": ["Noto Sans Regular"],
          "text-size": labelSize(initial.labelDensity),
          "text-padding": 4,
        },
        paint: {
          "text-color": COLORS.text,
          "text-halo-color": "#070B12",
          "text-halo-width": 1.4,
        },
      });

      map.addLayer({
        id: "zones-fill",
        type: "fill",
        source: "zones",
        layout: { visibility: "none" },
        paint: {
          "fill-color": ["match", ["get", "kind"], "score", "#E0A100", "#9AA8B8"],
          "fill-opacity": 0.22,
        },
      });
      map.addLayer({
        id: "zones-line",
        type: "line",
        source: "zones",
        layout: { visibility: "none" },
        paint: {
          "line-color": ["match", ["get", "kind"], "score", COLORS.amber, "#9AA8B8"],
          "line-width": 1.2,
        },
      });

      // GNSS interference hexes (gpsjam daily: yellow/red fill; live ADS-B: cyan outline on top).
      map.addLayer({
        id: "gnss-fill",
        type: "fill",
        source: "gnss",
        filter: ["==", ["get", "source"], "daily"],
        layout: { visibility: initial.gnssOn ? "visible" : "none" },
        paint: {
          "fill-color": ["case", [">=", ["get", "level"], 2], GNSS_COLORS.high, GNSS_COLORS.low],
          "fill-opacity": ["case", [">=", ["get", "level"], 2], 0.32, 0.16],
          "fill-outline-color": "rgba(0,0,0,0)",
        },
      });
      map.addLayer({
        id: "gnss-live",
        type: "line",
        source: "gnss",
        filter: ["==", ["get", "source"], "live"],
        layout: { visibility: initial.gnssOn ? "visible" : "none" },
        paint: { "line-color": GNSS_COLORS.live, "line-width": ["case", [">=", ["get", "level"], 2], 2.4, 1.2] },
      });
      map.addLayer({
        id: "gnss-live-fill",
        type: "fill",
        source: "gnss",
        filter: ["==", ["get", "source"], "live"],
        layout: { visibility: initial.gnssOn ? "visible" : "none" },
        paint: { "fill-color": GNSS_COLORS.live, "fill-opacity": 0.12 },
      });
      // Internet outages (IODA): circles at country / region centroid, pulsing ring when active.
      map.addLayer({
        id: "net-ring",
        type: "circle",
        source: "net",
        filter: ["==", ["get", "active"], true],
        layout: { visibility: initial.netOn ? "visible" : "none" },
        paint: {
          "circle-radius": ["+", 10, ["*", 4, ["get", "severity"]]],
          "circle-color": "rgba(0,0,0,0)",
          "circle-stroke-color": ["get", "color"],
          "circle-stroke-width": 2,
          "circle-stroke-opacity": 0.8,
        },
      });
      map.addLayer({
        id: "net-pts",
        type: "circle",
        source: "net",
        layout: { visibility: initial.netOn ? "visible" : "none" },
        paint: {
          "circle-radius": ["+", 4, ["*", 2.5, ["get", "severity"]]],
          "circle-color": ["get", "color"],
          "circle-opacity": ["case", ["to-boolean", ["get", "active"]], 0.95, 0.55],
          "circle-stroke-color": "#070B12",
          "circle-stroke-width": 1,
        },
      });
      map.addLayer({
        id: "net-label",
        type: "symbol",
        source: "net",
        minzoom: 5,
        layout: {
          visibility: initial.netOn ? "visible" : "none",
          "text-field": ["get", "label"],
          "text-font": ["Noto Sans Regular"],
          "text-size": 10,
          "text-offset": [0, 1.4],
          "text-optional": true,
        },
        paint: { "text-color": ["get", "color"], "text-halo-color": "#070B12", "text-halo-width": 1.3 },
      });
      const popup = new maplibregl.Popup({ closeButton: true, maxWidth: "300px", className: "zx-popup" });
      const esc = (x: unknown) => String(x ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
      const fmtT = (ms: number) => new Date(ms).toLocaleString("pl-PL", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
      map.on("click", "net-pts", (e) => {
        const f = e.features?.[0];
        if (!f) return;
        const it = (useStore.getState().netOutages?.items ?? []).find((x) => x.id === f.properties?.id);
        if (!it) return;
        const al = it.alerts.slice(0, 4).map((a) =>
          `<li>${esc(fmtT(a.time))}: ${esc(a.source_pl)} ${a.level === "critical" ? "spadek" : "ostrzeżenie"}${a.value != null && a.expected ? ` (${a.value} z ${a.expected}, ${Math.round((a.value / a.expected) * 100)}%)` : ""}</li>`).join("");
        popup
          .setLngLat([it.lon, it.lat])
          .setHTML(`<b>Internet — ${esc(it.name)}</b><br>${it.active ? "<b>Trwa zakłócenie</b> (alert w ostatnich 3 h)" : "Zakłócenie w ostatnich 24 h"}<br>Skala: ${esc(NET_LEVEL_PL[it.severity] ?? "?")}${it.events ? ` · zdarzeń: ${it.events}` : ""}<br>Sygnały: ${esc(it.sources_pl.join(", ") || "—")}${al ? `<ul>${al}</ul>` : ""}<small>Źródło: <a href="https://ioda.inetintel.cc.gatech.edu/" target="_blank" rel="noopener">IODA (Georgia Tech)</a></small>`)
          .addTo(map);
      });
      for (const id of ["gnss-fill", "gnss-live-fill"]) {
        map.on("click", id, (e) => {
          const f = e.features?.[0];
          const p = f?.properties;
          if (!p) return;
          const live = p.source === "live";
          const spoofHtml = p.spoofing
            ? `<b style="color:#d8b4fe">Podejrzenie aktywnego spoofingu GPS</b> (${esc(p.spoof_count)} samolotów z rozjazdem wys. baro/GNSS lub skokiem pozycji)<br>`
            : "";
          popup
            .setLngLat(e.lngLat)
            .setHTML(`<b>Zakłócenia GNSS ${live ? "(na żywo)" : `(${esc(p.date)})`}</b><br>${spoofHtml}${esc(p.pct)}% samolotów z obniżoną jakością pozycji (${esc(p.bad)} z ${esc(p.total)})<br>Poziom: ${Number(p.level) >= 2 ? "wysoki (&gt;10%)" : "niski (2–10%)"}<br><small>${live ? "Ostatnie 45 min, ADS-B: adsb.lol (ODbL) / adsb.fi" : 'Dane dobowe: <a href="https://gpsjam.org/" target="_blank" rel="noopener">gpsjam.org</a> (ADS-B Exchange)'}.</small>`)
            .addTo(map);
        });
      }
      map.addLayer({
        id: "gnss-spoof-line",
        type: "line",
        source: "gnss",
        filter: ["==", ["get", "spoofing"], true],
        layout: { visibility: initial.gnssOn ? "visible" : "none" },
        paint: { "line-color": "#C084FC", "line-width": 2.4, "line-opacity": 0.95 },
      });
      map.addLayer({
        id: "baltic-fill",
        type: "fill",
        source: "baltic",
        filter: ["==", ["geometry-type"], "Polygon"],
        layout: { visibility: initial.balticOn ? "visible" : "none" },
        paint: { "fill-color": ["get", "color"], "fill-opacity": 0.16 },
      });
      map.addLayer({
        id: "baltic-line",
        type: "line",
        source: "baltic",
        filter: ["!=", ["geometry-type"], "Point"],
        layout: { visibility: initial.balticOn ? "visible" : "none" },
        paint: { "line-color": ["get", "color"], "line-width": 2, "line-dasharray": [3, 2], "line-opacity": 0.9 },
      });
      map.addLayer({
        id: "baltic-pts",
        type: "circle",
        source: "baltic",
        filter: ["==", ["geometry-type"], "Point"],
        layout: { visibility: initial.balticOn ? "visible" : "none" },
        paint: {
          "circle-radius": 6,
          "circle-color": ["get", "color"],
          "circle-stroke-color": "#070B12",
          "circle-stroke-width": 1.5,
        },
      });
      map.addLayer({
        id: "baltic-ais-pts",
        type: "circle",
        source: "baltic-ais",
        layout: { visibility: initial.balticOn ? "visible" : "none" },
        paint: {
          "circle-radius": ["case", ["==", ["get", "anomaly"], true], 6.5, 4],
          "circle-color": ["case", ["==", ["get", "anomaly"], true], "#F0A35A", "#38BDF8"],
          "circle-stroke-color": ["case", ["==", ["get", "anomaly"], true], "#FF5A4E", "#070B12"],
          "circle-stroke-width": ["case", ["==", ["get", "anomaly"], true], 2, 1],
        },
      });
      map.on("click", "baltic-ais-pts", (e) => {
        const p = e.features?.[0]?.properties;
        if (!p) return;
        const speed = p.sog_kn != null && p.sog_kn !== "" ? `${p.sog_kn} w.` : "—";
        const anom = p.anomaly_note_pl ? `<div style="color:#F0A35A;font-weight:600;margin-top:4px">${esc(p.anomaly_note_pl)}</div>` : "";
        popup
          .setLngLat(e.lngLat)
          .setHTML(`<b>${esc(p.name)}</b> <small>(MMSI ${esc(p.mmsi)})</small><br><small>Prędkość: ${esc(speed)} · Kurs: ${esc(p.cog_deg ?? "—")}°</small>${anom}`)
          .addTo(map);
      });
      for (const id of ["baltic-fill", "baltic-pts"]) {
        map.on("click", id, (e) => {
          const p = e.features?.[0]?.properties;
          if (!p) return;
          popup
            .setLngLat(e.lngLat)
            .setHTML(`<b>${esc(p.label_pl)} — Bałtyk</b><br>${esc(p.title)}<br><small>${esc(p.summary)}</small><br><small>Źródło: <a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.source)}</a></small>`)
            .addTo(map);
        });
      }
      for (const id of ["net-pts", "gnss-fill", "gnss-live-fill", "baltic-fill", "baltic-pts", "baltic-ais-pts"]) {
        map.on("mouseenter", id, () => (map.getCanvas().style.cursor = "pointer"));
        map.on("mouseleave", id, () => (map.getCanvas().style.cursor = ""));
      }

      // Permanent P/R/D/TSA/TRA areas (OpenAIP): faint, dashed — they exist, they are not necessarily active.
      map.addLayer({
        id: "asz-fill",
        type: "fill",
        source: "aszones",
        layout: { visibility: initial.zonesOn ? "visible" : "none" },
        paint: { "fill-color": ["get", "color"], "fill-opacity": 0.05 },
      });
      map.addLayer({
        id: "asz-line",
        type: "line",
        source: "aszones",
        layout: { visibility: initial.zonesOn ? "visible" : "none" },
        paint: { "line-color": ["get", "color"], "line-width": 1, "line-opacity": 0.7, "line-dasharray": [4, 2] },
      });
      map.addLayer({
        id: "asz-label",
        type: "symbol",
        source: "aszones",
        minzoom: 7,
        layout: {
          visibility: initial.zonesOn ? "visible" : "none",
          "text-field": ["get", "label"],
          "text-font": ["Noto Sans Regular"],
          "text-size": 10,
          "text-padding": 6,
        },
        paint: { "text-color": ["get", "color"], "text-halo-color": "#070B12", "text-halo-width": 1.3 },
      });
      // NOTAM areas: active ones filled and outlined solid; upcoming ones and Q-line circles
      // (approximate, the NOTAM did not spell the area out) outlined dashed.
      map.addLayer({
        id: "notam-fill",
        type: "fill",
        source: "notam",
        layout: { visibility: initial.notamOn ? "visible" : "none" },
        paint: {
          "fill-color": ["get", "color"],
          "fill-opacity": ["case", ["get", "sel"], 0.32, ["get", "active"], 0.18, 0.05],
        },
      });
      map.addLayer({
        id: "notam-line",
        type: "line",
        source: "notam",
        filter: ["!", ["get", "dash"]],
        layout: { visibility: initial.notamOn ? "visible" : "none", "line-join": "round" },
        paint: { "line-color": ["get", "color"], "line-width": ["case", ["get", "sel"], 3.2, 2], "line-opacity": 0.95 },
      });
      map.addLayer({
        id: "notam-line-dash",
        type: "line",
        source: "notam",
        filter: ["get", "dash"],
        layout: { visibility: initial.notamOn ? "visible" : "none", "line-join": "round" },
        paint: {
          "line-color": ["get", "color"],
          "line-width": ["case", ["get", "sel"], 3, 1.5],
          "line-opacity": ["case", ["get", "active"], 0.9, 0.6],
          "line-dasharray": [2, 2],
        },
      });
      map.addLayer({
        id: "notam-label",
        type: "symbol",
        source: "notam-pts",
        minzoom: 5.6,
        layout: {
          visibility: initial.notamOn ? "visible" : "none",
          "text-field": ["step", ["zoom"], ["get", "id"], 7, ["get", "label"]],
          "text-font": ["Noto Sans Regular"],
          "text-size": 10.5,
          "text-padding": 4,
          "text-max-width": 12,
        },
        paint: { "text-color": ["get", "color"], "text-halo-color": "#070B12", "text-halo-width": 1.5 },
      });

      map.addLayer({
        id: "cone-fill",
        type: "fill",
        source: "cones",
        paint: {
          "fill-color": ["case", ["boolean", ["get", "approaching"], false], "#FF5A4E", "#F2C14E"],
          "fill-opacity": ["case", ["boolean", ["get", "approaching"], false], 0.22, 0.11],
        },
      });
      map.addLayer({
        id: "cone-line",
        type: "line",
        source: "cones",
        paint: {
          "line-color": ["case", ["boolean", ["get", "approaching"], false], "#FF5A4E", "#F2C14E"],
          "line-opacity": ["case", ["boolean", ["get", "approaching"], false], 0.7, 0.35],
          "line-width": 1.2,
          "line-dasharray": [3, 2],
        },
      });
      map.addLayer({
        id: "unc-line",
        type: "line",
        source: "unc",
        paint: {
          "line-color": "#E8EEF7",
          "line-opacity": 0.45,
          "line-width": 1,
          "line-dasharray": [2, 2],
        },
      });
      map.addLayer({
        id: "track-line",
        type: "line",
        source: "tracks",
        paint: {
          "line-color": "#E0A100",
          "line-opacity": 0.7,
          "line-width": 1.4,
          "line-dasharray": [3, 3],
        },
      });
      // Archived route of the drone opened in the panel (180-day archive), drawn above the live trails.
      map.addLayer({
        id: "track-hl-casing",
        type: "line",
        source: "track-hl",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#070B12", "line-opacity": 0.8, "line-width": 6 },
      });
      map.addLayer({
        id: "track-hl-line",
        type: "line",
        source: "track-hl",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": COLORS.amber, "line-opacity": 0.95, "line-width": 3 },
      });
      map.addLayer({
        id: "track-hl-ends",
        type: "circle",
        source: "track-hl",
        filter: ["==", ["geometry-type"], "Point"],
        paint: {
          "circle-radius": 4,
          "circle-color": ["case", ["==", ["get", "end"], "first"], "#E8EEF7", COLORS.amber],
          "circle-stroke-color": "#070B12",
          "circle-stroke-width": 1.5,
        },
      });
      map.addLayer({
        id: "obj-pulse",
        type: "circle",
        source: "objects",
        filter: ["==", ["get", "fresh"], true],
        paint: {
          "circle-radius": 16,
          "circle-color": COLORS.amber,
          "circle-opacity": 0.18,
          "circle-stroke-width": 0,
        },
      });
      map.addLayer({
        id: "obj-icon",
        type: "symbol",
        source: "objects",
        layout: {
          "icon-image": ["get", "icon"],
          "icon-size": 0.7,
          "icon-allow-overlap": true,
          "icon-rotate": ["get", "course"],
          "icon-rotation-alignment": "map",
          "text-field": ["step", ["zoom"], "", 7.2, ["get", "label"]],
          "text-font": ["Noto Sans Regular"],
          "text-offset": [0, 1.4],
          "text-size": 11,
          "text-optional": true,
        },
        paint: {
          "text-color": COLORS.text,
          "text-halo-color": "#070B12",
          "text-halo-width": 1.3,
        },
      });
      // Ukraine threats (own engine + MAPA.UA): trail, dashed line to the predicted position, icon + ×N badge.
      // Specs live in uaLayers.ts and are validated against the style spec at build time (scripts/check-ua-layers.mjs).
      for (const l of uaThreatLayers()) map.addLayer(l);
      // Re-filter NEPTUN markers as soon as the Ukraine outline is in (the first data pass may come before it).
      onUaAreaReady(() => applyData(map));
      map.addLayer({
        id: "adsb-civ",
        type: "symbol",
        source: "adsb",
        filter: ["==", ["get", "kind"], "civ"],
        layout: {
          "icon-image": "adsb-civ",
          "icon-size": 0.46,
          "icon-rotate": ["get", "heading"],
          "icon-rotation-alignment": "map",
          "icon-allow-overlap": false,
          // Informational traffic must not win label collisions and hide voivodeship names.
          "icon-ignore-placement": true,
          "text-field": ["step", ["zoom"], "", 8.2, ["get", "label"]],
          "text-font": ["Noto Sans Regular"],
          "text-offset": [0, 1.25],
          "text-size": 10,
          "text-optional": true,
        },
        paint: {
          "text-color": "#9AA8B8",
          "text-halo-color": "#070B12",
          "text-halo-width": 1.1,
        },
      });
      map.addLayer({
        id: "adsb-mil",
        type: "symbol",
        source: "adsb",
        filter: ["==", ["get", "kind"], "mil"],
        layout: {
          "icon-image": "adsb-mil",
          "icon-size": 0.65,
          "icon-rotate": ["get", "heading"],
          "icon-rotation-alignment": "map",
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
          "text-field": ["step", ["zoom"], "", 6.5, ["get", "label"]],
          "text-font": ["Noto Sans Regular"],
          "text-offset": [0, 1.3],
          "text-size": 11,
        },
        paint: {
          "text-color": COLORS.cyan,
          "text-halo-color": "#070B12",
          "text-halo-width": 1.2,
        },
      });
      map.addLayer({
        id: "border-buffer-fill",
        type: "fill",
        source: "border-buffer",
        layout: { visibility: initial.borderOn ? "visible" : "none" },
        paint: { "fill-color": "#F0783A", "fill-opacity": 0.14 },
      });
      map.addLayer({
        id: "border-buffer-line",
        type: "line",
        source: "border-buffer",
        layout: { visibility: initial.borderOn ? "visible" : "none" },
        paint: { "line-color": "#F0783A", "line-width": 1.6, "line-dasharray": [4, 2], "line-opacity": 0.85 },
      });
      map.addLayer({
        id: "border-crossings-pts",
        type: "circle",
        source: "border-crossings",
        layout: { visibility: initial.borderOn ? "visible" : "none" },
        paint: {
          "circle-radius": 5.5,
          "circle-color": ["case", ["==", ["get", "status"], "closed"], "#FF3B30", "#22C55E"],
          "circle-stroke-color": "#070B12",
          "circle-stroke-width": 1.5,
        },
      });
      map.addLayer({
        id: "cam-fov-fill",
        type: "fill",
        source: "cam-fov",
        layout: { visibility: initial.camerasOn ? "visible" : "none" },
        paint: { "fill-color": "#F0A35A", "fill-opacity": 0.18 },
      });
      map.addLayer({
        id: "cam-fov-line",
        type: "line",
        source: "cam-fov",
        layout: { visibility: initial.camerasOn ? "visible" : "none" },
        paint: { "line-color": "#F0A35A", "line-width": 1.5, "line-opacity": 0.75 },
      });
      map.addLayer({
        id: "cam-clusters",
        type: "circle",
        source: "cameras",
        filter: ["has", "point_count"],
        layout: { visibility: initial.camerasOn ? "visible" : "none" },
        paint: {
          "circle-color": "#1C2A3F",
          "circle-stroke-color": "#9AA8B8",
          "circle-stroke-width": 1,
          "circle-radius": 14,
        },
      });
      map.addLayer({
        id: "cam-count",
        type: "symbol",
        source: "cameras",
        filter: ["has", "point_count"],
        layout: {
          visibility: initial.camerasOn ? "visible" : "none",
          "text-field": ["get", "point_count_abbreviated"],
          "text-font": ["Noto Sans Regular"],
          "text-size": 11,
          // Camera pins sit on the eastern border and would otherwise hide "lubelskie"/"podkarpackie".
          "text-allow-overlap": true,
          "text-ignore-placement": true,
        },
        paint: { "text-color": COLORS.text },
      });
      map.addLayer({
        id: "cam-icon",
        type: "symbol",
        source: "cameras",
        filter: ["!", ["has", "point_count"]],
        layout: {
          visibility: initial.camerasOn ? "visible" : "none",
          "icon-image": "cam-pin",
          "icon-size": 0.9,
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
        },
      });
      map.on("click", "cam-icon", (e) => {
        const p = e.features?.[0]?.properties;
        if (!p) return;
        const cam = (useStore.getState().border?.cameras ?? []).find((c) => c.id === p.id);
        if (!cam) return;
        (map.getSource("cam-fov") as GeoJSONSource | undefined)?.setData({
          type: "FeatureCollection",
          features: [cameraFovFeature(cam.lon, cam.lat, cam.azimuth_deg)],
        });
        const warn = cam.unreachable
          ? `<div style="color:#F0A35A;font-size:11px;margin:4px 0">Uwaga: ostatnia kontrola wskazała brak odpowiedzi źródła</div>`
          : "";
        const body = cam.blackout
          ? `<div style="color:#f87171;font-weight:600;margin:4px 0">${esc(cam.note)}</div>`
          : cam.url
            ? `<div style="margin:6px 0 2px"><a href="${esc(cam.url)}" target="_blank" rel="noopener noreferrer">Otwórz podgląd u operatora ↗</a></div>`
            : "";
        popup
          .setLngLat([cam.lon, cam.lat])
          .setHTML(`<b>${esc(cam.name)}</b><br><small>Kierunek: ${esc(cam.azimuth_deg)}° (${esc(cam.view_label)})<br>Operator: ${esc(cam.operator)}</small>${warn}${body}`)
          .addTo(map);
        popup.once("close", () => {
          (map.getSource("cam-fov") as GeoJSONSource | undefined)?.setData(emptyFc());
        });
      });
      map.on("click", "border-crossings-pts", (e) => {
        const p = e.features?.[0]?.properties;
        if (!p) return;
        const c = (useStore.getState().border?.crossings ?? []).find((x) => x.id === p.id);
        if (!c) return;
        const stLabel = c.status === "closed" ? '<span style="color:#f87171">zamknięte</span>' : '<span style="color:#4ade80">otwarte</span>';
        const wait = c.wait_h != null ? `<br>Szac. czas oczekiwania: ~${esc(c.wait_h)} h` : "";
        popup
          .setLngLat([c.lon, c.lat])
          .setHTML(`<b>Przejście ${esc(c.name)}</b><br>Granica: ${esc(c.neighbor)} · Droga: ${esc(c.road)}<br>Status: ${stLabel}${wait}<br><small><a href="${esc(c.url)}" target="_blank" rel="noopener noreferrer">granica.gov.pl ↗</a></small>`)
          .addTo(map);
      });
      for (const id of ["cam-icon", "cam-clusters", "border-crossings-pts"]) {
        map.on("mouseenter", id, () => (map.getCanvas().style.cursor = "pointer"));
        map.on("mouseleave", id, () => (map.getCanvas().style.cursor = ""));
      }
      // Local alerts: a row of badges under each voivodeship's centre, one per category.
      map.addLayer({
        id: "local-icon",
        type: "symbol",
        source: "local",
        maxzoom: GMINA_ZOOM,
        filter: ["==", ["get", "set"], "all"],
        layout: {
          visibility: initial.localOn ? "visible" : "none",
          "icon-image": ["get", "icon"],
          "icon-size": LOCAL_ICON_SIZE,
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
          "icon-offset": slotMatch((k, i) => [localDx(k, i) / LOCAL_ICON_SIZE, LOCAL_DY / LOCAL_ICON_SIZE]),
          "text-field": ["case", [">", ["get", "n"], 1], ["to-string", ["get", "n"]], ""],
          "text-font": ["Noto Sans Regular"],
          "text-size": 10,
          "text-offset": slotMatch((k, i) => [(localDx(k, i) + 10) / 10, (LOCAL_DY - 9) / 10]),
          "text-allow-overlap": true,
          "text-ignore-placement": true,
          "text-optional": true,
        },
        paint: {
          "icon-opacity": ["case", ["get", "active"], 1, 0.6],
          "text-color": "#E8EEF7",
          "text-halo-color": "#070B12",
          "text-halo-width": 1.6,
        },
      });
      map.addLayer({
        id: "pow-label",
        type: "symbol",
        source: "powiaty",
        minzoom: 7,
        maxzoom: 9,
        layout: { "text-field": ["get", "short"], "text-font": ["Noto Sans Regular"], "text-size": 10.5, "text-padding": 6 },
        paint: { "text-color": "#C2CCDA", "text-halo-color": "#070B12", "text-halo-width": 1.3 },
      });
      map.addLayer({
        id: "gminy-label",
        type: "symbol",
        source: "gminy",
        minzoom: 9,
        layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Regular"], "text-size": 11, "text-padding": 4 },
        paint: { "text-color": "#E8EEF7", "text-halo-color": "#070B12", "text-halo-width": 1.4 },
      });
      // Precise local alerts (zoomed in): clusters with a count, single alerts with their category icon.
      map.addLayer({
        id: "local-pt-cluster",
        type: "circle",
        source: "local-pts",
        minzoom: GMINA_ZOOM,
        filter: ["has", "point_count"],
        layout: { visibility: initial.localOn ? "visible" : "none" },
        paint: {
          "circle-color": "#1C2A3F",
          "circle-stroke-color": "#F2C14E",
          "circle-stroke-width": 1.5,
          "circle-radius": ["step", ["get", "point_count"], 11, 10, 14, 50, 18],
        },
      });
      map.addLayer({
        id: "local-pt-count",
        type: "symbol",
        source: "local-pts",
        minzoom: GMINA_ZOOM,
        filter: ["has", "point_count"],
        layout: {
          visibility: initial.localOn ? "visible" : "none",
          "text-field": ["get", "point_count_abbreviated"],
          "text-font": ["Noto Sans Regular"],
          "text-size": 11,
          "text-allow-overlap": true,
          "text-ignore-placement": true,
        },
        paint: { "text-color": "#E8EEF7" },
      });
      map.addLayer({
        id: "local-pt-icon",
        type: "symbol",
        source: "local-pts",
        minzoom: GMINA_ZOOM,
        filter: ["!", ["has", "point_count"]],
        layout: {
          visibility: initial.localOn ? "visible" : "none",
          "icon-image": ["get", "icon"],
          "icon-size": LOCAL_ICON_SIZE,
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
        },
        paint: { "icon-opacity": ["case", ["get", "active"], 1, 0.6] },
      });
      map.addLayer({
        id: "local-icon-wide",
        type: "symbol",
        source: "local",
        minzoom: GMINA_ZOOM,
        filter: ["==", ["get", "set"], "wide"],
        layout: {
          visibility: initial.localOn ? "visible" : "none",
          "icon-image": ["get", "icon"],
          "icon-size": LOCAL_ICON_SIZE,
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
          "icon-offset": slotMatch((k, i) => [localDx(k, i) / LOCAL_ICON_SIZE, LOCAL_DY / LOCAL_ICON_SIZE]),
          "text-field": ["case", [">", ["get", "n"], 1], ["to-string", ["get", "n"]], ""],
          "text-font": ["Noto Sans Regular"],
          "text-size": 10,
          "text-offset": slotMatch((k, i) => [(localDx(k, i) + 10) / 10, (LOCAL_DY - 9) / 10]),
          "text-allow-overlap": true,
          "text-ignore-placement": true,
          "text-optional": true,
        },
        paint: {
          "icon-opacity": ["case", ["get", "active"], 1, 0.6],
          "text-color": "#E8EEF7",
          "text-halo-color": "#070B12",
          "text-halo-width": 1.6,
        },
      });
      // Found address / "my location".
      map.addLayer({
        id: "search-pin",
        type: "circle",
        source: "search-pin",
        paint: {
          "circle-radius": 7,
          "circle-color": "#FFFFFF",
          "circle-stroke-color": "#070B12",
          "circle-stroke-width": 3,
        },
      });
      // Region names on top: markers and clusters must not cover them.
      map.moveLayer("pl-label");

      map.on("mousemove", "pl-fill", (e) => {
        map.getCanvas().style.cursor = "pointer";
        const id = String(e.features?.[0]?.id ?? "");
        const store = useStore.getState();
        if (store.hoverVoiv !== id) store.setHoverVoiv(id);
      });
      map.on("mouseleave", "pl-fill", () => {
        map.getCanvas().style.cursor = "";
        useStore.getState().setHoverVoiv(null);
      });
      // Drone markers win over the region underneath; a tap on empty map closes the panel.
      // A trail is clickable too (it opens its object), so a marker hidden under another one stays reachable.
      const OBJ_LAYERS = ["mua-icon", "obj-icon", "obj-pulse", "mua-trail"];
      const objAt = (pt: maplibregl.PointLike) => {
        const layers = OBJ_LAYERS.filter((l) => map.getLayer(l));
        if (!layers.length) return null;
        // A small box makes the tiny icons easier to hit with a finger.
        const p = pt as { x: number; y: number };
        const box: [maplibregl.PointLike, maplibregl.PointLike] = [
          [p.x - 10, p.y - 10],
          [p.x + 10, p.y + 10],
        ];
        const fs = map.queryRenderedFeatures(box, { layers });
        // Ukraine threat icons first, then NEPTUN objects, then a trail (a wider box: a 2 px line is hard to hit).
        const wide: [maplibregl.PointLike, maplibregl.PointLike] = [
          [p.x - 16, p.y - 16],
          [p.x + 16, p.y + 16],
        ];
        const f =
          fs.find((x) => x.layer.id === "mua-icon") ??
          fs.find((x) => x.layer.id !== "mua-trail") ??
          (map.getLayer("mua-icon") ? map.queryRenderedFeatures(wide, { layers: ["mua-icon"] })[0] : undefined) ??
          fs[0] ??
          (map.getLayer("mua-trail") ? map.queryRenderedFeatures(wide, { layers: ["mua-trail"] })[0] : undefined);
        if (!f) return null;
        const id = String(f.properties?.id ?? f.id ?? "");
        return f.layer.id === "mua-icon" || f.layer.id === "mua-trail" ? `ua:${id}` : id;
      };
      for (const l of [...OBJ_LAYERS, "local-icon", "local-icon-wide", "local-pt-icon", "local-pt-cluster"]) {
        map.on("mouseenter", l, () => {
          map.getCanvas().style.cursor = "pointer";
        });
        map.on("mouseleave", l, () => {
          map.getCanvas().style.cursor = "";
        });
      }
      map.on("click", (e) => {
        const store = useStore.getState();
        const obj = objAt(e.point);
        if (obj) {
          if (obj.startsWith("ua:")) store.setSelectedUa(obj.slice(3));
          else store.setSelectedObj(obj);
          return;
        }
        const p = e.point;
        const near: [maplibregl.PointLike, maplibregl.PointLike] = [
          [p.x - 8, p.y - 8],
          [p.x + 8, p.y + 8],
        ];
        const zoomedIn = map.getZoom() >= GMINA_ZOOM;
        // Cluster of precise local alerts: zoom in until it splits.
        const cluster = zoomedIn ? map.queryRenderedFeatures(near, { layers: ["local-pt-cluster"] })[0] : null;
        if (cluster) {
          const src = map.getSource("local-pts") as GeoJSONSource;
          const geom = cluster.geometry as { type: "Point"; coordinates: [number, number] };
          void src.getClusterExpansionZoom(cluster.properties?.cluster_id).then((z) => map.easeTo({ center: geom.coordinates, zoom: z }));
          return;
        }
        // A precise alert opens the gmina it sits in (the gmina panel lists it with the others there).
        const pin = zoomedIn ? map.queryRenderedFeatures(near, { layers: ["local-pt-icon"] })[0] : null;
        if (pin) {
          const [lon, lat] = (pin.geometry as { type: "Point"; coordinates: [number, number] }).coordinates;
          void openGmina({ lat, lon });
          return;
        }
        // A local-alert badge opens its voivodeship (the panel lists the alerts).
        const badge = map.queryRenderedFeatures(near, { layers: ["local-icon", "local-icon-wide"].filter((l) => map.getLayer(l)) })[0];
        if (badge?.properties?.voiv) {
          store.setSelectedVoiv(String(badge.properties.voiv));
          return;
        }
        // Zoomed in, a tap means "this gmina": its panel lists the zones, alerts and threats that concern it.
        if (zoomedIn) {
          const g = map.queryRenderedFeatures(e.point, { layers: ["gminy-fill"] })[0];
          const code = g ? String(g.properties?.id ?? g.id ?? "") : "";
          // Airspace areas under the finger stay reachable from the gmina panel.
          const under = map.queryRenderedFeatures(e.point, { layers: ["notam-fill", "asz-fill"].filter((l) => map.getLayer(l)) });
          const keys = [...new Set(under.map((f) => String(f.properties?.key ?? "")).filter(Boolean))];
          void openGmina(code ? { gmina: code } : { lat: e.lngLat.lat, lon: e.lngLat.lng }).then((ok) => {
            if (ok === false) {
              if (keys.length) useStore.getState().setSelectedNotams(keys);
              else useStore.getState().setSelectedVoiv(null); // outside Poland
            } else if (keys.length) useStore.setState({ tapAreas: keys });
          });
          return;
        }
        // Inside NOTAM / permanent areas: list every area under the finger. Not over Ukraine, where the
        // country-wide airspace closures would swallow every tap meant for a threat marker.
        const areaLayers = inUkraine(e.lngLat.lng, e.lngLat.lat) ? [] : ["notam-fill", "asz-fill"].filter((l) => map.getLayer(l));
        const areas = areaLayers.length ? map.queryRenderedFeatures(e.point, { layers: areaLayers }) : [];
        if (areas.length) {
          const ids = [...new Set(areas.map((f) => String(f.properties?.key ?? "")).filter(Boolean))];
          if (ids.length) {
            store.setSelectedNotams(ids);
            return;
          }
        }
        const reg = map.getLayer("pl-fill") ? map.queryRenderedFeatures(e.point, { layers: ["pl-fill"] })[0] : null;
        if (reg) {
          store.setSelectedVoiv(String(reg.id ?? ""));
          return;
        }
        if (store.selectedVoiv || store.selectedObj || store.selectedUa || store.selectedNotams || store.selectedGmina) {
          store.setSelectedVoiv(null);
        }
      });
      map.on("click", "cam-clusters", (e) => {
        const f = e.features?.[0];
        const src = map.getSource("cameras") as GeoJSONSource;
        if (!f || !src.getClusterExpansionZoom) return;
        src.getClusterExpansionZoom(f.properties?.cluster_id).then((z) => {
          const geom = f.geometry as { type: "Point"; coordinates: [number, number] };
          map.easeTo({ center: geom.coordinates, zoom: z });
        });
      });

      // Ukraine threats above every other overlay (NOTAM areas, internet / GNSS hexagons, ADS-B, local alerts),
      // only the search pin stays on top.
      for (const id of ["mua-trail", "mua-pred", "mua-icon"]) if (map.getLayer(id)) map.moveLayer(id, map.getLayer("search-pin") ? "search-pin" : undefined);
      ready.current = true;
      setMapReadyTick((t) => t + 1);
      applyData(map);

      const fetchAdmin = () => loadAdmin()
        .then((layers) => {
          adminRef.current = layers;
          const fc = {
            ...layers.powiaty,
            features: layers.powiaty.features.map((f) => ({
              ...f,
              properties: { ...f.properties, short: f.properties.city ? f.properties.name : `pow. ${f.properties.name}` },
            })),
          };
          (map.getSource("powiaty") as GeoJSONSource | undefined)?.setData(fc);
          // Same topology as the powiaty, so voivodeship and powiat borders coincide exactly.
          (map.getSource("pl") as GeoJSONSource | undefined)?.setData(layers.woj);
          setAdminTick((t) => t + 1);
          void syncGminy(map);
        })
        .catch((err) => console.error("Zorya powiaty", err));
      void fetchAdmin();
      // A failed boundary load is retried on the next map move, not given up for the session.
      map.on("moveend", () => {
        if (!adminRef.current) void fetchAdmin();
        void syncGminy(map);
      });
    });

    return () => {
      map.remove();
      mapRef.current = null;
      ready.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Loads the gmina files the viewport needs (zoomed in only) and the selected gmina's voivodeship. */
  async function syncGminy(map: MLMap) {
    const layers = adminRef.current;
    if (!layers) return;
    const want = new Set<string>();
    if (map.getZoom() >= GMINA_ZOOM - 0.5) {
      const b = map.getBounds();
      for (const id of wojInView(layers, [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()])) want.add(id);
    }
    const sel = useStore.getState().selectedGmina;
    if (sel) want.add(sel.voivodeship);
    const missing = [...want].filter((id) => !gminyRef.current.has(id));
    if (!missing.length) return;
    const got = await Promise.all(missing.map((id) => loadGminy(id).then((fc) => [id, fc.features] as const).catch(() => null)));
    let added = false;
    for (const g of got) {
      if (!g || gminyRef.current.has(g[0])) continue;
      gminyRef.current.set(g[0], g[1] as Feature[]);
      added = true;
    }
    if (!added) return;
    (map.getSource("gminy") as GeoJSONSource | undefined)?.setData({ type: "FeatureCollection", features: [...gminyRef.current.values()].flat() });
    applyGminaSelection(map);
  }

  /** Highlights the selected gmina and its powiat (feature-state, no data reload). */
  const selectedRef = useRef<{ g: string | null; p: string | null }>({ g: null, p: null });
  function applyGminaSelection(map: MLMap) {
    const sel = useStore.getState().selectedGmina;
    const prev = selectedRef.current;
    const next = { g: sel?.gmina.id ?? null, p: sel?.gmina.powiat.id ?? null };
    if (!map.getSource("gminy") || !map.getSource("powiaty")) return;
    if (prev.g && prev.g !== next.g) map.setFeatureState({ source: "gminy", id: prev.g }, { selected: false });
    if (prev.p && prev.p !== next.p) map.setFeatureState({ source: "powiaty", id: prev.p }, { selected: false });
    if (next.g) map.setFeatureState({ source: "gminy", id: next.g }, { selected: true });
    if (next.p) map.setFeatureState({ source: "powiaty", id: next.p }, { selected: true });
    selectedRef.current = next;
  }

  /** Hover and selection only — cheap enough to run on every pointer move between regions. */
  function applyFocus(map: MLMap) {
    const { state: st, selectedVoiv, hoverVoiv } = useStore.getState();
    if (!st || !map.getSource("pl")) return;
    for (const v of st.voivodeships) {
      map.setFeatureState({ source: "pl", id: v.id }, { selected: selectedVoiv === v.id, hover: hoverVoiv === v.id });
    }
  }

  // Everything is read from the store, not from render props: the "load" handler keeps the
  // first render's closure, so props would be stale there.
  function applyData(map: MLMap) {
    const store = useStore.getState();
    const st = store.state;
    const histMode = store.historyMode && !!store.history;
    const hist = store.history;
    const hIdx = hist ? Math.min(Math.max(0, store.historyIdx), Math.max(0, hist.n - 1)) : 0;
    const neptunOn = store.showNeptun;
    const uaOn = store.showUaAlerts;
    const civOn = store.showCivAdsb;
    const milOn = store.showMilAdsb;
    const tracksOn = store.showTracks;
    const histPts: Record<string, number> | null =
      histMode && hist
        ? Object.fromEntries(Object.entries(hist.voivodeships).map(([id, arr]) => [id, arr[hIdx] ?? 0]))
        : null;
    const lookup = voivPaint(st, histPts);

    const pl = map.getSource("pl") as GeoJSONSource | undefined;
    if (pl && st) {
      for (const v of st.voivodeships) {
        map.setFeatureState({ source: "pl", id: v.id }, { paint: lookup(v.id).paint, pp: !histMode && !!st.powiaty });
      }
      applyFocus(map);
    }
    if (st) {
      for (const a of st.ua_alerts) {
        map.setFeatureState({ source: "ua", id: a.oblast }, { alert: !histMode && uaOn && a.active });
      }
    }

    // Target point for approaching-course highlight (selectedGmina anchor or first watched gmina).
    let targetAnchor: [number, number] | null = store.selectedGmina?.gmina.anchor ?? null;
    if (!targetAnchor && store.watchGminy.length && st?.voivodeships?.length) {
      const wojPrefix = store.watchGminy[0].id.slice(0, 2);
      const wojMap: Record<string, string> = {
        "02": "dolnoslaskie", "04": "kujawsko-pomorskie", "06": "lubelskie", "08": "lubuskie",
        "10": "lodzkie", "12": "malopolskie", "14": "mazowieckie", "16": "opolskie",
        "18": "podkarpackie", "20": "podlaskie", "22": "pomorskie", "24": "slaskie",
        "26": "swietokrzyskie", "28": "warminsko-mazurskie", "30": "wielkopolskie", "32": "zachodniopomorskie",
      };
      const vHit = st.voivodeships.find((v) => v.id === wojMap[wojPrefix]);
      if (vHit) targetAnchor = [vHit.lon, vHit.lat];
    }

    if (histMode && hist) {
      // Historical replay: reconstruct airborne object markers active near frame hIdx.
      const replayFeatures: Feature[] = [];
      const replayTrails: Feature[] = [];
      for (const ho of hist.objects ?? []) {
        const upTo = ho.samples.filter((s) => s.t <= hIdx && hIdx - s.t <= 3);
        if (!upTo.length) continue;
        const cur = upTo[upTo.length - 1];
        const historyTrail = ho.samples.filter((s) => s.t <= hIdx && hIdx - s.t <= 30).map((s) => [s.lon, s.lat] as [number, number]);
        replayFeatures.push({
          type: "Feature",
          id: ho.id,
          properties: {
            id: ho.id,
            icon: iconForType(ho.type as Parameters<typeof iconForType>[0]),
            course: 0,
            fresh: cur.t === hIdx,
            label: `${iconLabel(ho.type as Parameters<typeof iconLabel>[0])} (archiwum)`,
            observation: false,
          },
          geometry: { type: "Point", coordinates: [cur.lon, cur.lat] },
        });
        if (historyTrail.length >= 2) {
          replayTrails.push({
            type: "Feature",
            properties: { id: ho.id },
            geometry: { type: "LineString", coordinates: historyTrail },
          });
        }
      }
      (map.getSource("objects") as GeoJSONSource | undefined)?.setData({ type: "FeatureCollection", features: replayFeatures });
      (map.getSource("tracks") as GeoJSONSource | undefined)?.setData({ type: "FeatureCollection", features: replayTrails });
      (map.getSource("unc") as GeoJSONSource | undefined)?.setData(emptyFc());
      (map.getSource("cones") as GeoJSONSource | undefined)?.setData(emptyFc());
      (map.getSource("adsb") as GeoJSONSource | undefined)?.setData(emptyFc());
      hasFresh.current = false;
      return;
    }

    // NEPTUN markers over Ukraine are left to the own Ukraine tracker; NEPTUN stays the Polish-side layer.
    const objects = !neptunOn ? [] : (st?.objects ?? []).filter((o) => !inUkraine(o.lon, o.lat));
    const objFc: FeatureCollection = {
      type: "FeatureCollection",
      features: objects.map((o) => {
        const age = (Date.now() - new Date(o.ts).getTime()) / 60000;
        const label = `${iconLabel(o.type)} · ${(o.confidence * 100).toFixed(0)}% · ±${o.unc_km} km · ${Math.max(0, Math.round(age))} min`;
        return {
          type: "Feature",
          id: o.id,
          properties: {
            id: o.id,
            icon: iconForType(o.type),
            course: o.course ?? 0,
            fresh: age < 10,
            label,
            observation: o.observation,
          },
          geometry: { type: "Point", coordinates: [o.lon, o.lat] },
        };
      }),
    };
    (map.getSource("objects") as GeoJSONSource | undefined)?.setData(objFc);
    hasFresh.current = objFc.features.some((f) => f.properties?.fresh);

    const uncFc: FeatureCollection = {
      type: "FeatureCollection",
      features: objects.map((o) => ({
        type: "Feature" as const,
        properties: { id: o.id },
        geometry: { type: "Polygon" as const, coordinates: circlePoly(o.lon, o.lat, o.unc_km) },
      })),
    };
    (map.getSource("unc") as GeoJSONSource | undefined)?.setData(uncFc);

    const conesFc: FeatureCollection = {
      type: "FeatureCollection",
      features: tracksOn
        ? objects
            .filter((o) => o.course != null && o.lifecycle !== "fading")
            .map((o) => {
              let approaching = false;
              if (targetAnchor && o.course != null) {
                const dist = haversineKm(o.lat, o.lon, targetAnchor[1], targetAnchor[0]);
                const brg = azimuthDeg(o.lat, o.lon, targetAnchor[1], targetAnchor[0]);
                const diff = Math.abs((((o.course - brg + 540) % 360) - 180));
                approaching = dist <= 320 && diff <= 28;
              }
              return {
                type: "Feature" as const,
                properties: { id: o.id, approaching },
                geometry: { type: "Polygon" as const, coordinates: courseConePoly(o.lon, o.lat, o.unc_km, o.course!, o.speed) },
              };
            })
        : [],
    };
    (map.getSource("cones") as GeoJSONSource | undefined)?.setData(conesFc);

    const trFc: FeatureCollection = {
      type: "FeatureCollection",
      features: tracksOn
        ? objects.flatMap((o) => {
            const trail = (o.trail ?? []).map((p) => [p.lon, p.lat] as [number, number]);
            const line =
              trail.length >= 2
                ? trail
                : o.course != null && o.speed
                  ? ([[o.lon, o.lat], destPoint(o.lon, o.lat, 28, o.course ?? 0)] as [number, number][])
                  : [];
            if (line.length < 2) return [];
            return [
              {
                type: "Feature" as const,
                properties: { id: o.id },
                geometry: { type: "LineString" as const, coordinates: line },
              },
            ];
          })
        : [],
    };
    (map.getSource("tracks") as GeoJSONSource | undefined)?.setData(trFc);

    const adsbFc: FeatureCollection = {
      type: "FeatureCollection",
      features: (histMode ? [] : st?.adsb ?? [])
        .filter((a) => (a.mil ? milOn : civOn))
        .map((a) => ({
        type: "Feature" as const,
        properties: {
          id: a.id,
          heading: a.heading,
          kind: a.mil ? "mil" : "civ",
          label: a.type ? `${a.callsign} · ${a.type}` : a.callsign,
        },
        geometry: { type: "Point" as const, coordinates: [a.lon, a.lat] },
      })),
    };
    (map.getSource("adsb") as GeoJSONSource | undefined)?.setData(adsbFc);

    const zFc: FeatureCollection = {
      type: "FeatureCollection",
      features: (st?.zones ?? []).map((z) => ({
        type: "Feature" as const,
        properties: { id: z.id, kind: z.scores ? "score" : "info" },
        geometry: z.geometry,
      })),
    };
    (map.getSource("zones") as GeoJSONSource | undefined)?.setData(zFc);
  }

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready.current) return;
    applyData(map);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, historyMode, history, historyIdx, showCivAdsb, showMilAdsb, showTracks, showNeptun, showUaAlerts, selectedGmina, watchGminy]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready.current) return;
    applyFocus(map);
  }, [hover, selected]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready.current) return;
    const now = Date.now();
    const list = uaDrawn(uaThreats?.objects, { missile: uaMissilesOn, bomb: uaBombsOn, drone: uaDronesOn }, nearUkraine, now);
    const color = (o: (typeof list)[number]) => UA_COLORS[uaType(o)] ?? "#FBBF24";
    const pts: FeatureCollection = {
      type: "FeatureCollection",
      features: list.map((o) => ({
        type: "Feature" as const,
        id: o.id,
        properties: {
          id: o.id,
          icon: uaIcon(o),
          heading: o.heading ?? 0,
          dead: uaDead(o),
          amount: Math.max(1, o.amount || 1),
          fr: uaFreshness(o, now),
          sel: o.id === selectedUa,
          fb: !!o.source && o.source !== "own",
        },
        geometry: { type: "Point" as const, coordinates: [o.lon, o.lat] },
      })),
    };
    const lines: FeatureCollection = {
      type: "FeatureCollection",
      features: list.flatMap((o) => {
        const dead = uaDead(o);
        const base = { id: o.id, dead, sel: o.id === selectedUa, color: color(o), fb: !!o.source && o.source !== "own", fr: uaFreshness(o, now) };
        const out: FeatureCollection["features"] = [];
        const tr = [...o.trail];
        const last = tr[tr.length - 1];
        if (!last || last[0] !== o.lon || last[1] !== o.lat) tr.push([o.lon, o.lat]);
        if (tr.length >= 2)
          out.push({ type: "Feature", properties: { ...base, role: "trail" }, geometry: { type: "LineString", coordinates: tr } });
        if (o.predicted && !dead)
          out.push({
            type: "Feature",
            properties: { ...base, role: "pred" },
            geometry: { type: "LineString", coordinates: [[o.lon, o.lat], o.predicted] },
          });
        return out;
      }),
    };
    (map.getSource("mua") as GeoJSONSource | undefined)?.setData(pts);
    (map.getSource("mua-lines") as GeoJSONSource | undefined)?.setData(lines);
  }, [uaThreats, uaMissilesOn, uaBombsOn, uaDronesOn, selectedUa, mapReadyTick, uaAreaReady]);

  // Selected gmina: make sure its voivodeship's gminy are loaded, then highlight it and its powiat.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready.current) return;
    applyGminaSelection(map);
    void syncGminy(map);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedGmina, mapReadyTick, adminTick]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready.current) return;
    (map.getSource("search-pin") as GeoJSONSource | undefined)?.setData(
      searchPin ? { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: searchPin } }] } : emptyFc()
    );
  }, [searchPin, mapReadyTick]);

  // Powiat levels: only powiaty with something to show are sent; everything else is "info".
  const paintedPow = useRef(new Set<string>());
  const powiatLevels = state?.powiaty;
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready.current || !adminRef.current || !map.getSource("powiaty")) return;
    const now = new Set<string>();
    for (const p of decodePowiaty(state).values()) {
      map.setFeatureState({ source: "powiaty", id: p.id }, { paint: p.level });
      now.add(p.id);
    }
    for (const id of paintedPow.current) if (!now.has(id)) map.setFeatureState({ source: "powiaty", id }, { paint: "info" });
    paintedPow.current = now;
    // Voivodeships hand the colour over to the powiaty only when this state carries powiat levels.
    const painted = !!state?.powiaty;
    for (const v of state?.voivodeships ?? []) map.setFeatureState({ source: "pl", id: v.id }, { pp: painted });
  }, [powiatLevels, mapReadyTick, adminTick]);

  // Internet outages + GNSS interference.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready.current) return;
    const vis = (on: boolean) => (on ? "visible" : "none");
    for (const l of ["net-ring", "net-pts", "net-label"]) if (map.getLayer(l)) map.setLayoutProperty(l, "visibility", vis(netOn));
    for (const l of ["gnss-fill", "gnss-live", "gnss-live-fill", "gnss-spoof-line"]) if (map.getLayer(l)) map.setLayoutProperty(l, "visibility", vis(gnssOn));
    for (const l of ["baltic-fill", "baltic-line", "baltic-pts", "baltic-ais-pts"]) if (map.getLayer(l)) map.setLayoutProperty(l, "visibility", vis(balticOn));
    const balticColors: Record<string, string> = {
      firing: "#FF5A4E",
      closure: "#F0783A",
      exercise: "#B48CF0",
      hazard: "#F2C14E",
      notice: "#38BDF8",
    };
    const balticFc: FeatureCollection = {
      type: "FeatureCollection",
      features: (baltic?.items ?? [])
        .filter((b) => b.geometry)
        .map((b) => ({
          type: "Feature" as const,
          properties: {
            id: b.id,
            title: b.title,
            summary: b.summary,
            label_pl: b.label_pl,
            source: b.source,
            url: b.url,
            color: balticColors[b.category] ?? "#38BDF8",
          },
          geometry: b.geometry!,
        })),
    };
    (map.getSource("baltic") as GeoJSONSource | undefined)?.setData(balticFc);
    const aisFc: FeatureCollection = {
      type: "FeatureCollection",
      features: (baltic?.ais?.vessels ?? []).map((v) => ({
        type: "Feature" as const,
        properties: {
          mmsi: v.mmsi,
          name: v.name,
          sog_kn: v.sog_kn,
          cog_deg: v.cog_deg,
          anomaly: v.anomaly,
          anomaly_note_pl: v.anomaly_note_pl,
        },
        geometry: { type: "Point" as const, coordinates: [v.lon, v.lat] },
      })),
    };
    (map.getSource("baltic-ais") as GeoJSONSource | undefined)?.setData(aisFc);
    const net: FeatureCollection = {
      type: "FeatureCollection",
      features: (netOutages?.items ?? []).map((it) => ({
        type: "Feature" as const,
        properties: { id: it.id, active: it.active, severity: it.severity, color: NET_COLORS[it.severity] ?? NET_COLORS[1],
          label: `${it.active ? "⚠ " : ""}${it.name}` },
        geometry: { type: "Point" as const, coordinates: [it.lon, it.lat] },
      })),
    };
    (map.getSource("net") as GeoJSONSource | undefined)?.setData(net);
    (map.getSource("gnss") as GeoJSONSource | undefined)?.setData(gnss?.features ?? { type: "FeatureCollection", features: [] });
  }, [netOutages, gnss, netOn, gnssOn, baltic, balticOn, mapReadyTick]);

  // Border-belt civilian webcams (OPSEC blackout-aware), crossings & MSWiA buffer zone.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready.current) return;
    const vis = (on: boolean) => (on ? "visible" : "none");
    for (const l of ["cam-clusters", "cam-count", "cam-icon", "cam-fov-fill", "cam-fov-line"]) {
      if (map.getLayer(l)) map.setLayoutProperty(l, "visibility", vis(camerasOn));
    }
    for (const l of ["border-buffer-fill", "border-buffer-line", "border-crossings-pts"]) {
      if (map.getLayer(l)) map.setLayoutProperty(l, "visibility", vis(borderOn));
    }
    const camFc: FeatureCollection = {
      type: "FeatureCollection",
      features: (border?.cameras ?? [])
        .filter((c) => camKinds?.[c.kind] !== false)
        .map((c) => ({
          type: "Feature" as const,
          properties: { id: c.id, name: c.name, blackout: c.blackout },
          geometry: { type: "Point" as const, coordinates: [c.lon, c.lat] },
        })),
    };
    const crossFc: FeatureCollection = {
      type: "FeatureCollection",
      features: (border?.crossings ?? []).map((c) => ({
        type: "Feature" as const,
        properties: { id: c.id, name: c.name, status: c.status },
        geometry: { type: "Point" as const, coordinates: [c.lon, c.lat] },
      })),
    };
    (map.getSource("cameras") as GeoJSONSource | undefined)?.setData(camFc);
    (map.getSource("border-crossings") as GeoJSONSource | undefined)?.setData(crossFc);
    (map.getSource("border-buffer") as GeoJSONSource | undefined)?.setData(
      border?.buffer_zones ?? { type: "FeatureCollection", features: [] }
    );
  }, [border, camerasOn, camKinds, borderOn, mapReadyTick]);

  // NOTAM areas + permanent areas.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready.current) return;
    const vis = (on: boolean) => (on ? "visible" : "none");
    for (const l of ["notam-fill", "notam-line", "notam-line-dash", "notam-label"]) {
      if (map.getLayer(l)) map.setLayoutProperty(l, "visibility", vis(notamOn));
    }
    for (const l of ["asz-fill", "asz-line", "asz-label"]) {
      if (map.getLayer(l)) map.setLayoutProperty(l, "visibility", vis(zonesOn));
    }
    const sel = new Set(selectedNotams ?? []);
    const notams = (airspace?.notam.items ?? []).filter((n) => n.map && n.geometry);
    const areas: Feature[] = notams.map((n) => {
      const key = `notam:${n.location}:${n.id}`;
      const active = n.state === "active";
      return {
        type: "Feature",
        properties: {
          key,
          color: NOTAM_META[n.category]?.color ?? "#9AA8B8",
          active,
          dash: !active || n.geometry_source === "qline",
          sel: sel.has(key),
        },
        geometry: n.geometry!,
      };
    });
    const pts: Feature[] = notams.flatMap((n) => {
      const c = n.bbox ? [(n.bbox[0] + n.bbox[2]) / 2, (n.bbox[1] + n.bbox[3]) / 2] : n.center;
      if (!c) return [];
      const meta = NOTAM_META[n.category];
      const lim = n.lower || n.upper ? ` · ${n.lower ?? "?"}–${n.upper ?? "?"}` : "";
      return [
        {
          type: "Feature",
          properties: { id: n.id, label: `${n.id} · ${meta?.label ?? n.label}${lim}`, color: meta?.color ?? "#9AA8B8" },
          geometry: { type: "Point", coordinates: c },
        },
      ];
    });
    const zones: Feature[] = (airspace?.zones.enabled ? airspace.zones.items : []).map((z) => ({
      type: "Feature",
      properties: {
        key: `zone:${z.id}`,
        color: z.kind === "prohibited" || z.kind === "restricted" ? "#FF5A4E" : z.kind === "danger" ? "#F0783A" : "#E0A100",
        label: `${z.name}${z.lower || z.upper ? ` · ${z.lower ?? "?"}–${z.upper ?? "?"}` : ""}`,
      },
      geometry: z.geometry,
    }));
    (map.getSource("notam") as GeoJSONSource | undefined)?.setData({ type: "FeatureCollection", features: areas });
    (map.getSource("notam-pts") as GeoJSONSource | undefined)?.setData({ type: "FeatureCollection", features: pts });
    (map.getSource("aszones") as GeoJSONSource | undefined)?.setData({ type: "FeatureCollection", features: zones });
  }, [airspace, notamOn, zonesOn, selectedNotams, mapReadyTick]);

  // Local alerts: zoomed out, one badge per category and voivodeship (all alerts); zoomed in, every alert with a
  // place of its own (outage point, named gmina/powiat) as a pin, and badges only for voivodeship-wide ones.
  const voivCentres = state?.voivodeships;
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready.current) return;
    for (const l of ["local-icon", "local-icon-wide", "local-pt-cluster", "local-pt-count", "local-pt-icon"]) {
      if (map.getLayer(l)) map.setLayoutProperty(l, "visibility", localOn ? "visible" : "none");
    }
    const centre = new Map<string, [number, number]>();
    for (const v of voivCentres ?? []) if (Number.isFinite(v.lon) && Number.isFinite(v.lat)) centre.set(v.id, [v.lon, v.lat]);
    for (const [id, b] of Object.entries(VOIV_BOUNDS)) {
      if (!centre.has(id)) centre.set(id, [(b[0][0] + b[1][0]) / 2, (b[0][1] + b[1][1]) / 2]);
    }
    type Group = Map<string, Map<LocalCategory, { n: number; active: boolean }>>;
    const all: Group = new Map();
    const wide: Group = new Map();
    const add = (groups: Group, voiv: string, c: LocalCategory, active: boolean) => {
      const g = groups.get(voiv) ?? new Map();
      const cur = g.get(c) ?? { n: 0, active: false };
      g.set(c, { n: cur.n + 1, active: cur.active || active });
      groups.set(voiv, g);
    };
    const pins: Feature[] = [];
    for (const a of visibleLocal(localAlerts, localCats)) {
      const cats = a.categories.filter((c) => localCats[c]);
      const active = a.state === "active";
      for (const v of a.voivodeships) for (const c of cats) add(all, v, c, active);
      if (a.at && cats.length) {
        pins.push({
          type: "Feature",
          properties: { id: a.id, icon: LOCAL_META[cats[0]].icon, active },
          geometry: { type: "Point", coordinates: a.at },
        });
      } else for (const v of a.voivodeships) for (const c of cats) add(wide, v, c, active);
    }
    const features: Feature[] = [];
    const badges = (groups: Group, set: string) => {
      for (const [voiv, g] of groups) {
        const at = centre.get(voiv);
        if (!at) continue;
        const cats = LOCAL_ORDER.filter((c) => g.has(c));
        cats.forEach((c, i) => {
          const x = g.get(c)!;
          features.push({
            type: "Feature",
            properties: { voiv, set, icon: LOCAL_META[c].icon, n: x.n, active: x.active, slot: cats.length * 10 + i },
            geometry: { type: "Point", coordinates: at },
          });
        });
      }
    };
    badges(all, "all");
    badges(wide, "wide");
    (map.getSource("local") as GeoJSONSource | undefined)?.setData({ type: "FeatureCollection", features });
    (map.getSource("local-pts") as GeoJSONSource | undefined)?.setData({ type: "FeatureCollection", features: pins });
  }, [localAlerts, localOn, localCats, voivCentres, mapReadyTick]);

  // "Show on map" from the panels: frame the area, leaving room for the bottom sheet on phones.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focus) return;
    const [w, s, e, n] = focus.bbox;
    const phone = window.innerWidth <= 640;
    map.fitBounds(
      [
        [w, s],
        [e, n],
      ],
      {
        padding: phone
          ? { top: 70, left: 24, right: 24, bottom: Math.round(window.innerHeight * 0.6) }
          : { top: 70, left: Math.min(420, Math.round(window.innerWidth * 0.5)), right: 60, bottom: 40 },
        maxZoom: 10,
        duration: prefersReducedMotion() ? 0 : 700,
      }
    );
  }, [focus]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready.current) return;
    const src = map.getSource("track-hl") as GeoJSONSource | undefined;
    if (!src) return;
    const line = selectedObj && objTrack && objTrack.length >= 2 ? objTrack : null;
    src.setData(
      line
        ? {
            type: "FeatureCollection",
            features: [
              { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: line } },
              { type: "Feature", properties: { end: "first" }, geometry: { type: "Point", coordinates: line[0] } },
              { type: "Feature", properties: { end: "last" }, geometry: { type: "Point", coordinates: line[line.length - 1] } },
            ],
          }
        : emptyFc()
    );
  }, [selectedObj, objTrack]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready.current) return;
    if (map.getLayer("pl-label")) map.setLayoutProperty("pl-label", "text-size", labelSize(labelDensity));
  }, [labelDensity]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready.current) return;
    if (map.getLayer("ua-label")) {
      map.setLayoutProperty("ua-label", "text-field", ["get", lang === "en" ? "name_en" : "name_pl"]);
    }
  }, [lang]);

  // Only an explicit camera request moves the camera (preset button, "reset frame", onboarding).
  // Selecting a region or toggling 3D must not throw the user back to the preset's frame.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const { homeVoiv: home, selectedVoiv: sel } = useStore.getState();
    const opt = { padding: CAMERA.padding, duration: prefersReducedMotion() ? 0 : 700, pitch: 0 };
    if (preset === "all") map.fitBounds(CAMERA.all, { ...opt, padding: CAMERA.allPadding });
    else if (preset === "pl") map.fitBounds(CAMERA.wholePl, opt);
    else if (preset === "flank") map.fitBounds(CAMERA.flank, opt);
    else if (preset === "region") {
      const id = home || sel;
      const meta = VOIV_BOUNDS[id ?? ""] ?? VOIV_BOUNDS.mazowieckie;
      const neighbors = NEIGHBOR_BOUNDS[id ?? "mazowieckie"] ?? meta;
      map.fitBounds(neighbors, { ...opt, pitch: 0 });
    } else map.fitBounds(CAMERA.defaultBounds, opt);
  }, [preset, nonce]);

  // Pulse only while a fresh object is on the map and the page is visible, at ~15 fps:
  // every paint change forces a full map repaint, which drains a phone left on overnight.
  useEffect(() => {
    if (prefersReducedMotion()) return;
    let raf = 0;
    let last = 0;
    const loop = (t: number) => {
      const map = mapRef.current;
      if (t - last >= 66 && hasFresh.current && !document.hidden && map && ready.current && map.getLayer("obj-pulse")) {
        last = t;
        const s = 0.5 + 0.5 * Math.sin(t / 420);
        map.setPaintProperty("obj-pulse", "circle-opacity", 0.08 + 0.14 * s);
        map.setPaintProperty("obj-pulse", "circle-radius", 12 + 8 * s);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  return <div ref={ref} className="map-root" aria-label="Zorya map" />;
}

/** "Show everything" button under the zoom buttons: frames Poland, Ukraine and the Baltics. */
class FitAllControl implements maplibregl.IControl {
  private el: HTMLDivElement | null = null;
  onAdd(map: MLMap) {
    const el = document.createElement("div");
    el.className = "maplibregl-ctrl maplibregl-ctrl-group";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "zorya-fit-all";
    const label = useStore.getState().lang === "en" ? "Show the whole map" : "Pokaż całą mapę";
    btn.title = label;
    btn.setAttribute("aria-label", label);
    btn.innerHTML =
      '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>';
    btn.addEventListener("click", () => {
      map.fitBounds(CAMERA.all, { padding: CAMERA.allPadding, duration: prefersReducedMotion() ? 0 : 700, pitch: 0 });
    });
    el.appendChild(btn);
    this.el = el;
    return el;
  }
  onRemove() {
    this.el?.remove();
    this.el = null;
  }
}

/** From this zoom powiaty carry the level colour; below it the voivodeships do. */
const POWIAT_ZOOM = 5;
/** From this zoom gmina borders are drawn and a tap opens the gmina. */
const GMINA_ZOOM = 7;
const LEVEL_COLOR: maplibregl.ExpressionSpecification = [
  "match",
  ["coalesce", ["feature-state", "paint"], "info"],
  "priority",
  COLORS.crimson,
  "watch",
  COLORS.amber,
  "transfer",
  COLORS.olive,
  COLORS.navy,
];

const LOCAL_ICON_SIZE = 0.55;
/** Badge spacing (px) and drop below the voivodeship centre (px). */
const LOCAL_GAP = 20;
const LOCAL_DY = 20;
const localDx = (k: number, i: number) => (i - (k - 1) / 2) * LOCAL_GAP;

/** Per-feature offsets via a lookup on `slot` (= count * 10 + index): GeoJSON properties cannot carry arrays. */
function slotMatch(fn: (k: number, i: number) => [number, number]): maplibregl.ExpressionSpecification {
  const m: unknown[] = ["match", ["get", "slot"]];
  for (let k = 1; k <= 6; k++) for (let i = 0; i < k; i++) m.push(k * 10 + i, ["literal", fn(k, i)]);
  m.push(["literal", [0, 0]]);
  return m as maplibregl.ExpressionSpecification;
}

function emptyFc(): FeatureCollection {
  return { type: "FeatureCollection", features: [] };
}

function labelSize(density: "low" | "dense") {
  return density === "dense" ? 12 : 10;
}

function iconLabel(type: string) {
  return type === "shahed" ? "Shahed" : type;
}

const VOIV_BOUNDS: Record<string, [[number, number], [number, number]]> = {
  dolnoslaskie: [
    [14.5, 50.1],
    [17.8, 51.9],
  ],
  "kujawsko-pomorskie": [
    [16.9, 52.3],
    [20.0, 53.9],
  ],
  lubelskie: [
    [21.6, 50.2],
    [24.2, 52.4],
  ],
  lubuskie: [
    [14.4, 51.3],
    [16.4, 53.1],
  ],
  lodzkie: [
    [17.9, 50.8],
    [20.8, 52.4],
  ],
  malopolskie: [
    [19.0, 49.1],
    [21.6, 50.5],
  ],
  mazowieckie: [
    [19.3, 51.0],
    [23.1, 53.5],
  ],
  opolskie: [
    [16.8, 50.0],
    [18.7, 51.2],
  ],
  podkarpackie: [
    [21.1, 49.0],
    [23.6, 50.9],
  ],
  podlaskie: [
    [21.6, 52.3],
    [24.1, 54.5],
  ],
  pomorskie: [
    [16.6, 53.5],
    [19.7, 55.1],
  ],
  slaskie: [
    [18.0, 49.4],
    [19.8, 51.2],
  ],
  swietokrzyskie: [
    [19.6, 50.2],
    [21.9, 51.3],
  ],
  "warminsko-mazurskie": [
    [19.1, 53.1],
    [22.8, 54.5],
  ],
  wielkopolskie: [
    [15.7, 51.1],
    [18.9, 53.1],
  ],
  zachodniopomorskie: [
    [14.1, 52.6],
    [16.9, 54.6],
  ],
};

const NEIGHBORS: Record<string, string[]> = {
  dolnoslaskie: ["lubuskie", "wielkopolskie", "opolskie"],
  "kujawsko-pomorskie": ["pomorskie", "warminsko-mazurskie", "mazowieckie", "lodzkie", "wielkopolskie"],
  lubelskie: ["podlaskie", "mazowieckie", "swietokrzyskie", "podkarpackie"],
  lubuskie: ["zachodniopomorskie", "wielkopolskie", "dolnoslaskie"],
  lodzkie: ["wielkopolskie", "kujawsko-pomorskie", "mazowieckie", "swietokrzyskie", "slaskie", "opolskie"],
  malopolskie: ["slaskie", "swietokrzyskie", "podkarpackie"],
  mazowieckie: ["warminsko-mazurskie", "podlaskie", "lubelskie", "swietokrzyskie", "lodzkie", "kujawsko-pomorskie"],
  opolskie: ["dolnoslaskie", "wielkopolskie", "lodzkie", "slaskie"],
  podkarpackie: ["malopolskie", "swietokrzyskie", "lubelskie"],
  podlaskie: ["warminsko-mazurskie", "mazowieckie", "lubelskie"],
  pomorskie: ["zachodniopomorskie", "wielkopolskie", "kujawsko-pomorskie", "warminsko-mazurskie"],
  slaskie: ["opolskie", "lodzkie", "swietokrzyskie", "malopolskie"],
  swietokrzyskie: ["mazowieckie", "lubelskie", "podkarpackie", "malopolskie", "slaskie", "lodzkie"],
  "warminsko-mazurskie": ["pomorskie", "kujawsko-pomorskie", "mazowieckie", "podlaskie"],
  wielkopolskie: ["zachodniopomorskie", "pomorskie", "kujawsko-pomorskie", "lodzkie", "opolskie", "dolnoslaskie", "lubuskie"],
  zachodniopomorskie: ["pomorskie", "wielkopolskie", "lubuskie"],
};

function expand(b: [[number, number], [number, number]], km = 80): [[number, number], [number, number]] {
  const dlat = km / 111;
  const midLat = (b[0][1] + b[1][1]) / 2;
  const dlon = km / (111 * Math.cos((midLat * Math.PI) / 180));
  return [
    [b[0][0] - dlon, b[0][1] - dlat],
    [b[1][0] + dlon, b[1][1] + dlat],
  ];
}

const NEIGHBOR_BOUNDS: Record<string, [[number, number], [number, number]]> = Object.fromEntries(
  Object.keys(VOIV_BOUNDS).map((id) => {
    const ids = [id, ...(NEIGHBORS[id] || [])];
    let minx = 40,
      miny = 60,
      maxx = 10,
      maxy = 40;
    for (const i of ids) {
      const b = VOIV_BOUNDS[i];
      if (!b) continue;
      minx = Math.min(minx, b[0][0]);
      miny = Math.min(miny, b[0][1]);
      maxx = Math.max(maxx, b[1][0]);
      maxy = Math.max(maxy, b[1][1]);
    }
    return [id, expand([[minx, miny], [maxx, maxy]], 80)];
  })
);
