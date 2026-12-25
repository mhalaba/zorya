import { create } from "zustand";
import { persist } from "zustand/middleware";
import type {
  AreaRole,
  HorizonPayload,
  NavId,
  QuietHours,
  SourceId,
  ThemePref,
  UserReport,
  WatchedArea,
} from "./model";
import type {
  AirspaceSnapshot,
  BalticSnapshot,
  BorderSnapshot,
  CameraKind,
  ContextSnapshot,
  EnvironmentSnapshot,
  FeedRevs,
  FusionState,
  GnssSnapshot,
  HistoryBundle,
  Lang,
  LayerPreset,
  LocalAlertsSnapshot,
  LocalCategory,
  NetOutagesSnapshot,
  Place,
  PlaceInfo,
  PseSnapshot,
  UaThreatsSnapshot,
} from "./types";

export type OverlayKey = "notamOn" | "zonesOn" | "localOn" | "netOn" | "gnssOn" | "balticOn" | "camerasOn" | "borderOn";
/** Side panel with a full list (opened from the quick chips or the layer menu). */
export type ListPanel = "notam" | "local" | null;

export type Sheet =
  | { kind: "areas" }
  | { kind: "filter" }
  | { kind: "map-event"; id: string }
  | { kind: "map-sensor"; id: string }
  | { kind: "theme" }
  | { kind: "quiet" }
  | { kind: "add-area" }
  | null;

export type Drawer =
  | { kind: "source"; id: string }
  | { kind: "legend" }
  | { kind: "object"; id: string }
  | { kind: "zone"; id: string }
  | { kind: "cameras" }
  | { kind: "adsb"; id: string }
  | { kind: "voiv"; id: string }
  | null;

interface Settings {
  theme: ThemePref;
  reduceMotion: boolean;
  areas: WatchedArea[];
  notifyOstrzezenie: boolean;
  notifyObserwacja: boolean;
  notifyOdwolanie: boolean;
  quiet: QuietHours;
  quietEnabled: boolean;
  sourceOn: Record<string, boolean>;
  onboardingDone: boolean;
  notifyGranted: boolean;
  mutedEvents: Record<string, number>;
  reports: UserReport[];
  alarmOpened: Record<string, boolean>;
  lastHorizon: HorizonPayload | null;
  lang: Lang;
  backendUrl: string;
  muted: boolean;
  pitch3d: boolean;
  showPazp: boolean;
  showTracks: boolean;
  showCivAdsb: boolean;
  showMilAdsb: boolean;
  showNeptun: boolean;
  showUaAlerts: boolean;
  labelDensity: "low" | "dense";
  places: Place[];
  homeVoiv: string | null;
  /** NOTAM areas, permanent P/R/D/TSA/TRA areas, local alerts (outages + exercises) on the map. */
  notamOn: boolean;
  zonesOn: boolean;
  netOn: boolean;
  gnssOn: boolean;
  balticOn: boolean;
  camerasOn: boolean;
  camKinds: Record<CameraKind, boolean>;
  borderOn: boolean;
  netOutages: NetOutagesSnapshot | null;
  gnss: GnssSnapshot | null;
  pse: PseSnapshot | null;
  baltic: BalticSnapshot | null;
  environment: EnvironmentSnapshot | null;
  border: BorderSnapshot | null;
  context: ContextSnapshot | null;
  feedRevs: FeedRevs;
  setNetOutages: (t: NetOutagesSnapshot | null) => void;
  setGnss: (t: GnssSnapshot | null) => void;
  setPse: (t: PseSnapshot | null) => void;
  setBaltic: (t: BalticSnapshot | null) => void;
  setEnvironment: (t: EnvironmentSnapshot | null) => void;
  setBorder: (t: BorderSnapshot | null) => void;
  setContext: (t: ContextSnapshot | null) => void;
  setFeedRevs: (r: FeedRevs) => void;
  setQuietEnabled: (v: boolean) => void;
  applyLayerPreset: (preset: LayerPreset) => void;
  localOn: boolean;
  localCats: Record<LocalCategory, boolean>;
  /** Gminy with push notifications (by their powiat's level). */
  watchGminy: { id: string; name: string }[];
}

