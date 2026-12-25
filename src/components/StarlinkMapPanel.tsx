import { useEffect, useState } from "react";
import { onceUrl } from "../net";
import { LABEL, NO_SYNC, TITLE, fmtWarsaw, useStarlinkTime } from "../site/StarlinkClock";

// Map (/app/mapa) top-right: Starlink time + what the Starlink dish reports (GPS satellites, state).
type Dish = { ok: boolean; state?: string | null; gps_sats?: number; gps_valid?: boolean };

const STATE_PL: Record<string, string> = {
  CONNECTED: "połączona",
  SEARCHING: "szuka satelitów",
  BOOTING: "uruchamia się",
  DISCONNECTED: "rozłączona",
  OFFLINE: "offline",
};

export function StarlinkMapPanel() {
  const { now, syncedAt } = useStarlinkTime();
  const [dish, setDish] = useState<Dish | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const r = await fetch(onceUrl("/api/starlink-dish"), { cache: "no-store" });
        const j = (await r.json()) as Dish;
        if (alive) setDish(j);
      } catch {
        if (alive) setDish({ ok: false });
      }
    };
    void load();
    const t = window.setInterval(load, 30_000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, []);

  const dishOk = dish?.ok && typeof dish.gps_sats === "number";
  const state = dish?.state ? STATE_PL[dish.state] ?? dish.state.toLowerCase() : null;
  const title = `${TITLE} Satelity GPS i stan: odczyt z anteny Starlink (gRPC get_status).`;
  return (
    <div className={`starlink-map ${open ? "open" : ""}`} title={title}>
      {/* Small screens: one line, tap for the rest. Large screens show the whole panel (CSS). */}
      <button type="button" className="sm-chip" aria-expanded={open} aria-label="Czas Starlink i satelity GPS" onClick={() => setOpen((x) => !x)}>
        <b>{now !== null ? fmtWarsaw(now) : "--:--"}</b>
        {dishOk && <span>{dish!.gps_sats} sat.</span>}
      </button>
      <div className="sm-body" role="status" aria-live="off">
        <div className="sm-label">{LABEL}</div>
        {now !== null && syncedAt !== null ? (
          <>
            <div className="sm-time">{fmtWarsaw(now)}</div>
            <div className="sm-sub">ostatnia synchronizacja {fmtWarsaw(syncedAt)}</div>
          </>
        ) : (
          <div className="sm-time sm-none">{NO_SYNC}</div>
        )}
        {dishOk ? (
          <>
            <div className="sm-sats">
              Satelity GPS widoczne przez antenę Starlink: <b>{dish!.gps_sats}</b>
            </div>
            {state && <div className="sm-sub">Antena Starlink: {state}</div>}
          </>
        ) : (
          <div className="sm-sub sm-none">{dish ? "brak danych z anteny" : "…"}</div>
        )}
      </div>
    </div>
  );
}
