import { Component, useEffect, type ReactNode } from "react";
import { fmtDayTime } from "../format";
import { openGmina } from "../place";
import { s } from "../strings";
import { useStore } from "../store";
import { useShallow } from "zustand/react/shallow";
import { uaCounts, uaDrawn } from "../mapaua";
import { nearUkraine, useUaAreaReady } from "../map/uaArea";
import { MapCanvas } from "../map/MapCanvas";
import { MapHud } from "../components/Chrome";
import { MarkSvg } from "../components/ui";
import { MapDetail } from "../components/MapDetail";
import { MapFooter } from "../components/MapFooter";
import { MapLayers, QuickChips } from "../components/MapLayers";
import { MapSearch } from "../components/MapSearch";
import { ReplayBar } from "../components/ReplayBar";
import { visibleLocal } from "../overlays";
import { StarlinkMapPanel } from "../components/StarlinkMapPanel";
import { MojaGmina } from "./MojaGmina";

class MapErrorBoundary extends Component<{ children: ReactNode }, { err: string | null }> {
  state = { err: null as string | null };
  static getDerivedStateFromError(err: Error) {
    return { err: err.message || "WebGL niedostępny" };
  }
  render() {
    if (this.state.err) {
      return (
        <div className="civic-fallback">
          <MapHud />
          <MojaGmina mode="gmina" webglError={this.state.err} />
        </div>
      );
    }
    return this.props.children;
  }
}

export function Mapa() {
  const connecting = useStore((x) => x.connecting);
  const offline = useStore((x) => x.offline);
  const stateAt = useStore((x) => x.stateAt);
  const fusion = useStore((x) => x.state);
  const historyMode = useStore((x) => x.historyMode);
  const notams = useStore((x) => x.airspace?.notam.items.length ?? 0);
  const local = useStore((x) => visibleLocal(x.localAlerts, x.localCats).length);
  const pse = useStore((x) => x.pse);

  // Deep link from a push notification or a shared link: /app/mapa?g=<gmina TERYT>.
  useEffect(() => {
    const g = new URLSearchParams(location.search).get("g");
    if (g && /^\d{6,7}$/.test(g)) void openGmina({ gmina: g }, true);
  }, []);

  const ua = fusion ? fusion.ua_alerts.filter((a) => a.active).length : 0;
  useUaAreaReady();
  const uaOn = useStore(useShallow((x) => ({ missile: x.uaMissilesOn, bomb: x.uaBombsOn, drone: x.uaDronesOn })));
  const uaSnap = useStore((x) => x.uaThreats);
  const uaLive = uaCounts(uaDrawn(uaSnap?.objects, uaOn, nearUkraine)).units;

  const deadSources = (fusion?.sources ?? []).filter((src) => (src.id === "rcb" || src.id === "neptun") && src.diode === "dead");

  return (
    <main className={`map live-map ${historyMode ? "is-replay" : ""}`} aria-label={s("map.a11y")}>
      <MapErrorBoundary>
        <MapCanvas />
        <div className="map-ui">
          <MapHud />
          <div className="map-ui-left">
            <MapSearch />
            <QuickChips />
            {(offline || deadSources.length > 0) && !historyMode && (
              <div className="z-map-warn" role="status">
                {offline
                  ? `Tryb offline — ostatni odebrany stan${stateAt ? ` z ${fmtDayTime(new Date(stateAt).toISOString())}` : ""}`
                  : `Ograniczona widoczność źródeł (${deadSources.map((d) => d.id.toUpperCase()).join(", ")}) — sprawdzaj Alert RCB`}
              </div>
            )}
            <MapDetail />
          </div>
          <div className="map-ui-right">
            <StarlinkMapPanel />
            <MapLayers />
          </div>
        </div>
        <ReplayBar />
        {fusion && (
          <MapFooter
            time={fmtDayTime(fusion.generated_at)}
            main={`W locie nad Ukrainą: ${uaLive} · alarmy UA: ${ua}`}
            more={
              `NEPTUN ${fusion.objects.length} · ADS-B ${fusion.adsb.length} · NOTAM ${notams} · lokalne ${local}` +
              (pse?.ok && pse.demand_mw ? ` · KSE ${(pse.demand_mw / 1000).toFixed(1).replace(".", ",")} GW` : "")
            }
          />
        )}
      </MapErrorBoundary>
      {connecting && !fusion && (
        <div className="z-brand-splash" role="status" aria-live="polite">
          <div className="z-splash-ring">
            <MarkSvg />
          </div>
          <div className="z-splash-wm">{s("brand.wordmark")}</div>
          <div className="z-splash-sub">{s("home.loading")}</div>
        </div>
      )}
    </main>
  );
}
