import { fmtTime } from "../format";
import type { PseSnapshot } from "../types";

const LABEL = ["zalecane użytkowanie", "normalne użytkowanie", "zalecane oszczędzanie", "wymagane ograniczanie"];

/** PSE "Energetyczny Kompas": one cell per hour from now on. */
export function EnergyCompass({ compass }: { compass: NonNullable<PseSnapshot["compass"]> }) {
  const hours = compass.hours.slice(0, 24);
  const next = hours.find((h) => h.level >= 2);
  const text = `${compass.label_pl ? `Teraz: ${compass.label_pl}.` : ""} ${
    next ? `Od ${fmtTime(next.at)}: ${LABEL[next.level]}.` : `Do ${fmtTime(new Date(Date.parse(hours[hours.length - 1].at) + 3600_000).toISOString())} bez wezwań do oszczędzania.`
  }`.trim();
  return (
    <div className="z-compass">
      <div className="z-compass-bar" role="img" aria-label={`Energetyczny Kompas PSE. ${text}`}>
        {hours.map((h) => (
          <i key={h.at} className={`c${h.level}`} title={`${fmtTime(h.at)}: ${LABEL[h.level]}`} />
        ))}
      </div>
      <div className="z-muted">Energetyczny Kompas PSE. {text}</div>
    </div>
  );
}
