import { s } from "../strings";
import { useStore } from "../store";
import type { AppTab } from "../types";
import { MarkSvg } from "./ui";

/** Compact brand + live diode + 1-tap mode switcher (Mapa | Moja gmina | Zgłoś). */
export function MapHud() {
  const fusion = useStore((x) => x.state);
  const connecting = useStore((x) => x.connecting);
  const offline = useStore((x) => x.offline);
  const appTab = useStore((x) => x.appTab);
  const setAppTab = useStore((x) => x.setAppTab);
  const watchCount = useStore((x) => x.watchGminy.length);

  const degraded =
    !!fusion?.sources?.length &&
    fusion.sources.some((src) => (src.id === "rcb" || src.id === "neptun") && src.diode === "dead");
  const mode = connecting && !fusion ? "wait" : fusion && !offline ? (degraded ? "wait" : "on") : "off";
  const label =
    mode === "on" ? "na żywo" : degraded && !offline ? "część źródeł niedostępna" : mode === "wait" ? "łączenie" : "offline";

  const goTab = (tab: AppTab) => {
    setAppTab(tab);
    const target = tab === "gmina" ? "/app/moja-gmina" : tab === "zglos" ? "/app/zglos" : "/app/mapa";
    if (location.pathname !== target) {
      history.pushState({}, "", target + (tab === "mapa" ? location.search : ""));
    }
  };

  return (
    <div className="map-hud">
      <div className="z-brand-lockup">
        <MarkSvg />
        <div className="z-brand-text">
          <span className="wm">{s("brand.wordmark")}</span>
          <span className="z-brand-sub">CZUWANIE ŚWITU · PL</span>
        </div>
        <span className={`map-diode ${mode}`} title={label} aria-label={label} />
      </div>
      <nav className="z-hud-tabs" aria-label="Widok aplikacji">
        <button type="button" className={appTab === "mapa" ? "on" : ""} onClick={() => goTab("mapa")}>
          Mapa
        </button>
        <button type="button" className={appTab === "gmina" ? "on" : ""} onClick={() => goTab("gmina")}>
          Moja gmina{watchCount > 0 ? ` (${watchCount})` : ""}
        </button>
        <button type="button" className={appTab === "zglos" ? "on" : ""} onClick={() => goTab("zglos")}>
          Zgłoś
        </button>
      </nav>
      <a className="map-info" href="/o-projekcie" title="O projekcie" aria-label="O projekcie">
        i
      </a>
    </div>
  );
}
