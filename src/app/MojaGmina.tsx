import { useEffect, useMemo, useState } from "react";
import { powiatLevels } from "../admin";
import { deleteReport, postReport, ReportRejected } from "../api";
import { fmtDayTime } from "../format";
import { azimuthDeg, haversineKm } from "../lib";
import { LOCAL_META, localKindLabel, localWindow, visibleLocal } from "../overlays";
import { openGmina } from "../place";
import { syncPushSubscription, triggerTestPush } from "../push";
import { shareSituationCard } from "../shareCard";
import { EnergyCompass } from "../components/EnergyCompass";
import { GminaRadar } from "../components/GminaRadar";
import { Last12h } from "../components/Last12h";
import { MarkSvg } from "../components/ui";
import { goView } from "../nav";
import { useStore } from "../store";
import type { AdsbContext, PlaceInfo, SeismicContext, SheltersResponse, StormContext, TrackedObject } from "../types";

const RADIO_BY_VOIV: Record<string, string> = {
  slaskie: "Polskie Radio Katowice — 102,2 / 97,0 MHz",
  malopolskie: "Radio Kraków — 101,6 / 90,0 MHz",
  podkarpackie: "Polskie Radio Rzeszów — 90,5 / 92,0 MHz",
  lubelskie: "Radio Lublin — 102,2 / 89,9 MHz",
  podlaskie: "Polskie Radio Białystok — 99,4 / 98,6 MHz",
  "warminsko-mazurskie": "Radio Olsztyn — 103,2 / 99,6 MHz",
  mazowieckie: "Radio dla Ciebie (RDC) — 101,0 MHz",
  pomorskie: "Radio Gdańsk — 103,7 / 91,1 MHz",
  zachodniopomorskie: "Radio Szczecin — 92,0 / 98,7 MHz",
  dolnoslaskie: "Radio Wrocław — 102,3 / 96,7 MHz",
  wielkopolskie: "Radio Poznań — 100,9 / 91,1 MHz",
  lodzkie: "Radio Łódź — 99,2 MHz",
  opolskie: "Radio Opole — 103,2 / 101,2 MHz",
  swietokrzyskie: "Radio Kielce — 101,4 MHz",
  "kujawsko-pomorskie": "Radio PiK — 100,1 / 100,3 MHz",
  lubuskie: "Radio Zachód — 103,0 / 106,0 MHz",
};

interface SearchHit {
  type: string;
  name: string;
  context: string;
  lat: number;
  lon: number;
  gmina: string | null;
  powiat: string | null;
  voivodeship: string | null;
}

const REPORT_TYPES: { id: "dron_samolot" | "huk" | "syrena" | "dym_pozar" | "brak_pradu" | "inne"; label: string }[] = [
  { id: "dron_samolot", label: "Dron lub niski przelot" },
  { id: "huk", label: "Głośny huk / wybuch" },
  { id: "syrena", label: "Syrena alarmowa" },
  { id: "dym_pozar", label: "Dym lub pożar" },
  { id: "brak_pradu", label: "Nagły brak prądu" },
  { id: "inne", label: "Inny sygnał" },
];

