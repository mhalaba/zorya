import { useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useStore } from "../store";
import { MAPAUA_URL, NEPTUN_URL, uaCounts, uaDrawn } from "../mapaua";
import { nearUkraine, useUaAreaReady } from "../map/uaArea";
import { GNSS_COLORS, GPSJAM_URL, IODA_URL, LOCAL_META, LOCAL_ORDER, NET_COLORS, visibleLocal } from "../overlays";
import { shareSituationCard } from "../shareCard";
import type { CameraKind, LocalCategory } from "../types";

/** Always-visible shortcuts: NOTAM list, local alerts list, and 12 h Replay toggle. */
export function QuickChips() {
  const air = useStore((s) => s.airspace);
  const local = useStore((s) => s.localAlerts);
  const cats = useStore((s) => s.localCats);
  const panel = useStore((s) => s.listPanel);
  const open = useStore((s) => s.setListPanel);
  const historyMode = useStore((s) => s.historyMode);
  const setHistoryMode = useStore((s) => s.setHistoryMode);
  const notams = air?.notam.enabled ? air.notam.items : null;
  const zones = notams?.filter((n) => n.map).length ?? 0;
  const loc = visibleLocal(local, cats);
  const active = loc.filter((a) => a.state === "active").length;
  return (
    <div className="map-quick" role="group" aria-label="Przestrzeń powietrzna, alerty lokalne i archiwum">
      {notams && (
        <button
          type="button"
          className={`mq-chip ${panel === "notam" ? "on" : ""}`}
          aria-pressed={panel === "notam"}
          onClick={() => open(panel === "notam" ? null : "notam")}
          title={air?.notam.ok ? `Przestrzeń FIR EPWW: ${air.notam.source}` : `NOTAM: brak świeżych danych (${air?.notam.error ?? "?"})`}
        >
          <span className="mq-ic notam" aria-hidden="true" />
          NOTAM <b>{notams.length}</b>
          {zones > 0 && <span className="mq-sub">· {zones} stref</span>}
          {!air?.notam.ok && <span className="mq-warn" aria-label="dane nieaktualne">!</span>}
        </button>
      )}
      <button
        type="button"
        className={`mq-chip ${panel === "local" ? "on" : ""}`}
        aria-pressed={panel === "local"}
        onClick={() => open(panel === "local" ? null : "local")}
        title="Awarie i planowane wyłączenia prądu (Tauron, PGE, Energa, Enea), wody, gazu, ćwiczenia oraz IMGW"
      >
        {LOCAL_ORDER.filter((c) => loc.some((a) => a.categories.includes(c))).map((c) => (
          <span key={c} className="mq-dot" style={{ background: LOCAL_META[c].color }} aria-hidden="true" />
        ))}
        Lokalne <b>{loc.length}</b>
        {active > 0 && <span className="mq-sub">· {active} trwa</span>}
      </button>
      <button
        type="button"
        className={`mq-chip ${historyMode ? "on" : ""}`}
        aria-pressed={historyMode}
        onClick={() => setHistoryMode(!historyMode)}
        title="Odtwórz przebieg ostatnich 12 godzin na mapie"
      >
        Archiwum 12h
      </button>
      <button
        type="button"
        className="mq-chip"
        onClick={() => void shareSituationCard()}
        title="Pobierz lub udostępnij grafikę PNG z bieżącą sytuacją Zorya"
      >
        Karta PNG
      </button>
    </div>
  );
}

