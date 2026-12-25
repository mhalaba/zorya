import { lazy, Suspense, useEffect, useState } from "react";
import { flushReportQueue } from "../api";
import { MapHud, TabBar } from "../components/Chrome";
import { useLiveFusion } from "../live";
import { usePath, viewOf } from "../nav";
import { useMapFeeds } from "../overlays";
import { useStore } from "../store";
import { MojaGmina } from "./MojaGmina";

// MapLibre (~1 MB) loads only when the user actually opens the map tab; /app/moja-gmina stays feather-light on 2G/LTE.
const Mapa = lazy(() => import("./Mapa").then((m) => ({ default: m.Mapa })));

/** App shell: live map + calm 1-second "Moja gmina" verdict + 2-tap civic sightings. */
export function AppShell() {
  const [hydrated, setHydrated] = useState(() => useStore.persist.hasHydrated());
  const view = viewOf(usePath());

  useLiveFusion();
  useMapFeeds();

  useEffect(() => {
    if (useStore.persist.hasHydrated()) setHydrated(true);
    const unsub = useStore.persist.onFinishHydration(() => setHydrated(true));
    return unsub;
  }, []);

  // Sightings saved without a connection go out as soon as there is one.
  useEffect(() => {
    if (!hydrated) return;
    const flush = () => void flushReportQueue();
    flush();
    window.addEventListener("online", flush);
    return () => window.removeEventListener("online", flush);
  }, [hydrated]);

  if (!hydrated) {
    return <div className="app-root map-view" data-theme="noc" />;
  }

  if (view !== "mapa") {
    return (
      <div className="app-root civic-view" key={view}>
        <MapHud />
        <MojaGmina mode={view} />
        <TabBar />
      </div>
    );
  }

  // The basemap exists only in a dark version, so the controls on top of it stay dark in every theme.
  return (
    <div className="app-root map-view" data-theme="noc">
      <Suspense fallback={null}>
        <Mapa />
      </Suspense>
      <TabBar />
    </div>
  );
}
