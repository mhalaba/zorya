import { lazy, Suspense, useEffect, useState } from "react";
import { MapHud } from "../components/Chrome";
import { useLiveFusion } from "../live";
import { usePath } from "../nav";
import { useMapFeeds } from "../overlays";
import { useStore } from "../store";
import { MojaGmina } from "./MojaGmina";

// MapLibre (~1 MB) loads only when the user actually opens the map tab; /app/moja-gmina stays feather-light on 2G/LTE.
const Mapa = lazy(() => import("./Mapa").then((m) => ({ default: m.Mapa })));

function initialTabFromPath(p: string): "mapa" | "gmina" | "zglos" {
  if (p.startsWith("/app/moja-gmina") || p.startsWith("/app/horyzont")) return "gmina";
  if (p.startsWith("/app/zglos")) return "zglos";
  return "mapa";
}

/** App shell: live map + calm 1-second "Moja gmina" verdict + 2-tap civic sightings. */
export function AppShell() {
  const [hydrated, setHydrated] = useState(() => useStore.persist.hasHydrated());
  const path = usePath();
  const appTab = useStore((s) => s.appTab);
  const setAppTab = useStore((s) => s.setAppTab);

  useLiveFusion();
  useMapFeeds();

  useEffect(() => {
    if (useStore.persist.hasHydrated()) setHydrated(true);
    const unsub = useStore.persist.onFinishHydration(() => setHydrated(true));
    return unsub;
  }, []);

  useEffect(() => {
    const wanted = initialTabFromPath(path);
    if (path.startsWith("/app/") && wanted !== appTab) setAppTab(wanted);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, setAppTab]);

  if (!hydrated) {
    return <div className="app-root map-view" />;
  }

  const activeTab = path.startsWith("/app/moja-gmina") || path.startsWith("/app/horyzont")
    ? "gmina"
    : path.startsWith("/app/zglos")
      ? "zglos"
      : appTab;

  if (activeTab === "gmina" || activeTab === "zglos") {
    return (
      <div className="app-root civic-view">
        <MapHud />
        <MojaGmina mode={activeTab} />
      </div>
    );
  }

  return (
    <div className="app-root map-view">
      <Suspense fallback={<div className="app-root map-view" />}>
        <Mapa />
      </Suspense>
    </div>
  );
}