/** Layer menu with 1-tap presets, airspace (NOTAM/AUP/DRA), Baltic BHMW, local alerts, ADS-B, IODA & GNSS/Spoofing. */
export function MapLayers() {
  const snap = useStore((s) => s.uaThreats);
  const air = useStore((s) => s.airspace);
  const local = useStore((s) => s.localAlerts);
  const net = useStore((s) => s.netOutages);
  const gnss = useStore((s) => s.gnss);
  const baltic = useStore((s) => s.baltic);
  const pse = useStore((s) => s.pse);
  const env = useStore((s) => s.environment);
  const border = useStore((s) => s.border);
  const adsbCount = useStore((s) => s.state?.adsb.length ?? 0);

  const st = useStore(
    useShallow((s) => ({
      notamOn: s.notamOn,
      zonesOn: s.zonesOn,
      localOn: s.localOn,
      netOn: s.netOn,
      gnssOn: s.gnssOn,
      balticOn: s.balticOn,
      camerasOn: s.camerasOn,
      camKinds: s.camKinds,
      borderOn: s.borderOn,
      showCivAdsb: s.showCivAdsb,
      showMilAdsb: s.showMilAdsb,
      localCats: s.localCats,
      uaMissilesOn: s.uaMissilesOn,
      uaBombsOn: s.uaBombsOn,
      uaDronesOn: s.uaDronesOn,
      setOverlay: s.setOverlay,
      setCamKind: s.setCamKind,
      setLocalCat: s.setLocalCat,
      setUaLayer: s.setUaLayer,
      setListPanel: s.setListPanel,
      setShowCivAdsb: s.setShowCivAdsb,
      setShowMilAdsb: s.setShowMilAdsb,
      applyLayerPreset: s.applyLayerPreset,
    }))
  );
  const [open, setOpen] = useState(false);
  useUaAreaReady();

  const all = uaCounts(uaDrawn(snap?.objects, { missile: true, bomb: true, drone: true }, nearUkraine));
  const drawn = uaCounts(uaDrawn(snap?.objects, { missile: st.uaMissilesOn, bomb: st.uaBombsOn, drone: st.uaDronesOn }, nearUkraine));
  const nm = all.missile;
  const nb = all.bomb;
  const nd = all.drone;
  const uaOn = !!snap?.enabled && (st.uaMissilesOn || st.uaBombsOn || st.uaDronesOn);
  const notamZones = air?.notam.items.filter((n) => n.map).length ?? 0;
  const allLocal = (local?.items ?? []).filter((a) => a.state !== "ended");
  const nLocal = (c: LocalCategory) => allLocal.filter((a) => a.categories.includes(c)).length;
  const spoofCells = gnss?.live.spoof_cells ?? 0;

  return (
    <>
      <div className="ua-layers">
        <button type="button" className="ua-layers-btn" aria-expanded={open} onClick={() => setOpen((x) => !x)} title="Warstwy mapy">
          Warstwy{nm ? ` · ${nm} rak.` : ""}
        </button>
        {open && (
          <div className="ua-layers-pop" role="group" aria-label="Warstwy mapy">
            <div className="ly-h">Szybkie profile warstw</div>
            <div className="z-presets">
              <button type="button" onClick={() => st.applyLayerPreset("air")} title="Tylko zagrożenia powietrzne i strefy">
                Powietrze
              </button>
              <button type="button" onClick={() => st.applyLayerPreset("local")} title="Prąd, woda, IMGW, internet i GPS">
                Odporność lokalna
              </button>
              <button type="button" onClick={() => st.applyLayerPreset("aviation")} title="ADS-B, NOTAM/AUP, Bałtyk i GPS">
                Lotnictwo i WRE
              </button>
            </div>

            <div className="ly-h">Przestrzeń powietrzna i Bałtyk</div>
            {air?.notam.enabled !== false && (
              <label>
                <input type="checkbox" checked={st.notamOn} onChange={(e) => st.setOverlay("notamOn", e.target.checked)} />
                <span className="ua-sw notam" /> Strefy NOTAM / AUP / DRA <span className="muted">{notamZones}</span>
              </label>
            )}
            {air?.zones.enabled && (
              <label>
                <input type="checkbox" checked={st.zonesOn} onChange={(e) => st.setOverlay("zonesOn", e.target.checked)} />
                <span className="ua-sw zone" /> Strefy stałe P/R/D/TSA/TRA <span className="muted">{air.zones.items.length}</span>
              </label>
            )}
            <label>
              <input type="checkbox" checked={st.balticOn} onChange={(e) => st.setOverlay("balticOn", e.target.checked)} />
              <span className="ua-sw" style={{ background: "#38BDF8" }} /> Bałtyk (BHMW / UM / AIS){" "}
              <span className="muted">
                {baltic?.items.length ?? 0}
                {(baltic?.ais?.anomaly_count ?? 0) > 0 ? ` · ${baltic!.ais!.anomaly_count} AIS⚠` : ""}
              </span>
            </label>
            <label>
              <input type="checkbox" checked={st.showMilAdsb} onChange={(e) => st.setShowMilAdsb(e.target.checked)} />
              <span className="ua-sw" style={{ background: "#E0A100" }} /> ADS-B wojskowe / państwowe
            </label>
            <label>
              <input type="checkbox" checked={st.showCivAdsb} onChange={(e) => st.setShowCivAdsb(e.target.checked)} />
              <span className="ua-sw" style={{ background: "#9AA8B8" }} /> ADS-B cywilne <span className="muted">{adsbCount}</span>
            </label>
            <button type="button" className="ly-link" onClick={() => (setOpen(false), st.setListPanel("notam"))}>
              Lista NOTAM / AUP ({air?.notam.items.length ?? 0}) →
            </button>

            <div className="ly-h">Kamery i pas przygraniczny</div>
            <label title="Wyłącznie publiczne kamery cywilne — automatycznie wstrzymywane podczas alarmu (OPSEC)">
              <input type="checkbox" checked={st.camerasOn} onChange={(e) => st.setOverlay("camerasOn", e.target.checked)} />
              <span className="ua-sw" style={{ background: "#9AA8B8" }} /> Kamery publiczne (auto-OPSEC){" "}
              <span className="muted">
                {border?.cameras.length ?? 0}
                {border && border.cameras_blackout > 0 ? ` · ${border.cameras_blackout} wstrzym.` : ""}
              </span>
            </label>
            {st.camerasOn && (
              <div className="z-cam-kinds">
                {(
                  [
                    ["city", "Miejskie"],
                    ["weather", "Pogodowe/Górskie"],
                    ["road", "Drogowe"],
                  ] as [CameraKind, string][]
                ).map(([kind, label]) => (
                  <label key={kind} className="z-cam-kind-chip">
                    <input
                      type="checkbox"
                      checked={st.camKinds?.[kind] !== false}
                      onChange={(e) => st.setCamKind(kind, e.target.checked)}
                    />
                    <span>{label}</span>
                    <span className="muted">
                      {(border?.cameras ?? []).filter((c) => c.kind === kind).length}
                    </span>
                  </label>
                ))}
              </div>
            )}
            <label title="Przejścia graniczne UA/BY/RU oraz strefa buforowa MSWiA">
              <input type="checkbox" checked={st.borderOn} onChange={(e) => st.setOverlay("borderOn", e.target.checked)} />
              <span className="ua-sw" style={{ background: "#22C55E" }} /> Przejścia i strefa buforowa{" "}
              <span className="muted">{border?.crossings.length ?? 0}</span>
            </label>

            <div className="ly-h">Lokalne: Tauron, PGE, Energa, Enea, RSO, IMGW</div>
            <label>
              <input type="checkbox" checked={st.localOn} onChange={(e) => st.setOverlay("localOn", e.target.checked)} />
              Pokaż na mapie <span className="muted">{allLocal.length}</span>
            </label>
            <div className="ly-cats">
              {LOCAL_ORDER.map((c) => (
                <label key={c} className="ly-cat">
                  <input type="checkbox" checked={st.localCats[c]} onChange={(e) => st.setLocalCat(c, e.target.checked)} />
                  <span className="ua-sw" style={{ background: LOCAL_META[c].color }} /> {LOCAL_META[c].short}{" "}
                  <span className="muted">{nLocal(c)}</span>
                </label>
              ))}
            </div>
            <button type="button" className="ly-link" onClick={() => (setOpen(false), st.setListPanel("local"))}>
              Lista alertów lokalnych →
            </button>

            {(net?.enabled !== false || gnss?.enabled !== false) && <div className="ly-h">Internet i GPS (jamming + spoofing)</div>}
            {net?.enabled !== false && (
              <label title="IODA (Georgia Tech): spadki tras BGP, aktywnego sondowania i ruchu w ostatnich 24 h">
                <input type="checkbox" checked={st.netOn} onChange={(e) => st.setOverlay("netOn", e.target.checked)} />
                <span className="ua-sw" style={{ background: NET_COLORS[3] }} /> Awarie internetu{" "}
                <span className="muted">{net?.items.filter((i) => i.active).length ?? 0} trwa / {net?.items.length ?? 0}</span>
              </label>
            )}
            {gnss?.enabled !== false && (
              <label title={gnss?.method}>
                <input type="checkbox" checked={st.gnssOn} onChange={(e) => st.setOverlay("gnssOn", e.target.checked)} />
                <span className="ua-sw" style={{ background: GNSS_COLORS.high }} /> Zakłócenia GPS{" "}
                <span className="muted">
                  {gnss?.daily.cells ?? 0} dob. · {gnss?.live.hot_cells ?? 0} żywo{spoofCells > 0 ? ` · ${spoofCells} spoof` : ""}
                </span>
              </label>
            )}
            {(st.netOn || st.gnssOn) && (
              <div className="tiny ly-legend">
                {st.netOn && (
                  <div>
                    Internet: <span className="mq-dot" style={{ background: NET_COLORS[1] }} /> drobne{" "}
                    <span className="mq-dot" style={{ background: NET_COLORS[2] }} /> wyraźne{" "}
                    <span className="mq-dot" style={{ background: NET_COLORS[3] }} /> poważne, pierścień = trwa
                  </div>
                )}
                {st.gnssOn && (
                  <div>
                    GPS: <span className="mq-dot" style={{ background: GNSS_COLORS.low }} /> 2–10%{" "}
                    <span className="mq-dot" style={{ background: GNSS_COLORS.high }} /> &gt;10% (wczoraj){" "}
                    <span className="mq-dot" style={{ background: GNSS_COLORS.live }} /> na żywo · fiolet = podejrzenie spoofingu
                  </div>
                )}
              </div>
            )}

            {snap?.enabled !== false && (
              <>
                <div className="ly-h">Nad Ukrainą (własny silnik Zorya)</div>
                <label>
                  <input type="checkbox" checked={st.uaMissilesOn} onChange={(e) => st.setUaLayer("uaMissilesOn", e.target.checked)} />
                  <span className="ua-sw cruise" /> Rakiety <span className="muted">{nm}</span>
                </label>
                <label>
                  <input type="checkbox" checked={st.uaBombsOn} onChange={(e) => st.setUaLayer("uaBombsOn", e.target.checked)} />
                  <span className="ua-sw bomb" /> Bomby KAB <span className="muted">{nb}</span>
                </label>
                <label>
                  <input type="checkbox" checked={st.uaDronesOn} onChange={(e) => st.setUaLayer("uaDronesOn", e.target.checked)} />
                  <span className="ua-sw drone" /> Drony <span className="muted">{nd}</span>
                </label>
              </>
            )}

            <div className="tiny">
              {pse?.ok ? `KSE (PSE): ${pse.label_pl} (${pse.demand_mw} MW, OZE ${pse.oze_share_pct}%). ` : ""}
              {env?.radiation ? `Radiacja: ${env.radiation.label_pl}. ` : ""}
              {border?.metar.ok && border.metar.stations.length
                ? `METAR: ${border.metar.stations.map((m) => `${m.icao} ${m.flt_cat || ""}`).join(" · ")}. `
                : ""}
              {air && !air.notam.ok && air.notam.enabled ? `NOTAM: brak świeżych danych (${air.notam.error}). ` : ""}
              {snap?.ok === false ? `Ukraina: brak świeżych danych${snap.error ? ` (${snap.error})` : ""}. ` : ""}
              {snap?.sources ? `Ukraina na mapie: ${drawn.objects} znaczników (własne ${drawn.own}, MAPA.UA ${drawn.mapaua}), w locie ${drawn.units}. ` : ""}
              Warstwy informacyjne — nie zmieniają poziomu zagrożenia województw.
            </div>
          </div>
        )}
      </div>
      {((st.netOn && net?.enabled) || (st.gnssOn && gnss?.enabled)) && (
        <div className="ua-attr net-attr">
          {st.netOn && net?.enabled && (
            <>
              Internet:{" "}
              <a href={IODA_URL} target="_blank" rel="noopener noreferrer">IODA, Georgia Tech</a>
              {net.cloudflare.enabled ? " · Cloudflare Radar (CC BY-NC 4.0)" : ""}.{" "}
            </>
          )}
          {st.gnssOn && gnss?.enabled && (
            <>
              GPS:{" "}
              <a href={GPSJAM_URL} target="_blank" rel="noopener noreferrer">gpsjam.org</a> (ADS-B Exchange) ·{" "}
              <a href="https://adsb.lol" target="_blank" rel="noopener noreferrer">adsb.lol</a> (ODbL) ·{" "}
              <a href="https://adsb.fi" target="_blank" rel="noopener noreferrer">adsb.fi</a>
            </>
          )}
        </div>
      )}
      {uaOn && (
        <div className="ua-attr">
          Źródło: własny silnik Zorya (kanały Telegram z rejestru{" "}
          <a href={NEPTUN_URL} target="_blank" rel="noopener noreferrer">
            NEPTUN
          </a>
          ) · uzupełnienie:{" "}
          <a href={MAPAUA_URL} target="_blank" rel="noopener noreferrer">
            MAPA.UA
          </a>
          <span className="ua-note">Szacunkowe pozycje z komunikatów, to nie jest oficjalne ostrzeżenie.</span>
        </div>
      )}
    </>
  );
}