function compassPl(deg: number): string {
  const dirs = ["N (północ)", "NE", "E (wschód)", "SE", "S (południe)", "SW", "W (zachód)", "NW"];
  return dirs[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}

function isApproaching(obj: TrackedObject, targetLat: number, targetLon: number): boolean {
  if (obj.course == null) return false;
  const bearingToTarget = azimuthDeg(obj.lat, obj.lon, targetLat, targetLon);
  const diff = Math.abs((((obj.course - bearingToTarget + 540) % 360) - 180));
  return diff <= 30;
}

export function MojaGmina({ mode = "gmina", webglError = null }: { mode?: "gmina" | "zglos"; webglError?: string | null }) {
  const state = useStore((s) => s.state);
  const offline = useStore((s) => s.offline);
  const stateAt = useStore((s) => s.stateAt);
  const watchGminy = useStore((s) => s.watchGminy);
  const selectedGmina = useStore((s) => s.selectedGmina);
  const toggleWatchGmina = useStore((s) => s.toggleWatchGmina);
  const localAlerts = useStore((s) => s.localAlerts);
  const localCats = useStore((s) => s.localCats);
  const pse = useStore((s) => s.pse);
  const baltic = useStore((s) => s.baltic);
  const env = useStore((s) => s.environment);
  const border = useStore((s) => s.border);
  const ctx = useStore((s) => s.context);
  const backendUrl = useStore((s) => s.backendUrl);

  // Push settings
  const notifyGranted = useStore((s) => s.notifyGranted);
  const setNotifyGranted = useStore((s) => s.setNotifyGranted);
  const notifyOstrzezenie = useStore((s) => s.notifyOstrzezenie);
  const notifyOdwolanie = useStore((s) => s.notifyOdwolanie);
  const setNotify = useStore((s) => s.setNotify);
  const quiet = useStore((s) => s.quiet);
  const setQuiet = useStore((s) => s.setQuiet);
  const quietEnabled = useStore((s) => s.quietEnabled);
  const setQuietEnabled = useStore((s) => s.setQuietEnabled);
  const reports = useStore((s) => s.reports);
  const addReportToStore = useStore((s) => s.addReport);
  const withdrawReportInStore = useStore((s) => s.withdrawReport);

  const [placesMap, setPlacesMap] = useState<Record<string, PlaceInfo>>({});
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [geoBusy, setGeoBusy] = useState(false);
  const [pushMsg, setPushMsg] = useState<string | null>(null);
  const [shelters, setShelters] = useState<SheltersResponse | null>(null);

  // Civic report state
  const [repKind, setRepKind] = useState<(typeof REPORT_TYPES)[number]["id"]>("huk");
  const [repNote, setRepNote] = useState("");
  const [repCoords, setRepCoords] = useState<{ lat: number; lon: number; label: string } | null>(null);
  const [repBusy, setRepBusy] = useState(false);
  const [repFeedback, setRepFeedback] = useState<{
    text: string;
    storm?: StormContext;
    adsb?: AdsbContext;
    seismic?: SeismicContext;
    failed?: boolean;
  } | null>(null);

  const base = (backendUrl || "").replace(/\/$/, "");

  // Resolve PlaceInfo for watched gminy
  useEffect(() => {
    const ids = [...new Set([...watchGminy.map((g) => g.id), ...(selectedGmina ? [selectedGmina.gmina.id] : [])])];
    for (const id of ids) {
      if (placesMap[id]) continue;
      if (selectedGmina?.gmina.id === id) {
        setPlacesMap((m) => ({ ...m, [id]: selectedGmina }));
        continue;
      }
      fetch(`${base}/api/place?gmina=${encodeURIComponent(id)}`)
        .then((r) => (r.ok ? (r.json() as Promise<PlaceInfo>) : null))
        .then((info) => {
          if (info) setPlacesMap((m) => ({ ...m, [id]: info }));
        })
        .catch(() => undefined);
    }
  }, [watchGminy, selectedGmina, base, placesMap]);

  // Default report coordinates from first watched/selected gmina
  useEffect(() => {
    if (repCoords) return;
    const firstId = selectedGmina?.gmina.id || watchGminy[0]?.id;
    const info = firstId ? placesMap[firstId] : null;
    if (info?.gmina.anchor) {
      setRepCoords({ lat: info.gmina.anchor[1], lon: info.gmina.anchor[0], label: `gm. ${info.gmina.name}` });
    }
  }, [placesMap, selectedGmina, watchGminy, repCoords]);

  // Quick typeahead gmina search (local server memory only, zero external trackers)
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setHits([]);
      return;
    }
    const ctl = new AbortController();
    const t = window.setTimeout(() => {
      fetch(`${base}/api/search?mode=quick&q=${encodeURIComponent(q)}`, { signal: ctl.signal })
        .then((r) => (r.ok ? r.json() : { results: [] }))
        .then((d) => setHits(((d.results || []) as SearchHit[]).filter((h) => h.gmina).slice(0, 6)))
        .catch(() => undefined);
    }, 140);
    return () => {
      ctl.abort();
      window.clearTimeout(t);
    };
  }, [query, base]);

  const powMap = useMemo(() => powiatLevels(state), [state]);
  const allLocal = useMemo(() => visibleLocal(localAlerts, localCats), [localAlerts, localCats]);

  const sourcesDegraded = useMemo(() => {
    if (!state?.sources?.length) return false;
    const nep = state.sources.find((s) => s.id === "neptun");
    const rcb = state.sources.find((s) => s.id === "rcb");
    return (nep?.diode === "dead" && rcb?.diode === "dead") || (rcb?.diode === "dead");
  }, [state]);

  const locateMe = (forReport = false) => {
    if (!navigator.geolocation) return;
    setGeoBusy(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const lat = Math.round(pos.coords.latitude * 1000) / 1000;
        const lon = Math.round(pos.coords.longitude * 1000) / 1000;
        try {
          const r = await fetch(`${base}/api/place?lat=${lat}&lon=${lon}`);
          if (r.ok) {
            const info = (await r.json()) as PlaceInfo;
            setPlacesMap((m) => ({ ...m, [info.gmina.id]: info }));
            if (forReport) {
              setRepCoords({ lat, lon, label: `gm. ${info.gmina.name} (zaokrąglone do 500 m)` });
            } else if (!watchGminy.some((g) => g.id === info.gmina.id)) {
              toggleWatchGmina({ id: info.gmina.id, name: info.gmina.name });
            }
          }
        } finally {
          setGeoBusy(false);
        }
      },
      () => setGeoBusy(false),
      { enableHighAccuracy: false, timeout: 8000 }
    );
  };

  const watchedIds = [...new Set([...watchGminy.map((g) => g.id), ...(selectedGmina ? [selectedGmina.gmina.id] : [])])];
  const primaryId = selectedGmina?.gmina.id || watchGminy[0]?.id || null;
  const primaryPlace = primaryId ? placesMap[primaryId] ?? null : null;

  useEffect(() => {
    const anchor = primaryPlace?.gmina?.anchor;
    if (!anchor) return;
    fetch(`${base}/api/shelters?lat=${anchor[1]}&lon=${anchor[0]}&radius=25`)
      .then((r) => (r.ok ? (r.json() as Promise<SheltersResponse>) : null))
      .then((d) => {
        if (d) setShelters(d);
      })
      .catch(() => undefined);
  }, [base, primaryPlace?.gmina.id, primaryPlace?.gmina.anchor]);

  const submitCivicReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!repCoords || repBusy) return;
    setRepBusy(true);
    setRepFeedback(null);
    try {
      const nowIso = new Date().toISOString();
      const res = await postReport({
        kind: repKind,
        observed_at: nowIso,
        location: { lat: repCoords.lat, lon: repCoords.lon, rounded_m: 500 },
        note: repNote.trim().slice(0, 500),
      });
      addReportToStore({
        id: res.id,
        kind: repKind,
        observed_at: nowIso,
        location: { lat: repCoords.lat, lon: repCoords.lon, rounded_m: 500 },
        place_label: repCoords.label,
        note: repNote.trim().slice(0, 500),
        state: res.queued ? "queued" : "sent",
        withdraw_until: res.withdraw_until,
      });
      setRepNote("");
      setRepFeedback({
        text: res.queued
          ? "Brak połączenia. Zgłoszenie czeka na tym urządzeniu i zostanie wysłane, gdy wróci sieć (najpóźniej po 2 godzinach, potem przepada)."
          : "Zgłoszenie przyjęte (współrzędne zaokrąglone do siatki 500 m). Możesz je wycofać w ciągu 10 minut.",
        storm: res.storm_context,
        adsb: res.adsb_context,
        seismic: res.seismic_context,
      });
    } catch (err) {
      if (!(err instanceof ReportRejected)) throw err;
      setRepFeedback({ text: `Serwer nie przyjął zgłoszenia: ${err.message}.`, failed: true });
    } finally {
      setRepBusy(false);
    }
  };

  const radarAt = primaryPlace?.gmina.anchor
    ? { lat: primaryPlace.gmina.anchor[1], lon: primaryPlace.gmina.anchor[0], name: primaryPlace.gmina.name, sample: false }
    : { lat: 52.23, lon: 21.01, name: "Warszawa", sample: true };

  return (
    <div className="z-civic-wrap">
      <div className="z-civic-inner">
        <div className="z-civic-brand print-only">
          <MarkSvg />
          <span className="z-civic-wm">ZORYA</span>
          <span className="z-civic-tag">{mode === "zglos" ? "ZGŁOSZENIE TERENOWE" : "OCHRONA GMINY · PL"}</span>
        </div>
        {webglError && (
          <div className="z-banner warn" role="status">
            <strong>Tryb tekstowy (bez WebGL):</strong> Twoja przeglądarka nie uruchomiła silnika 3D ({webglError}), ale pełny
            monitoring gmin, awarii i powiadomień działa normalnie poniżej.
          </div>
        )}
        {offline && (
          <div className="z-banner warn" role="alert">
            <strong>Tryb offline:</strong> brak połączenia z serwerem — pokazuję ostatni zapisany stan
            {stateAt ? ` z ${fmtDayTime(new Date(stateAt).toISOString())}` : state?.generated_at ? ` z ${fmtDayTime(state.generated_at)}` : ""}.
          </div>
        )}
        {sourcesDegraded && !offline && (
          <div className="z-banner warn" role="alert">
            <strong>Ograniczona widoczność źródeł:</strong> co najmniej jedno główne źródło oficjalne/OSINT nie odpowiada. Brak
            punktów nie oznacza gwarancji spokoju — sprawdzaj Alert RCB i lokalne komunikaty.
          </div>
        )}

        {mode === "zglos" ? (
          <section className="z-card" aria-labelledby="zglos-title">
            <div className="z-card-head">
              <h1 id="zglos-title">Zgłoś obserwację w terenie</h1>
              {!webglError && (
                <button type="button" className="z-btn-ghost" onClick={() => goView("gmina")}>
                  ← Moja gmina
                </button>
              )}
            </div>
            <p className="z-muted">
              Anonimowe zgłoszenie obywatelskie. Serwer automatycznie zaokrągla położenie do siatki <strong>500 m</strong> i chroni
              formularz lekkim obliczeniem kryptograficznym (bez śledzących CAPTCHA). W nagłym zagrożeniu życia dzwoń pod{" "}
              <strong>112</strong>.
            </p>
            <form onSubmit={submitCivicReport} className="z-form">
              <div className="z-kind-grid" role="radiogroup" aria-label="Rodzaj obserwacji">
                {REPORT_TYPES.map((rt) => (
                  <button
                    key={rt.id}
                    type="button"
                    role="radio"
                    aria-checked={repKind === rt.id}
                    className={`z-kind-btn ${repKind === rt.id ? "on" : ""}`}
                    onClick={() => setRepKind(rt.id)}
                  >
                    {rt.label}
                  </button>
                ))}
              </div>

              <div className="z-loc-row">
                <div>
                  <div className="z-label">Miejsce obserwacji (zaokrąglane do 500 m)</div>
                  <div className="z-loc-val">
                    {repCoords ? `${repCoords.label} (${repCoords.lat.toFixed(2)}°N, ${repCoords.lon.toFixed(2)}°E)` : "Wybierz gminę lub użyj GPS"}
                  </div>
                </div>
                <button type="button" className="z-btn" onClick={() => locateMe(true)} disabled={geoBusy}>
                  {geoBusy ? "Szukam…" : "Użyj GPS"}
                </button>
              </div>

              {!repCoords && (
                <div className="z-search-box">
                  <input
                    type="search"
                    placeholder="Wpisz nazwę gminy (np. Chełm, Hrubieszów, Gdańsk)…"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                  {hits.length > 0 && (
                    <div className="z-hits">
                      {hits.map((h) => (
                        <button
                          key={`${h.gmina}-${h.name}`}
                          type="button"
                          className="z-hit"
                          onClick={() => {
                            setRepCoords({ lat: h.lat, lon: h.lon, label: `${h.name} (${h.context})` });
                            setQuery("");
                            setHits([]);
                          }}
                        >
                          <b>{h.name}</b> <span>{h.context}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <label className="z-field">
                <span className="z-label">Krótki opis (opcjonalnie, do 500 znaków — bez danych osobowych i dokładnych adresów)</span>
                <textarea
                  rows={3}
                  maxLength={500}
                  value={repNote}
                  onChange={(e) => setRepNote(e.target.value)}
                  placeholder="Np. kierunek przelotu, dźwięk silnika, liczba obiektów…"
                />
              </label>

              <button type="submit" className="z-btn primary" disabled={!repCoords || repBusy}>
                {repBusy ? "Wysyłanie…" : "Wyślij zgłoszenie"}
              </button>
            </form>

            {repFeedback && (
              <div className={`z-feedback ${repFeedback.failed ? "bad" : ""}`} role="status">
                <p>{repFeedback.text}</p>
                {repFeedback.storm && (
                  <p className="z-storm-note">
                    <strong>Kontekst pogodowy IMGW:</strong> {repFeedback.storm.note_pl}
                  </p>
                )}
                {repFeedback.adsb && (
                  <p className="z-storm-note">
                    <strong>Ruch lotniczy ADS-B:</strong> {repFeedback.adsb.note_pl}
                  </p>
                )}
                {repFeedback.seismic && (
                  <p className="z-storm-note">
                    <strong>Sejsmika EMSC / IGPAS:</strong> {repFeedback.seismic.note_pl}
                  </p>
                )}
              </div>
            )}

            {reports.filter((r) => r.state !== "withdrawn").length > 0 && (
              <div className="z-recent-reports">
                <h3>Twoje ostatnie zgłoszenia na tym urządzeniu</h3>
                {reports
                  .filter((r) => r.state !== "withdrawn")
                  .slice(0, 5)
                  .map((r) => {
                    const canWithdraw = r.state === "queued" || (r.withdraw_until ? new Date(r.withdraw_until).getTime() > Date.now() : false);
                    return (
                      <div key={r.id} className="z-rep-row">
                        <div>
                          <b>{REPORT_TYPES.find((t) => t.id === r.kind)?.label ?? r.kind}</b> · {r.place_label ?? "Polska"} ·{" "}
                          <span className="z-muted">
                            {fmtDayTime(r.observed_at)}
                            {r.state === "queued" ? " · czeka na sieć" : ""}
                          </span>
                          {r.note ? <div className="z-muted">„{r.note}”</div> : null}
                        </div>
                        {canWithdraw && (
                          <button
                            type="button"
                            className="z-btn-ghost"
                            onClick={() => {
                              void deleteReport(r.id);
                              withdrawReportInStore(r.id);
                            }}
                          >
                            Wycofaj
                          </button>
                        )}
                      </div>
                    );
                  })}
              </div>
            )}
          </section>
        ) : (
          <>
            {/* 1. Watched gminy search & quick add */}
            <section className="z-card" aria-labelledby="moja-gmina-title">
              <div className="z-card-head">
                <h1 id="moja-gmina-title">Moja gmina — szybki werdykt</h1>
                <div className="z-head-actions">
                  <button type="button" className="z-btn" onClick={() => locateMe(false)} disabled={geoBusy}>
                    {geoBusy ? "Lokalizuję…" : "Moje położenie"}
                  </button>
                  {!webglError && (
                    <button type="button" className="z-btn-ghost" onClick={() => goView("mapa")}>
                      Otwórz mapę →
                    </button>
                  )}
                </div>
              </div>

              <div className="z-search-box">
                <input
                  type="search"
                  placeholder="Dodaj obserwowaną gminę (np. Dom, Rodzice — wpisz nazwę gminy)…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label="Szukaj gminy do obserwowania"
                />
                {hits.length > 0 && (
                  <div className="z-hits">
                    {hits.map((h) => (
                      <button
                        key={`${h.gmina}-${h.name}`}
                        type="button"
                        className="z-hit"
                        onClick={() => {
                          if (h.gmina && !watchGminy.some((x) => x.id === h.gmina)) {
                            toggleWatchGmina({ id: h.gmina, name: h.name });
                          }
                          setQuery("");
                          setHits([]);
                        }}
                      >
                        <b>+ {h.name}</b> <span>{h.context}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {watchedIds.length === 0 ? (
                <p className="z-empty-hint">
                  Wybierz powyżej swoją gminę (lub kliknij <em>Moje położenie</em>), aby widzieć jednozdaniową ocenę zagrożenia z
                  powietrza, awarie prądu/wody oraz włączyć powiadomienia Push. Wszystko zapisuje się wyłącznie na tym urządzeniu.
                </p>
              ) : (
                <div className="z-gmina-cards">
                  {watchedIds.map((gid) => {
                    const info = placesMap[gid];
                    const name = info?.gmina.name || watchGminy.find((x) => x.id === gid)?.name || gid;
                    const powId = info?.gmina.powiat.id || gid.slice(0, 4);
                    const voivId = info?.voivodeship;
                    const voiv = state?.voivodeships.find((v) => v.id === voivId);
                    const pow = powMap.get(powId);
                    const level = pow?.level ?? voiv?.level ?? "info";
                    const pts = pow?.points ?? voiv?.points ?? 0;
                    const why = pow?.whyPl || voiv?.whyPl || "Brak aktywnych sygnałów o zagrożeniu z powietrza w zasięgu powiatu.";

                    const anchor = info?.gmina.anchor;
                    const nearby =
                      anchor && state?.objects
                        ? state.objects
                            .map((o) => ({
                              o,
                              km: Math.round(haversineKm(anchor[1], anchor[0], o.lat, o.lon)),
                              az: azimuthDeg(anchor[1], anchor[0], o.lat, o.lon),
                              towards: isApproaching(o, anchor[1], anchor[0]),
                            }))
                            .filter((x) => x.km <= 400)
                            .sort((a, b) => a.km - b.km)
                        : [];
                    const closest = nearby[0];

                    const gminaLocal = allLocal.filter(
                      (a) =>
                        a.state === "active" &&
                        ((a.gminy && a.gminy.includes(gid)) || (a.powiaty && a.powiaty.includes(powId)))
                    );
                    const isWatched = watchGminy.some((x) => x.id === gid);

                    return (
                      <article key={gid} className={`z-verdict lv-${level}`}>
                        <div className="z-verdict-top">
                          <div>
                            <span className={`z-pill lv-${level}`}>
                              {level === "priority" ? "PRIORYTET" : level === "watch" ? "UWAGA" : "SPOKÓJ"}
                            </span>
                            <h2 className="z-verdict-title">
                              Gmina {name}{" "}
                              {info?.gmina.powiat.label ? <span className="z-muted">· {info.gmina.powiat.label}</span> : null}
                            </h2>
                          </div>
                          <div className="z-verdict-btns">
                            {!webglError && (
                              <button
                                type="button"
                                className="z-btn-ghost"
                                onClick={() => {
                                  void openGmina({ gmina: gid }, true);
                                  goView("mapa");
                                }}
                              >
                                Na mapie
                              </button>
                            )}
                            <button
                              type="button"
                              className="z-btn-ghost"
                              onClick={() => toggleWatchGmina({ id: gid, name })}
                              title={isWatched ? "Usuń z obserwowanych" : "Obserwuj tę gminę"}
                            >
                              {isWatched ? "Usuń" : "+ Obserwuj"}
                            </button>
                          </div>
                        </div>

                        <p className="z-verdict-sentence">
                          <strong>{pts.toFixed(1).replace(".", ",")} pkt:</strong> {why}
                        </p>

                        {closest && (
                          <p className="z-verdict-obj">
                            Najbliższy śledzony obiekt: <strong>{closest.o.title}</strong> — ok. <strong>{closest.km} km</strong> na{" "}
                            {compassPl(closest.az)}
                            {closest.towards ? (
                              <strong className="z-towards"> · kurs w stronę Twojego powiatu</strong>
                            ) : (
                              " · kurs nie prowadzi bezpośrednio na gminę"
                            )}
                            .
                          </p>
                        )}

                        {level === "priority" && (
                          <div className="z-steps">
                            <strong>Co robić teraz:</strong>
                            <ol>
                              <li>Przejdź do głębi budynku (piwnica, korytarz lub pomieszczenie bez okien).</li>
                              <li>Trzymaj się z dala od szyb i nie obserwuj przelotu z balkonu ani z otwartego terenu.</li>
                              <li>Sprawdzaj oficjalny Alert RCB i RSO — Zorya jest pomocniczym systemem OSINT, nie zastępuje służb.</li>
                            </ol>
                          </div>
                        )}

                        {gminaLocal.length > 0 && (
                          <div className="z-gmina-local">
                            <div className="z-label">Aktywne komunikaty lokalne w gminie / powiecie ({gminaLocal.length}):</div>
                            <ul>
                              {gminaLocal.slice(0, 4).map((a) => (
                                <li key={a.id}>
                                  <span className="mq-dot" style={{ background: LOCAL_META[a.category]?.color ?? "#ccc" }} />{" "}
                                  <b>{a.title}</b> <span className="z-muted">({localKindLabel(a)} · {localWindow(a)})</span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </section>

            <GminaRadar {...radarAt} />
            <Last12h canReplay={!webglError} />

            {/* 2. National Resilience Context: PSE KSE, PAA Radiation, IMGW River Gauges, Baltic */}
            <section className="z-card" aria-labelledby="odpornosc-title">
              <h2 id="odpornosc-title">Odporność krajowa i środowisko</h2>
              <div className="z-resilience-grid">
                <div className="z-res-tile">
                  <div className="z-label">System energetyczny (PSE KSE)</div>
                  <div className="z-res-main">{pse?.ok ? pse.label_pl : "Ładowanie bilansu PSE…"}</div>
                  {pse?.ok && (
                    <div className="z-muted">
                      Zapotrzebowanie {(pse.demand_mw ?? 0).toLocaleString("pl-PL")} MW · generacja{" "}
                      {(pse.generation_mw ?? 0).toLocaleString("pl-PL")} MW · OZE {pse.oze_share_pct ?? 0}%
                    </div>
                  )}
                  {!!pse?.compass?.hours.length && <EnergyCompass compass={pse.compass} />}
                </div>
                <div className="z-res-tile">
                  <div className="z-label">Sytuacja radiacyjna (PAA / PMS)</div>
                  <div className="z-res-main">{env?.radiation?.label_pl ?? "Ładowanie danych…"}</div>
                  <div className="z-muted">
                    Oficjalna mapa Państwowej Agencji Atomistyki:{" "}
                    <a href="https://monitoring.paa.gov.pl/" target="_blank" rel="noopener noreferrer">
                      monitoring.paa.gov.pl
                    </a>
                  </div>
                </div>
                <div className="z-res-tile">
                  <div className="z-label">Wodowskazy IMGW-PIB</div>
                  <div className="z-res-main">
                    {env?.hydro_gauges?.total_gauges
                      ? `Alarmowe: ${env.hydro_gauges.alarm_gauges} · ostrzegawcze: ${env.hydro_gauges.warning_gauges}`
                      : "Monitoring rzek aktywny"}
                  </div>
                  <div className="z-muted">
                    {env?.hydro_gauges?.total_gauges
                      ? `Spośród ${env.hydro_gauges.total_gauges} aktywnych posterunków wodowskazowych`
                      : "Przekroczenia widoczne w warstwie Lokalne → Hydro"}
                  </div>
                </div>
                <div className="z-res-tile">
                  <div className="z-label">Morze Bałtyckie (BHMW / UM / AIS)</div>
                  <div className="z-res-main">
                    {baltic?.ok ? `${baltic.items.length} aktywnych komunikatów morskich` : "Monitoring stref przybrzeżnych"}
                    {baltic?.ais?.configured
                      ? ` · AIS: ${baltic.ais.vessel_count} jednostek${baltic.ais.anomaly_count > 0 ? ` (${baltic.ais.anomaly_count} anomalii)` : ""}`
                      : ""}
                  </div>
                  <div className="z-muted">
                    {baltic?.ais?.anomalies?.length
                      ? baltic.ais.anomalies[0].anomaly_note_pl
                      : "Strzelania, ćwiczenia, strefy zamknięte i nadzór infrastruktury podmorskiej"}
                  </div>
                </div>
                <div className="z-res-tile">
                  <div className="z-label">Jakość powietrza i smugi (GIOŚ / Open-Meteo)</div>
                  <div className="z-res-main">{env?.air?.label_pl ?? "Ładowanie stacji jakości powietrza…"}</div>
                  <div className="z-muted">
                    {env?.air?.stations?.find((st) => st.plume_note_pl)?.plume_note_pl ||
                      (env?.air?.station_count
                        ? `${env.air.station_count} węzłów (PM2.5, PM10, SO₂, NO₂ i wektor wiatru)`
                        : "Korelacja pyłów, pożarów VIIRS i kierunku wiatru")}
                  </div>
                </div>
                <div className="z-res-tile">
                  <div className="z-label">Sejsmika i wstrząsy górnicze (EMSC / IGPAS)</div>
                  <div className="z-res-main">{env?.seismic?.label_pl ?? "Monitoring sejsmiczny aktywny"}</div>
                  <div className="z-muted">
                    {env?.seismic?.items?.length
                      ? `Ostatni: ${env.seismic.items[0].place_name} · M${env.seismic.items[0].mag.toFixed(1).replace(".", ",")} · ${fmtDayTime(env.seismic.items[0].time)}`
                      : "Automatyczna korelacja ze zgłoszeniami huku na Śląsku i w Małopolsce"}
                  </div>
                </div>
                {ctx?.space.enabled && (
                  <div className="z-res-tile">
                    <div className="z-label">Pogoda kosmiczna i GPS (NOAA SWPC)</div>
                    <div className="z-res-main">{ctx.space.label_pl ?? "Brak odczytu indeksu Kp"}</div>
                    <div className="z-muted">
                      {ctx.space.note_pl ? `${ctx.space.note_pl} ` : ""}
                      <a href={ctx.space.url} target="_blank" rel="noopener noreferrer">
                        swpc.noaa.gov
                      </a>
                      {!ctx.space.ok && ctx.space.fetched_at ? ` · dane z ${fmtDayTime(ctx.space.fetched_at)}` : ""}
                    </div>
                  </div>
                )}
                {ctx?.cyber.enabled && (
                  <div className="z-res-tile">
                    <div className="z-label">Cyberbezpieczeństwo (CERT Polska)</div>
                    {ctx.cyber.items.length ? (
                      <ul className="z-em-list">
                        {ctx.cyber.items.slice(0, 3).map((p) => (
                          <li key={p.id}>
                            <a href={p.url} target="_blank" rel="noopener noreferrer">
                              {p.title}
                            </a>{" "}
                            <span className="z-muted">{fmtDayTime(p.at)}</span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <div className="z-muted">{ctx.cyber.ok ? "Brak nowych wpisów z ostatnich 45 dni." : "Brak połączenia z cert.pl."}</div>
                    )}
                    <div className="z-muted">
                      Podejrzany SMS prześlij na <strong>8080</strong>, stronę lub e-mail zgłoś na{" "}
                      <a href="https://incydent.cert.pl/" target="_blank" rel="noopener noreferrer">
                        incydent.cert.pl
                      </a>
                      .
                    </div>
                  </div>
                )}
                <div className="z-res-tile">
                  <div className="z-label">Transport: drogi i kolej (KPD / PKP / RSO)</div>
                  <div className="z-res-main">
                    {border
                      ? `Drogi: ${border.roads.length} utrudnień · Kolej PKP: ${border.rail?.length ?? 0}`
                      : "Monitoring szlaków komunikacyjnych"}
                  </div>
                  <div className="z-muted">
                    {border?.rail?.[0]?.title ||
                      border?.roads?.[0]?.title ||
                      "Brak aktywnych poważnych blokad A/S/DK i magistral PKP PLK"}
                  </div>
                </div>
                <div className="z-res-tile">
                  <div className="z-label">Pas przygraniczny: METAR, przejścia i schrony</div>
                  <div className="z-res-main">
                    {border
                      ? `Przejścia: ${border.crossings.filter((c) => c.status === "open").length} otwarte / ${border.crossings.filter((c) => c.status === "closed").length} zamknięte`
                      : "Monitoring granicy aktywny"}
                  </div>
                  <div className="z-muted">
                    {border?.metar.ok && border.metar.stations.length
                      ? `METAR: ${border.metar.stations
                          .map((m) => `${m.icao} ${m.ceiling_ft != null ? `${m.ceiling_ft} ft` : m.flt_cat || ""}`)
                          .join(" · ")} · `
                      : ""}
                    <a href={border?.shelters_url || "https://schrony.straz.gov.pl/"} target="_blank" rel="noopener noreferrer">
                      Schrony i MDS (PSP) ↗
                    </a>
                  </div>
                </div>
              </div>
            </section>

            {/* 3. Web Push Settings: Quiet Hours, All-Clear, Test Push */}
            <section className="z-card" aria-labelledby="push-title">
              <h2 id="push-title">Powiadomienia Push i cisza nocna</h2>
              <p className="z-muted">
                Powiadomienia działają dla obserwowanych powyżej gmin ({watchGminy.length}/8). Nie wymagają konta.
              </p>
              <div className="z-toggles">
                <label className="z-toggle-row">
                  <input
                    type="checkbox"
                    checked={notifyOstrzezenie}
                    onChange={(e) => {
                      setNotify("ostrzezenie", e.target.checked);
                      void syncPushSubscription();
                    }}
                  />
                  <span>Powiadamiaj o poziomie UWAGA (≥ 2 pkt w powiecie); PRIORYTET (≥ 4 pkt) jest zawsze aktywny</span>
                </label>
                <label className="z-toggle-row">
                  <input
                    type="checkbox"
                    checked={notifyOdwolanie}
                    onChange={(e) => {
                      setNotify("odwolanie", e.target.checked);
                      void syncPushSubscription();
                    }}
                  />
                  <span>Wyślij ciche powiadomienie ODWOŁANIE, gdy po alarmie poziom wróci do spokoju na ≥ 15 minut</span>
                </label>
                <label className="z-toggle-row">
                  <input
                    type="checkbox"
                    checked={quietEnabled}
                    onChange={(e) => {
                      setQuietEnabled(e.target.checked);
                      void syncPushSubscription();
                    }}
                  />
                  <span>
                    Cisza nocna (wstrzymuje nocne powiadomienia UWAGA; <strong>PRIORYTET przebija zawsze</strong>):
                  </span>
                </label>
                {quietEnabled && (
                  <div className="z-quiet-times">
                    <label>
                      Od:{" "}
                      <input
                        type="time"
                        value={quiet.from}
                        onChange={(e) => {
                          setQuiet({ ...quiet, from: e.target.value });
                          void syncPushSubscription();
                        }}
                      />
                    </label>
                    <label>
                      Do:{" "}
                      <input
                        type="time"
                        value={quiet.to}
                        onChange={(e) => {
                          setQuiet({ ...quiet, to: e.target.value });
                          void syncPushSubscription();
                        }}
                      />
                    </label>
                  </div>
                )}
              </div>

              <div className="z-push-actions">
                {!notifyGranted && (
                  <button
                    type="button"
                    className="z-btn primary"
                    onClick={async () => {
                      if (!("Notification" in window)) {
                        setPushMsg("Przeglądarka nie wspiera Web Push (na iOS dodaj Zoryę do ekranu głównego).");
                        return;
                      }
                      const p = await Notification.requestPermission();
                      if (p === "granted") {
                        setNotifyGranted(true);
                        await syncPushSubscription();
                        setPushMsg("Zgoda udzielona — powiadomienia są aktywne.");
                      } else {
                        setPushMsg("Powiadomienia są zablokowane w ustawieniach przeglądarki.");
                      }
                    }}
                  >
                    Włącz powiadomienia na tym urządzeniu
                  </button>
                )}
                <button
                  type="button"
                  className="z-btn"
                  onClick={async () => {
                    setPushMsg("Wysyłam testowe powiadomienie…");
                    const res = await triggerTestPush();
                    setPushMsg(res.ok ? "Wysłano testowe powiadomienie — sprawdź pasek powiadomień." : `Błąd: ${res.error}`);
                  }}
                >
                  Wyślij powiadomienie testowe
                </button>
              </div>
              {pushMsg && <p className="z-push-msg">{pushMsg}</p>}
            </section>

            {/* 3b. Printable Offline 72h Emergency Card + Branded PNG Situation Share */}
            <section className="z-card z-emergency-card" aria-labelledby="karta-awaryjna-title">
              <div className="z-card-head">
                <div>
                  <h2 id="karta-awaryjna-title">Karta awaryjna gminy (Offline / Druk PDF 72h)</h2>
                  <p className="z-muted">
                    {primaryPlace
                      ? `Gmina ${primaryPlace.gmina.name} · ${primaryPlace.gmina.powiat.label} (${state?.voivodeships.find((v) => v.id === primaryPlace.voivodeship)?.name || primaryPlace.voivodeship}) · TERYT ${primaryPlace.gmina.id}`
                      : "Wybierz gminę powyżej, aby dopasować najbliższe SOR/MDS i lokalne pasmo radiowe."}
                  </p>
                </div>
                <div className="z-head-actions no-print">
                  <button type="button" className="z-btn" onClick={() => window.print()}>
                    Drukuj / Zapisz PDF (72h)
                  </button>
                  <button
                    type="button"
                    className="z-btn primary"
                    onClick={() => {
                      const powRow = primaryPlace ? powMap.get(primaryPlace.gmina.powiat.id) : undefined;
                      const voivRow = primaryPlace ? state?.voivodeships.find((v) => v.id === primaryPlace.voivodeship) : undefined;
                      void shareSituationCard(
                        primaryPlace
                          ? {
                              gminaName: primaryPlace.gmina.name,
                              powiatLabel: primaryPlace.gmina.powiat.label,
                              gminaLevel: powRow?.level ?? voivRow?.level ?? "info",
                              gminaPoints: powRow?.points ?? voivRow?.points ?? 0,
                            }
                          : undefined
                      );
                    }}
                  >
                    Udostępnij kartę sytuacji (PNG)
                  </button>
                </div>
              </div>

              <div className="z-emergency-grid">
                <div className="z-res-tile">
                  <div className="z-label">Najbliższe SOR i miejsca schronienia (MDS)</div>
                  {shelters?.items?.length ? (
                    <ul className="z-em-list">
                      {shelters.items.slice(0, 5).map((sh) => (
                        <li key={sh.id}>
                          <b>{sh.name}</b> ({sh.dist_km} km) — <span className="z-muted">{sh.address || sh.kind}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <div className="z-muted">
                      {primaryPlace
                        ? "Brak punktów w promieniu 25 km lub brak połączenia — sprawdź rejestr PSP."
                        : "Wyszukaj gminę, aby wyświetlić najbliższe punkty ratunkowe."}
                    </div>
                  )}
                  <div className="z-muted">
                    Oficjalna mapa schronów PSP:{" "}
                    <a href={shelters?.official_url || "https://schrony.straz.gov.pl/"} target="_blank" rel="noopener noreferrer">
                      schrony.straz.gov.pl ↗
                    </a>
                  </div>
                </div>

                <div className="z-res-tile">
                  <div className="z-label">Awaryjny nasłuch radiowy (bez internetu)</div>
                  <div className="z-res-main">
                    {primaryPlace ? RADIO_BY_VOIV[primaryPlace.voivodeship] || "Regionalne Polskie Radio FM" : "Wybierz gminę dla częstotliwości FM"}
                  </div>
                  <div className="z-muted">
                    Ogólnopolskie fale długie (cały kraj, na wypadek awarii nadajników FM/sieci):{" "}
                    <strong>Polskie Radio Jedynka — 225 kHz LW</strong>
                  </div>
                  <div className="z-label" style={{ marginTop: 6 }}>Numery alarmowe i służby</div>
                  <div className="z-muted">
                    <strong>112</strong> alarmowy · <strong>999</strong> pogotowie · <strong>998</strong> straż · <strong>997</strong> policja ·{" "}
                    <strong>991</strong> prąd · <strong>992</strong> gaz · <strong>993</strong> ciepło · <strong>994</strong> woda ·{" "}
                    <strong>987</strong> WCZK
                  </div>
                </div>

                <div className="z-res-tile">
                  <div className="z-label">Checklista gotowości na 72 godziny</div>
                  <ul className="z-em-list">
                    <li>Woda pitna: min. 3 litry na osobę na dobę + tabletki do uzdatniania</li>
                    <li>Radio na baterie (FM + 225 kHz) i naładowany powerbank</li>
                    <li>Apteczka, leki stałe na 7 dni, opatrunki i maseczki FFP2</li>
                    <li>Dokumenty w wodoodpornej teczce + gotówka w niskich nominałach</li>
                    <li>Latarka, zapas baterii, zapalniczka i gwizdek sygnalizacyjny</li>
                    <li>Żywność niewymagająca gotowania i zasilania elektrycznego</li>
                  </ul>
                </div>
              </div>
            </section>

            {/* 4. Compact 16-voivodeship overview table (works 100% without WebGL) */}
            {state?.voivodeships && (
              <section className="z-card" aria-labelledby="woj-table-title">
                <h2 id="woj-table-title">Wszystkie województwa ({fmtDayTime(state.generated_at)})</h2>
                <div className="z-voiv-grid">
                  {[...state.voivodeships]
                    .sort((a, b) => b.points - a.points || a.eastRank - b.eastRank)
                    .map((v) => (
                      <div key={v.id} className={`z-voiv-cell lv-${v.level}`}>
                        <div className="z-voiv-row">
                          <b>{v.name}</b>
                          <span>{v.points.toFixed(1).replace(".", ",")} pkt</span>
                        </div>
                        <div className="z-muted">{v.whyPl || "spokój"}</div>
                      </div>
                    ))}
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
