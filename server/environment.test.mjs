import test from "node:test";
import assert from "node:assert/strict";
import {
  AIR_HUBS,
  correlateLightningAt,
  correlateSeismicAt,
  evaluateAirAndPlumes,
  evaluateRadiation,
  parseFirmsCsv,
  parseSeismicGeoJson,
} from "./environment.mjs";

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

test("evaluateAirAndPlumes detects PM2.5/SO2 spikes, computes downwind smoke plumes and convective lightning cells", () => {
  const hubs = AIR_HUBS.slice(0, 2); // Katowice, Kraków
  const aq = [
    { current: { pm2_5: 124.5, pm10: 152, sulphur_dioxide: 45, nitrogen_dioxide: 38, european_aqi: 112 } },
    { current: { pm2_5: 14.2, pm10: 21, sulphur_dioxide: 8, nitrogen_dioxide: 16, european_aqi: 22 } },
  ];
  const wx = [
    { current: { wind_speed_10m: 22, wind_direction_10m: 270, weather_code: 95, cape: 1250 } },
    { current: { wind_speed_10m: 12, wind_direction_10m: 250, weather_code: 3, cape: 110 } },
  ];
  const fires = [{ id: "f1", lat: 50.25, lon: 19.01, pixels: 3, frp_mw: 40 }];
  const res = evaluateAirAndPlumes(hubs, aq, wx, fires);

  assert.equal(res.air.status, "alert");
  assert.equal(res.air.elevated_count, 1);
  assert.equal(res.air.max_aqi, 112);
  assert.equal(res.air.stations[0].downwind_deg, 90);
  assert.match(res.air.stations[0].plume_note_pl, /Wiatr z W.*kier\. E/);
  assert.equal(res.lightningCells.length, 1);
  assert.equal(res.lightningCells[0].thunderstorm, true);
  assert.match(res.enrichedFires[0].plume_note_pl, /smuga w kier\. E/);

  const lt = correlateLightningAt(50.28, 19.05, res.lightningCells);
  assert.equal(lt.active, true);
  assert.equal(lt.level, 2);
  assert.match(lt.note_pl, /Katowice/);
});

test("parseSeismicGeoJson & correlateSeismicAt recognize Upper Silesia mining tremors", () => {
  const now = Date.parse("2026-12-09T23:00:00Z");
  const emsc = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        id: "20261209_0000285",
        geometry: { type: "Point", coordinates: [18.8349, 50.2766, -10] },
        properties: {
          time: "2026-12-09T22:38:17.146Z",
          flynn_region: "POLAND",
          lat: 50.2766,
          lon: 18.8349,
          depth: 10,
          auth: "IGPAS",
          mag: 2.0,
        },
      },
    ],
  };
  const parsed = parseSeismicGeoJson(emsc, now);
  assert.equal(parsed.status, "normal");
  assert.equal(parsed.count_24h, 1);
  assert.equal(parsed.items[0].voivodeship, "slaskie");
  assert.equal(parsed.items[0].kind, "mining_or_local");
  assert.match(parsed.label_pl, /M2,0/);

  const hit = correlateSeismicAt(50.26, 18.86, parsed.items, now);
  assert.equal(hit.active, true);
  assert.equal(hit.mag, 2.0);
  assert.match(hit.note_pl, /wstrząs sejsmiczny\/górniczy M2,0.*22 min temu/);

  assert.equal(correlateSeismicAt(54.35, 18.65, parsed.items, now), null);
});