interface Live {
  view: NavId;
  sheet: Sheet;
  selectedAreaId: string | null;
  horizon: HorizonPayload | null;
  loading: boolean;
  offline: boolean;
  error: string | null;
  sample: boolean;
  signalFilter: Record<string, boolean>;
  mapLayers: { events: boolean; sensors: boolean; areas: boolean };
  state: FusionState | null;
  stateAt: number | null;
  connecting: boolean;
  drawer: Drawer;
  selectedVoiv: string | null;
  selectedObj: string | null;
  /** MAPA.UA object opened in the detail panel. */
  selectedUa: string | null;
  uaThreats: UaThreatsSnapshot | null;
  localAlerts: LocalAlertsSnapshot | null;
  airspace: AirspaceSnapshot | null;
  /** NOTAMs under the tapped point (one → details, several → short list). */
  selectedNotams: string[] | null;
  /** Gmina opened in the panel (map click when zoomed in, search, "my location"). */
  selectedGmina: PlaceInfo | null;
  /** Airspace areas under the tap that opened the gmina panel (zoomed in). */
  tapAreas: string[] | null;
  /** Found address / "my location" marker ([lon, lat]). */
  searchPin: [number, number] | null;
  listPanel: ListPanel;
  /** One-shot camera request: frame these bounds ([w, s, e, n]); nonce makes repeats count. */
  focus: { bbox: [number, number, number, number]; nonce: number } | null;
  uaMissilesOn: boolean;
  uaBombsOn: boolean;
  uaDronesOn: boolean;
  /** One-off migration marker: drones/KAB defaults switched on (10.2026). */
  uaDefaults2?: boolean;
  /** Archived route of the selected drone, [lon, lat] pairs, drawn as a highlight. */
  objTrack: [number, number][] | null;
  hoverVoiv: string | null;
  cameraPreset: "default" | "region" | "pl" | "flank" | "all";
  cameraNonce: number;
  historyMode: boolean;
  history: HistoryBundle | null;
  historyIdx: number;
  historyPlaying: boolean;
  historySpeed: 1 | 4 | 12;
  sirenOn: boolean;
  sirenVoiv: string | null;
}

interface Actions {
  setTheme: (theme: ThemePref) => void;
  setReduceMotion: (v: boolean) => void;
  setAreas: (areas: WatchedArea[]) => void;
  addArea: (area: WatchedArea) => void;
  setNotify: (k: "ostrzezenie" | "obserwacja" | "odwolanie", v: boolean) => void;
  setQuiet: (quiet: QuietHours) => void;
  setSourceOn: (id: SourceId | string, v: boolean) => void;
  completeOnboarding: (areas: WatchedArea[], notifyGranted: boolean) => void;
  setNotifyGranted: (v: boolean) => void;
  muteEvent: (id: string, until: number) => void;
  addReport: (r: UserReport) => void;
  withdrawReport: (id: string) => void;
  /** A report queued offline reached the server: it now has the server's id. */
  reportSent: (localId: string, sent: { id: string; withdraw_until?: string }) => void;
  markAlarmOpened: (id: string) => void;
  cacheHorizon: (h: HorizonPayload | null) => void;
  setView: (view: NavId) => void;
  setSheet: (sheet: Sheet) => void;
  setSelectedAreaId: (id: string | null) => void;
  setHorizon: (h: HorizonPayload | null, meta: { loading?: boolean; offline?: boolean; sample?: boolean; error?: string | null }) => void;
  setLoading: (v: boolean) => void;
  setOffline: (v: boolean) => void;
  setError: (v: string | null) => void;
  setSignalFilter: (k: string, v: boolean) => void;
  setMapLayer: (k: "events" | "sensors" | "areas", v: boolean) => void;
  setLang: (lang: Lang) => void;
  setBackendUrl: (url: string) => void;
  setMuted: (v: boolean) => void;
  setPitch3d: (v: boolean) => void;
  setShowPazp: (v: boolean) => void;
  setShowTracks: (v: boolean) => void;
  setShowCivAdsb: (v: boolean) => void;
  setShowMilAdsb: (v: boolean) => void;
  setShowNeptun: (v: boolean) => void;
  setShowUaAlerts: (v: boolean) => void;
  setLabelDensity: (v: "low" | "dense") => void;
  setPlaces: (places: Place[]) => void;
  setHomeVoiv: (id: string | null) => void;
  setDrawer: (d: Drawer) => void;
  setSelectedVoiv: (id: string | null) => void;
  setSelectedObj: (id: string | null) => void;
  setSelectedUa: (id: string | null) => void;
  setUaThreats: (t: UaThreatsSnapshot | null) => void;
  setLocalAlerts: (t: LocalAlertsSnapshot | null) => void;
  setAirspace: (t: AirspaceSnapshot | null) => void;
  setSelectedNotams: (ids: string[] | null) => void;
  setSelectedGmina: (p: PlaceInfo | null) => void;
  setSearchPin: (p: [number, number] | null) => void;
  setListPanel: (p: ListPanel) => void;
  focusOn: (bbox: [number, number, number, number]) => void;
  setOverlay: (k: OverlayKey, v: boolean) => void;
  setCamKind: (k: CameraKind, v: boolean) => void;
  setLocalCat: (k: LocalCategory, v: boolean) => void;
  toggleWatchGmina: (g: { id: string; name: string }) => void;
  setUaLayer: (k: "uaMissilesOn" | "uaBombsOn" | "uaDronesOn", v: boolean) => void;
  setObjTrack: (t: [number, number][] | null) => void;
  setHoverVoiv: (id: string | null) => void;
  setCameraPreset: (p: Live["cameraPreset"]) => void;
  bumpCamera: () => void;
  setLiveState: (s: FusionState) => void;
  setConnecting: (v: boolean) => void;
  setHistory: (h: HistoryBundle | null) => void;
  setHistoryMode: (v: boolean) => void;
  setHistoryIdx: (i: number) => void;
  setHistoryPlaying: (v: boolean) => void;
  setHistorySpeed: (s: 1 | 4 | 12) => void;
  setSiren: (on: boolean, voiv?: string | null) => void;
}

