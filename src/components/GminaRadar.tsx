import { useEffect, useMemo, useState } from "react";
import { nearUkraine, useUaAreaReady } from "../map/uaArea";
import { blipsAround, directionPl, outlinePath, polar, type BlipKind } from "../radar";
import { useStore } from "../store";

const R = 100;
const RANGES = [150, 400, 1000];
const COLOR: Record<BlipKind, string> = { missile: "#FF6157", bomb: "#F0783A", drone: "#F2B544", mil: "#8FC7EA" };
const KIND_PL: [BlipKind, string][] = [
  ["drone", "dron"],
  ["missile", "rakieta"],
  ["bomb", "bomba KAB"],
  ["mil", "samolot wojskowy (ADS-B)"],
];

type Rings = [number, number][][];
let bordersP: Promise<{ pl: Rings; ua: Rings }> | null = null;

/** Borders for orientation: the same files the map uses, so usually already cached. */
function loadBorders() {
  const rings = (url: string) =>
    fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error(`${url} ${r.status}`);
        return r.json() as Promise<{ features: { geometry: { type: string; coordinates: unknown } }[] }>;
      })
      .then((fc) =>
        fc.features.flatMap((f) =>
          f.geometry.type === "Polygon"
            ? [(f.geometry.coordinates as Rings)[0]]
            : f.geometry.type === "MultiPolygon"
              ? (f.geometry.coordinates as Rings[]).map((p) => p[0])
              : []
        )
      );
  bordersP ??= Promise.all([rings("/geo/pl-voivodeships.geojson"), rings("/geo/ua-oblasts.geojson")])
    .then(([pl, ua]) => ({ pl, ua }))
    .catch((err) => {
      bordersP = null;
      throw err;
    });
  return bordersP;
}

/** What is in the air around one place: distance, direction and reported course. Plain SVG, no WebGL. */
export function GminaRadar({ lat, lon, name, sample = false }: { lat: number; lon: number; name: string; sample?: boolean }) {
  const state = useStore((s) => s.state);
  const ua = useStore((s) => s.uaThreats);
  const uaReady = useUaAreaReady();
  const [picked, setPicked] = useState<number | null>(null);
  const [borders, setBorders] = useState<{ pl: Rings; ua: Rings } | null>(null);

  useEffect(() => {
    let alive = true;
    loadBorders()
      .then((b) => alive && setBorders(b))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const all = useMemo(
    () => (uaReady ? blipsAround(lat, lon, ua?.objects, state, nearUkraine) : []),
    [lat, lon, ua, state, uaReady]
  );
  const threats = all.filter((b) => b.kind !== "mil");
  // Start with the smallest circle that has a threat in it, so the picture is never empty for no reason.
  const range = picked ?? RANGES.find((r) => threats.some((b) => b.km <= r)) ?? RANGES[1];
  const shown = all.filter((b) => b.km <= range);
  const listed = shown.filter((b) => b.kind !== "mil").slice(0, 4);
  const beyond = threats.filter((b) => b.km > range);

  const paths = useMemo(
    () => (borders ? { pl: outlinePath(borders.pl, lat, lon, range, R), ua: outlinePath(borders.ua, lat, lon, range, R) } : null),
    [borders, lat, lon, range]
  );

  const live = !!ua?.ok;
  const summary = !live
    ? "Brak świeżych danych o obiektach. Pusty ekran nie oznacza spokoju."
    : listed.length
      ? `${listed[0].label}, ok. ${Math.round(listed[0].km)} km ${directionPl(listed[0].az)}${listed[0].towards ? ", zgłoszony kurs w tę stronę" : ""}.`
      : `Brak zgłoszonych dronów i rakiet w promieniu ${range} km.`;

  return (
    <section className="z-card z-radar-card" aria-labelledby="radar-title">
      <div className="z-card-head">
        <h2 id="radar-title">Radar gminy: {name}</h2>
        <div className="z-seg" role="group" aria-label="Zasięg">
          {RANGES.map((r) => (
            <button key={r} type="button" className={range === r ? "on" : ""} aria-pressed={range === r} onClick={() => setPicked(r)}>
              {r} km
            </button>
          ))}
        </div>
      </div>
      <div className="z-radar">
        <div className="z-radar-scope">
          <div className="z-radar-sweep" aria-hidden="true" />
          <svg viewBox="-108 -108 216 216" role="img" aria-label={`Obiekty wokół: ${name}. ${summary}`}>
            <defs>
              <clipPath id="radar-clip">
                <circle r={R} />
              </clipPath>
            </defs>
            <g clipPath="url(#radar-clip)">
              {paths && (
                <>
                  <path d={paths.ua} className="rd-ua" />
                  <path d={paths.pl} className="rd-pl" />
                </>
              )}
              <path d={`M0 ${-R}V${R}M${-R} 0H${R}`} className="rd-axis" />
              {[1 / 3, 2 / 3].map((f) => (
                <circle key={f} r={R * f} className="rd-ring" />
              ))}
            </g>
            <circle r={R} className="rd-edge" />
            {[1 / 3, 2 / 3, 1].map((f) => (
              <text key={f} x={3} y={-R * f + 8} className="rd-km">
                {Math.round(range * f)}
              </text>
            ))}
            <text y={-R - 2} className="rd-n">N</text>
            <circle r={2.4} className="rd-me" />
            {[...shown].reverse().map((b) => {
              const [x, y] = polar(b.km, b.az, range, R);
              return (
                <g key={b.id} transform={`translate(${x.toFixed(1)} ${y.toFixed(1)})`} opacity={0.35 + 0.65 * b.fresh} style={{ color: COLOR[b.kind] }}>
                  {b.course != null && b.kind !== "mil" && <path d="M0 -4V-13" transform={`rotate(${b.course})`} className="rd-course" />}
                  {b.kind === "mil" ? <path d="M0 -3.4 2.6 2.8 0 1.4-2.6 2.8Z" transform={`rotate(${b.course ?? 0})`} fill="currentColor" /> : <circle r={3.4} fill="currentColor" />}
                  {b.amount > 1 && (
                    <text x={5} y={3} className="rd-amt">
                      ×{b.amount}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        </div>
        <div className="z-radar-info">
          <p className="z-radar-sum">{summary}</p>
          {listed.length > 0 && (
            <ul>
              {listed.map((b) => (
                <li key={b.id}>
                  <span className="mq-dot" style={{ background: COLOR[b.kind] }} aria-hidden="true" />
                  <span>
                    <b>{b.label}</b>
                    {b.amount > 1 ? ` ×${b.amount}` : ""}
                  </span>
                  <span className="z-radar-km">
                    {Math.round(b.km)} km {directionPl(b.az)}
                    {b.towards && <strong className="z-towards"> · kurs w tę stronę</strong>}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {live && beyond.length > 0 && (
            <p className="z-muted">
              Dalej niż {range} km: {beyond.length}, najbliższy ok. {Math.round(beyond[0].km)} km {directionPl(beyond[0].az)}.
            </p>
          )}
          <div className="z-radar-legend">
            {KIND_PL.map(([k, l]) => (
              <span key={k}>
                <span className="mq-dot" style={{ background: COLOR[k] }} aria-hidden="true" /> {l}
              </span>
            ))}
          </div>
          <p className="z-muted">
            {sample ? "Widok przykładowy dla Warszawy. Dodaj swoją gminę powyżej. " : ""}
            To nie jest obraz z radaru: pozycje są szacunkowe i pochodzą z komunikatów OSINT.
          </p>
        </div>
      </div>
    </section>
  );
}
