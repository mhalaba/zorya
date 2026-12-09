import test from "node:test";
import assert from "node:assert/strict";
import { evaluateRadiation, parseFirmsCsv } from "./environment.mjs";

test("evaluateRadiation converts nSv/h to µSv/h, keeps calm normal background, and requires multi-station corroboration", () => {
  const normal = evaluateRadiation([
    { id: "pms-waw", name: "Warszawa", lat: 52.23, lon: 21.01, moc_dawki: 92, jednostka: "nSv/h" },
    { id: "pms-lub", name: "Lublin", lat: 51.25, lon: 22.57, usvh: 0.105 },
  ]);
  assert.equal(normal.status, "normal");
  assert.equal(normal.station_count, 2);
  assert.equal(normal.anomaly_count, 0);
  assert.equal(normal.stations[0].usvh, 0.092);

  // Single glitched sensor at 1.4 µSv/h while neighbour is 0.09 µSv/h → "elevated" (single unconfirmed reading), NOT national "alert"!
  const singleGlitch = evaluateRadiation([
    { id: "pms-waw", name: "Warszawa", lat: 52.23, lon: 21.01, usvh: 1.4 },
    { id: "pms-lub", name: "Lublin", lat: 51.25, lon: 22.57, usvh: 0.09 },
  ]);
  assert.equal(singleGlitch.status, "elevated");
  assert.match(singleGlitch.label_pl, /Pojedynczy odczyt/);

  // Two corroborated stations >= 1.0 µSv/h → genuine "alert"
  const multiAlert = evaluateRadiation([
    { id: "pms-1", name: "Chełm", lat: 51.14, lon: 23.47, usvh: 1.25 },
    { id: "pms-2", name: "Hrubieszów", lat: 50.8, lon: 23.89, usvh: 1.55 },
  ]);
  assert.equal(multiAlert.status, "alert");
  assert.equal(multiAlert.anomaly_count, 2);
});

test("parseFirmsCsv clusters nearby VIIRS thermal pixels and suppresses low-confidence flares", () => {
  const csv = [
    "latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,instrument,confidence,version,bright_ti5,frp,daynight",
    "51.1432,23.4712,345.1,0.4,0.4,2026-10-12,0130,N20,VIIRS,n,2.0NRT,290.1,12.5,N",
    "51.1440,23.4720,352.0,0.4,0.4,2026-10-12,0130,N20,VIIRS,h,2.0NRT,292.0,24.0,N",
    "52.1000,20.5000,301.0,0.4,0.4,2026-10-12,0130,N20,VIIRS,l,2.0NRT,280.0,1.2,N",
  ].join("\n");
  const fires = parseFirmsCsv(csv);
  assert.equal(fires.length, 1);
  assert.equal(fires[0].pixels, 2);
  assert.equal(fires[0].frp_mw, 36.5);
  assert.equal(fires[0].voivodeship, "lubelskie");
});
