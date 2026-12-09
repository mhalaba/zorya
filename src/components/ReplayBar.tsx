import { useEffect, useState } from "react";
import { fetchHistory } from "../api";
import { fmtDayTime } from "../format";
import { useStore } from "../store";

export function ReplayBar() {
  const historyMode = useStore((s) => s.historyMode);
  const history = useStore((s) => s.history);
  const historyIdx = useStore((s) => s.historyIdx);
  const historyPlaying = useStore((s) => s.historyPlaying);
  const historySpeed = useStore((s) => s.historySpeed);
  const backendUrl = useStore((s) => s.backendUrl);
  const setHistory = useStore((s) => s.setHistory);
  const setHistoryMode = useStore((s) => s.setHistoryMode);
  const setHistoryIdx = useStore((s) => s.setHistoryIdx);
  const setHistoryPlaying = useStore((s) => s.setHistoryPlaying);
  const setHistorySpeed = useStore((s) => s.setHistorySpeed);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!historyMode || history || busy) return;
    setBusy(true);
    setErr(null);
    fetchHistory(backendUrl, 12)
      .then((h) => {
        setHistory(h);
        setHistoryIdx(Math.max(0, h.n - 1));
      })
      .catch(() => setErr("Brak połączenia z archiwum 12 h"))
      .finally(() => setBusy(false));
  }, [historyMode, history, busy, backendUrl, setHistory, setHistoryIdx]);

  useEffect(() => {
    if (!historyMode || !historyPlaying || !history || history.n <= 1) return;
    const ms = Math.max(60, Math.round(360 / historySpeed));
    const t = window.setInterval(() => {
      const cur = useStore.getState().historyIdx;
      const max = (useStore.getState().history?.n ?? 1) - 1;
      if (cur >= max) {
        setHistoryPlaying(false);
      } else {
        setHistoryIdx(cur + 1);
      }
    }, ms);
    return () => window.clearInterval(t);
  }, [historyMode, historyPlaying, historySpeed, history, setHistoryIdx, setHistoryPlaying]);

  if (!historyMode) return null;

  const maxIdx = Math.max(0, (history?.n ?? 1) - 1);
  const clamped = Math.min(maxIdx, Math.max(0, historyIdx));
  const frameMs = history ? new Date(history.t0).getTime() + clamped * history.step_s * 1000 : Date.now();
  const stamp = fmtDayTime(new Date(frameMs).toISOString());
  const maxPts = history?.max_pl?.[clamped] ?? 0;

  return (
    <aside className="z-replay" role="region" aria-label="Odtwarzanie archiwum 12 godzin">
      <div className="z-replay-head">
        <span className="z-replay-badge">TRYB ARCHIWUM — NIE NA ŻYWO</span>
        <span className="z-replay-time">
          {busy ? "Ładowanie 12 h…" : err ? err : `${stamp} · maks. PL: ${maxPts.toFixed(1).replace(".", ",")} pkt`}
        </span>
        <button
          type="button"
          className="z-replay-exit"
          onClick={() => {
            setHistoryPlaying(false);
            setHistoryMode(false);
          }}
        >
          Wróć na żywo
        </button>
      </div>
      {history && history.n > 1 && (
        <div className="z-replay-controls">
          <button
            type="button"
            className="z-replay-btn"
            onClick={() => {
              if (clamped >= maxIdx) setHistoryIdx(0);
              setHistoryPlaying(!historyPlaying);
            }}
          >
            {historyPlaying ? "Pauza" : "Odtwórz"}
          </button>
          <button
            type="button"
            className="z-replay-btn"
            onClick={() => setHistorySpeed(historySpeed === 1 ? 4 : historySpeed === 4 ? 12 : 1)}
            title="Prędkość odtwarzania"
          >
            {historySpeed}×
          </button>
          <input
            type="range"
            className="z-replay-slider"
            min={0}
            max={maxIdx}
            value={clamped}
            aria-label="Oś czasu ostatnich 12 godzin"
            onChange={(e) => {
              setHistoryPlaying(false);
              setHistoryIdx(Number(e.target.value));
            }}
          />
        </div>
      )}
    </aside>
  );
}
