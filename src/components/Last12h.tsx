import { useEffect, useMemo, useState } from "react";
import { fetchHistory } from "../api";
import { fmtTime } from "../format";
import { goView } from "../nav";
import { stripRows } from "../radar";
import { useStore } from "../store";
import type { HistoryBundle } from "../types";

const BINS = 72; // 10 minutes each
const ROW = 14;

function cell(points: number): { cls: string; op: number } | null {
  if (points >= 4) return { cls: "hi", op: 1 };
  if (points >= 2) return { cls: "mid", op: 1 };
  if (points >= 0.05) return { cls: "low", op: 0.25 + 0.6 * Math.min(1, points / 2) };
  return null;
}

/** The last 12 hours at a glance: one row per voivodeship; a tap opens that moment in the map replay. */
export function Last12h({ canReplay = true }: { canReplay?: boolean }) {
  const backendUrl = useStore((s) => s.backendUrl);
  const voivs = useStore((s) => s.state?.voivodeships);
  const [h, setH] = useState<HistoryBundle | null>(null);
  const [err, setErr] = useState(false);
  const [all, setAll] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () => {
      if (document.hidden) return;
      fetchHistory(backendUrl, 12)
        .then((b) => alive && (setH(b), setErr(false)))
        .catch(() => alive && setErr(true));
    };
    load();
    const t = window.setInterval(load, 5 * 60_000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [backendUrl]);

  const rows = useMemo(() => (h ? stripRows(h.voivodeships, h.n, BINS) : []), [h]);
  const name = (id: string) => voivs?.find((v) => v.id === id)?.name ?? id;
  const t0 = h ? new Date(h.t0).getTime() : 0;
  const span = h ? h.n * h.step_s * 1000 : 0;
  const at = (bin: number) => fmtTime(new Date(t0 + ((bin + 0.5) / BINS) * span).toISOString());
  const top = rows[0];
  const shown = all ? rows : rows.slice(0, 5);

  const replay = (frame: number) => {
    if (!h || !canReplay) return;
    const st = useStore.getState();
    st.setHistoryMode(true);
    st.setHistory(h);
    st.setHistoryIdx(Math.min(h.n - 1, Math.max(0, frame)));
    goView("mapa");
  };

  return (
    <section className="z-card" aria-labelledby="h12-title">
      <div className="z-card-head">
        <h2 id="h12-title">Ostatnie 12 godzin</h2>
        {canReplay && top && top.peak >= 0.05 && (
          <button type="button" className="z-btn" onClick={() => replay(Math.floor((top.peakBin / BINS) * (h?.n ?? 0)))}>
            Odtwórz szczyt na mapie
          </button>
        )}
      </div>
      {!h ? (
        <p className="z-muted">{err ? "Archiwum 12 h jest teraz niedostępne." : "Ładowanie archiwum…"}</p>
      ) : (
        <>
          <p className="z-h12-sum">
            {top && top.peak >= 0.05 ? (
              <>
                Najwyższy poziom: <strong>{top.peak.toFixed(1).replace(".", ",")} pkt</strong>, {name(top.id)}, ok. {at(top.peakBin)}.{" "}
                {top.peak < 2 ? "Poniżej progu „uwaga” (2 pkt)." : top.peak < 4 ? "Przekroczony próg „uwaga” (2 pkt)." : "Przekroczony próg „priorytet” (4 pkt)."}
              </>
            ) : (
              "Bez punktów zagrożenia w żadnym województwie."
            )}
          </p>
          <div className="z-h12">
            {shown.map((r) => (
              <div className="z-h12-row" key={r.id}>
                <span className="z-h12-name">{name(r.id)}</span>
                <svg
                  viewBox={`0 0 ${BINS} ${ROW}`}
                  preserveAspectRatio="none"
                  role="img"
                  aria-label={`${name(r.id)}: maksymalnie ${r.peak.toFixed(1).replace(".", ",")} pkt${r.peak >= 0.05 ? `, ok. ${at(r.peakBin)}` : ""}`}
                  onClick={(e) => {
                    const b = e.currentTarget.getBoundingClientRect();
                    replay(Math.floor(((e.clientX - b.left) / b.width) * h.n));
                  }}
                >
                  <rect width={BINS} height={ROW} className="bg" />
                  {r.bins.map((p, i) => {
                    const c = cell(p);
                    return c && <rect key={i} x={i} width={1.05} height={ROW} className={c.cls} opacity={c.op} />;
                  })}
                </svg>
              </div>
            ))}
            <div className="z-h12-row z-h12-axis" aria-hidden="true">
              <span />
              <div>
                <span>{fmtTime(h.t0)}</span>
                <span>{fmtTime(new Date(t0 + span / 2).toISOString())}</span>
                <span>teraz</span>
              </div>
            </div>
          </div>
          <div className="z-h12-foot">
            <span className="z-muted">{canReplay ? "Dotknij paska, żeby zobaczyć tę chwilę na mapie." : ""}</span>
            <button type="button" className="z-link" aria-expanded={all} onClick={() => setAll((x) => !x)}>
              {all ? "Pokaż mniej" : `Wszystkie województwa (${rows.length})`}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