export type Store = Settings & Live & Actions;

export const useStore = create<Store>()(
  persist(
    (set) => ({
      theme: "system",
      reduceMotion: false,
      areas: [],
      notifyOstrzezenie: true,
      notifyObserwacja: false,
      notifyOdwolanie: true,
      quiet: { from: "22:00", to: "06:00" },
      quietEnabled: true,
      sourceOn: { zgloszenia: true, radio_ews: false },
      onboardingDone: false,
      notifyGranted: false,
      mutedEvents: {},
      reports: [],
      alarmOpened: {},
      lastHorizon: null,
      lang: "pl",
      backendUrl: "",
      muted: false,
      pitch3d: false,
      showPazp: false,
      showTracks: true,
      showCivAdsb: true,
      showMilAdsb: true,
      showNeptun: true,
      showUaAlerts: true,
      labelDensity: "dense",
      places: [],
      homeVoiv: null,
      notamOn: true,
      zonesOn: true,
      netOn: true,
      gnssOn: true,
      balticOn: true,
      camerasOn: true,
      camKinds: { city: true, weather: true, road: true },
      borderOn: true,
      netOutages: null,
      gnss: null,
      pse: null,
      baltic: null,
      environment: null,
      border: null,
      context: null,
      feedRevs: {},
      setNetOutages: (netOutages) => set({ netOutages }),
      setGnss: (gnss) => set({ gnss }),
      setPse: (pse) => set({ pse }),
      setBaltic: (baltic) => set({ baltic }),
      setEnvironment: (environment) => set({ environment }),
      setBorder: (border) => set({ border }),
      setContext: (context) => set({ context }),
      setFeedRevs: (feedRevs) => set({ feedRevs }),
      setQuietEnabled: (quietEnabled) => set({ quietEnabled }),
      applyLayerPreset: (preset) =>
        set((s) => {
          if (preset === "air") {
            return {
              showNeptun: true,
              showUaAlerts: true,
              showTracks: true,
              uaMissilesOn: true,
              uaBombsOn: true,
              uaDronesOn: true,
              notamOn: true,
              balticOn: true,
              localOn: false,
              netOn: false,
              gnssOn: false,
              showCivAdsb: false,
              showMilAdsb: true,
            };
          }
          if (preset === "local") {
            return {
              localOn: true,
              localCats: { power: true, water: true, gas: true, exercise: true, meteo: true, hydro: true },
              netOn: true,
              gnssOn: true,
              balticOn: true,
              notamOn: false,
              zonesOn: false,
              showCivAdsb: false,
              showMilAdsb: false,
              uaMissilesOn: s.uaMissilesOn,
            };
          }
          return {
            notamOn: true,
            zonesOn: true,
            gnssOn: true,
            balticOn: true,
            showCivAdsb: true,
            showMilAdsb: true,
            showTracks: true,
            localOn: false,
          };
        }),
      localOn: true,
      watchGminy: [],
      localCats: { power: true, water: true, gas: true, exercise: true, meteo: true, hydro: true },
      view: "horyzont",
      sheet: null,
      selectedAreaId: null,
      horizon: null,
      loading: true,
      offline: false,
      error: null,
      sample: false,
      signalFilter: { official: true, sensor: true, radio: true, reports: true },
      mapLayers: { events: true, sensors: false, areas: false },
      state: null,
      stateAt: null,
      connecting: true,
      drawer: null,
      selectedVoiv: null,
      selectedObj: null,
      selectedUa: null,
      uaThreats: null,
      localAlerts: null,
      airspace: null,
      selectedNotams: null,
      selectedGmina: null,
      searchPin: null,
      tapAreas: null,
      listPanel: null,
      focus: null,
      uaMissilesOn: true,
      uaBombsOn: true,
      uaDronesOn: true,
      objTrack: null,
      hoverVoiv: null,
      cameraPreset: "default",
      cameraNonce: 0,
      historyMode: false,
      history: null,
      historyIdx: 0,
      historyPlaying: false,
      historySpeed: 1,
      sirenOn: false,
      sirenVoiv: null,
      setTheme: (theme) => set({ theme }),
      setReduceMotion: (reduceMotion) => set({ reduceMotion }),
      setAreas: (areas) => set({ areas, selectedAreaId: areas.find((a) => a.primary)?.area.id ?? areas[0]?.area.id ?? null }),
      addArea: (area) =>
        set((s) => {
          if (s.areas.length >= 5) return s;
          if (s.areas.some((a) => a.area.id === area.area.id)) return s;
          const areas = s.areas.length === 0 ? [{ ...area, primary: true }] : [...s.areas, area];
          return { areas, selectedAreaId: s.selectedAreaId ?? areas[0].area.id };
        }),
      setNotify: (k, v) =>
        set(
          k === "ostrzezenie"
            ? { notifyOstrzezenie: v }
            : k === "obserwacja"
              ? { notifyObserwacja: v }
              : { notifyOdwolanie: v }
        ),
      setQuiet: (quiet) => set({ quiet }),
      setSourceOn: (id, v) => set((s) => ({ sourceOn: { ...s.sourceOn, [id]: v } })),
      completeOnboarding: (areas, notifyGranted) =>
        set({
          onboardingDone: true,
          areas,
          notifyGranted,
          selectedAreaId: areas.find((a) => a.primary)?.area.id ?? areas[0]?.area.id ?? null,
          homeVoiv: areas.find((a) => a.area.kind === "wojewodztwo")?.area.id ?? null,
        }),
      setNotifyGranted: (notifyGranted) => set({ notifyGranted }),
      muteEvent: (id, until) => set((s) => ({ mutedEvents: { ...s.mutedEvents, [id]: until } })),
      addReport: (r) => set((s) => ({ reports: [r, ...s.reports] })),
      withdrawReport: (id) =>
        set((s) => ({ reports: s.reports.map((r) => (r.id === id ? { ...r, state: "withdrawn" as const } : r)) })),
      reportSent: (localId, sent) =>
        set((s) => ({ reports: s.reports.map((r) => (r.id === localId ? { ...r, ...sent, state: "sent" as const } : r)) })),
      markAlarmOpened: (id) => set((s) => ({ alarmOpened: { ...s.alarmOpened, [id]: true } })),
      cacheHorizon: (h) => {
        if (h?.sample) return;
        set({ lastHorizon: h });
      },
      setView: (view) => set({ view, sheet: null }),
      setSheet: (sheet) => set({ sheet }),
      setSelectedAreaId: (selectedAreaId) => set({ selectedAreaId, sheet: null }),
      setHorizon: (horizon, meta) =>
        set((s) => ({
          horizon,
          loading: meta.loading ?? false,
          offline: meta.offline ?? s.offline,
          sample: meta.sample ?? horizon?.sample ?? false,
          error: meta.error === undefined ? s.error : meta.error,
          lastHorizon: horizon && !horizon.sample ? horizon : s.lastHorizon,
        })),
      setLoading: (loading) => set({ loading }),
      setOffline: (offline) => set({ offline }),
      setError: (error) => set({ error }),
      setSignalFilter: (k, v) => set((s) => ({ signalFilter: { ...s.signalFilter, [k]: v } })),
      setMapLayer: (k, v) => set((s) => ({ mapLayers: { ...s.mapLayers, [k]: v } })),
      setLang: (lang) => set({ lang }),
      setBackendUrl: (backendUrl) => set({ backendUrl }),
      setMuted: (muted) => set({ muted }),
      setPitch3d: (pitch3d) => set({ pitch3d }),
      setShowPazp: (showPazp) => set({ showPazp }),
      setShowTracks: (showTracks) => set({ showTracks }),
      setShowCivAdsb: (showCivAdsb) => set({ showCivAdsb }),
      setShowMilAdsb: (showMilAdsb) => set({ showMilAdsb }),
      setShowNeptun: (showNeptun) => set({ showNeptun }),
      setShowUaAlerts: (showUaAlerts) => set({ showUaAlerts }),
      setLabelDensity: (labelDensity) => set({ labelDensity }),
      setPlaces: (places) => set({ places }),
      setHomeVoiv: (homeVoiv) => set({ homeVoiv }),
      setDrawer: (drawer) => set({ drawer }),
      // Closing or switching panels also drops the search / "my location" pin.
      setSelectedVoiv: (selectedVoiv) =>
        set({ selectedVoiv, selectedObj: null, selectedUa: null, objTrack: null, selectedNotams: null, selectedGmina: null, listPanel: null, searchPin: null, tapAreas: null }),
      setSearchPin: (searchPin) => set({ searchPin }),
      setSelectedGmina: (selectedGmina) =>
        set((s) => ({
          selectedGmina,
          tapAreas: null,
          selectedVoiv: selectedGmina ? null : s.selectedVoiv,
          selectedObj: null,
          selectedUa: null,
          objTrack: null,
          selectedNotams: null,
          listPanel: null,
        })),
      setSelectedUa: (selectedUa) =>
        set((s) => ({ selectedUa, selectedObj: null, objTrack: null, selectedNotams: null, selectedGmina: null, listPanel: null, selectedVoiv: selectedUa ? null : s.selectedVoiv })),
      setUaThreats: (uaThreats) => set({ uaThreats }),
      setLocalAlerts: (localAlerts) => set({ localAlerts }),
      setAirspace: (airspace) => set({ airspace }),
      setSelectedNotams: (selectedNotams) =>
        set((s) => ({
          selectedNotams: selectedNotams?.length ? selectedNotams : null,
          selectedGmina: null,
          selectedObj: null,
          selectedUa: null,
          objTrack: null,
          selectedVoiv: selectedNotams?.length ? null : s.selectedVoiv,
        })),
      setListPanel: (listPanel) =>
        set((s) => ({
          listPanel,
          ...(listPanel ? { selectedVoiv: null, selectedObj: null, selectedUa: null, selectedNotams: null, selectedGmina: null, objTrack: null } : {}),
          // Opening a list turns its layer on, so the items it names are visible on the map.
          ...(listPanel === "notam" && !s.notamOn ? { notamOn: true } : {}),
          ...(listPanel === "local" && !s.localOn ? { localOn: true } : {}),
        })),
      focusOn: (bbox) => set({ focus: { bbox, nonce: Date.now() } }),
      setOverlay: (k, v) => set({ [k]: v } as Pick<Store, typeof k>),
      setCamKind: (k, v) => set((s) => ({ camKinds: { ...s.camKinds, [k]: v } })),
      toggleWatchGmina: (g) =>
        set((s) => ({
          watchGminy: s.watchGminy.some((x) => x.id === g.id)
            ? s.watchGminy.filter((x) => x.id !== g.id)
            : [...s.watchGminy, g].slice(-8),
        })),
      setLocalCat: (k, v) => set((s) => ({ localCats: { ...s.localCats, [k]: v } })),
      setUaLayer: (k, v) => set({ [k]: v } as Pick<Store, typeof k>),
      setObjTrack: (objTrack) => set({ objTrack }),
      setSelectedObj: (selectedObj) =>
        set((s) => ({ selectedObj, selectedUa: null, objTrack: null, selectedNotams: null, selectedGmina: null, listPanel: null, selectedVoiv: selectedObj ? null : s.selectedVoiv })),
      setHoverVoiv: (hoverVoiv) => set({ hoverVoiv }),
      setCameraPreset: (cameraPreset) => set({ cameraPreset, cameraNonce: Date.now() }),
      bumpCamera: () => set({ cameraNonce: Date.now() }),
      setLiveState: (state) => set({ state, stateAt: Date.now(), connecting: false, offline: false }),
      setConnecting: (connecting) => set({ connecting }),
      setHistory: (history) => set({ history }),
      // Leaving the archive drops the bundle, so the next visit loads current data.
      setHistoryMode: (historyMode) => set({ historyMode, historyPlaying: false, ...(historyMode ? {} : { history: null }) }),
      setHistoryIdx: (historyIdx) => set({ historyIdx }),
      setHistoryPlaying: (historyPlaying) => set({ historyPlaying }),
      setHistorySpeed: (historySpeed) => set({ historySpeed }),
      setSiren: (sirenOn, sirenVoiv = null) => set({ sirenOn, sirenVoiv }),
    }),
    {
      name: "zorya-local-v2",
      partialize: (s) => ({
        theme: s.theme,
        reduceMotion: s.reduceMotion,
        areas: s.areas,
        notifyOstrzezenie: s.notifyOstrzezenie,
        notifyObserwacja: s.notifyObserwacja,
        notifyOdwolanie: s.notifyOdwolanie,
        quiet: s.quiet,
        quietEnabled: s.quietEnabled,
        sourceOn: s.sourceOn,
        onboardingDone: s.onboardingDone,
        notifyGranted: s.notifyGranted,
        mutedEvents: s.mutedEvents,
        reports: s.reports,
        alarmOpened: s.alarmOpened,
        lastHorizon: s.lastHorizon,
        selectedAreaId: s.selectedAreaId,
        lang: s.lang,
        backendUrl: s.backendUrl,
        muted: s.muted,
        pitch3d: s.pitch3d,
        showPazp: s.showPazp,
        uaMissilesOn: s.uaMissilesOn,
        uaBombsOn: s.uaBombsOn,
        uaDronesOn: s.uaDronesOn,
        uaDefaults2: true,
        showTracks: s.showTracks,
        showCivAdsb: s.showCivAdsb,
        showMilAdsb: s.showMilAdsb,
        showNeptun: s.showNeptun,
        showUaAlerts: s.showUaAlerts,
        labelDensity: s.labelDensity,
        places: s.places,
        homeVoiv: s.homeVoiv,
        notamOn: s.notamOn,
        zonesOn: s.zonesOn,
        netOn: s.netOn,
        gnssOn: s.gnssOn,
        balticOn: s.balticOn,
        camerasOn: s.camerasOn,
        camKinds: s.camKinds,
        borderOn: s.borderOn,
        localOn: s.localOn,
        localCats: s.localCats,
        watchGminy: s.watchGminy,
      }),
      // New settings added after a user's first visit must get their defaults, not undefined.
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<Store>;
        const out = {
          ...current,
          ...p,
          localCats: { ...current.localCats, ...(p.localCats ?? {}) },
          camKinds: { ...current.camKinds, ...(p.camKinds ?? {}) },
        };
        // 10.2026: drones and KAB over Ukraine are on by default now (own tracker); older saved "off" values were
        // the previous default, not a choice. Applied once, then the user's toggles stick again.
        if (!(p as { uaDefaults2?: boolean }).uaDefaults2) Object.assign(out, { uaDronesOn: true, uaBombsOn: true, uaDefaults2: true });
        return out;
      },
      onRehydrateStorage: () => (s) => {
        if (s?.lastHorizon?.sample) s.cacheHorizon(null);
      },
    }
  )
);

export function areaRoleLabel(role: AreaRole): string {
  return { dom: "dom", praca: "praca", rodzina: "rodzina", inne: "inne" }[role];
}
