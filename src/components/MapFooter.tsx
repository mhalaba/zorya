import { useState } from "react";
import { GPSJAM_URL, IODA_URL } from "../overlays";
import { MAPAUA_URL, NEPTUN_URL } from "../mapaua";
import { useStore } from "../store";
import { MarkSvg } from "./ui";

function Ext({ href, children }: { href: string; children: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

/** One status block in the map's corner: brand and time (for screenshots), counts, disclaimer, sources on demand. */
export function MapFooter({ time, main, more }: { time: string; main: string; more: string }) {
  const [open, setOpen] = useState(false);
  const cloudflare = useStore((s) => !!s.netOutages?.cloudflare?.enabled);
  return (
    <footer className="map-foot">
      {open && (
        <div className="mf-src" id="mf-src">
          <p className="mf-more">{more}</p>
          <p>
            Ukraina: własny silnik Zorya (kanały Telegram z rejestru <Ext href={NEPTUN_URL}>NEPTUN</Ext>), uzupełnienie{" "}
            <Ext href={MAPAUA_URL}>MAPA.UA</Ext>.
          </p>
          <p>
            Internet: <Ext href={IODA_URL}>IODA, Georgia Tech</Ext>
            {cloudflare ? " · Cloudflare Radar (CC BY-NC 4.0)" : ""}. GPS: <Ext href={GPSJAM_URL}>gpsjam.org</Ext> (ADS-B Exchange).
          </p>
          <p>
            Samoloty: <Ext href="https://adsb.lol">adsb.lol</Ext> (ODbL) · <Ext href="https://adsb.fi">adsb.fi</Ext>.{" "}
            <a href="/zrodla">Wszystkie źródła i licencje</a>
          </p>
        </div>
      )}
      <div className="mf-line">
        <MarkSvg />
        <span className="mf-brand">ZORYA.WEBSITE</span>
        <span className="mf-time">{time}</span>
        <button type="button" className="mf-btn" aria-expanded={open} aria-controls="mf-src" onClick={() => setOpen((x) => !x)}>
          {open ? "Zamknij" : "Źródła"}
        </button>
      </div>
      <div className="mf-counts">
        {main}
        <span className="mf-wide"> · {more}</span>
      </div>
      <div className="mf-note">Pozycje szacunkowe z komunikatów OSINT. To nie jest oficjalne ostrzeżenie.</div>
      <div className="mf-lic">
        Mapa: <Ext href="https://openfreemap.org">OpenFreeMap</Ext> <Ext href="https://www.openmaptiles.org/">© OpenMapTiles</Ext>{" "}
        <Ext href="https://www.openstreetmap.org/copyright">© OpenStreetMap</Ext>
      </div>
    </footer>
  );
}
