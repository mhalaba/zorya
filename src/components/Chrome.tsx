import { goView, usePath, viewOf, type AppView } from "../nav";
import { s } from "../strings";
import { useStore } from "../store";
import { MarkSvg } from "./ui";

const ICON: Record<AppView, string> = {
  mapa: "M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2ZM9 4v14M15 6v14",
  gmina: "M4 11 12 4l8 7M6 10v10h12V10M10 20v-6h4v6",
  zglos: "M4 10v4h3l8 5V5l-8 5H4ZM18 9.5a4 4 0 0 1 0 5",
};

function ViewButtons({ icons = false }: { icons?: boolean }) {
  const view = viewOf(usePath());
  const watchCount = useStore((x) => x.watchGminy.length);
  const items: [AppView, string][] = [
    ["mapa", "Mapa"],
    ["gmina", `Moja gmina${watchCount > 0 ? ` (${watchCount})` : ""}`],
    ["zglos", "Zgłoś"],
  ];
  return (
    <>
      {items.map(([id, label]) => (
        <button key={id} type="button" className={view === id ? "on" : ""} aria-current={view === id ? "page" : undefined} onClick={() => goView(id)}>
          {icons && (
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d={ICON[id]} />
            </svg>
          )}
          <span>{label}</span>
        </button>
      ))}
    </>
  );
}

/** Bottom navigation on phones; wider screens have the same buttons in the HUD. */
export function TabBar() {
  return (
    <nav className="z-tabbar" aria-label="Widok aplikacji">
      <ViewButtons icons />
    </nav>
  );
}

/** Compact brand + live diode + view switcher (Mapa | Moja gmina | Zgłoś). */
export function MapHud() {
  const fusion = useStore((x) => x.state);
  const connecting = useStore((x) => x.connecting);
  const offline = useStore((x) => x.offline);

  const degraded =
    !!fusion?.sources?.length &&
    fusion.sources.some((src) => (src.id === "rcb" || src.id === "neptun") && src.diode === "dead");
  const mode = connecting && !fusion ? "wait" : fusion && !offline ? (degraded ? "wait" : "on") : "off";
  const label =
    mode === "on" ? "na żywo" : degraded && !offline ? "część źródeł niedostępna" : mode === "wait" ? "łączenie" : "offline";

  return (
    <div className="map-hud">
      <div className="z-brand-lockup">
        <MarkSvg />
        <div className="z-brand-text">
          <span className="wm">{s("brand.wordmark")}</span>
          <span className="z-brand-sub">CZUWANIE ŚWITU · PL</span>
        </div>
        <span className={`map-diode ${mode}`} role="img" title={label} aria-label={label} />
      </div>
      <nav className="z-hud-tabs" aria-label="Widok aplikacji">
        <ViewButtons />
      </nav>
      <a className="map-info" href="/o-projekcie" title="O projekcie" aria-label="O projekcie">
        <span>i</span>
      </a>
    </div>
  );
}
