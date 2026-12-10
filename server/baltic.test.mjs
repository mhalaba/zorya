import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyBaltic,
  evaluateBalticAis,
  geometryFromMaritimeText,
  parseBalticPayload,
  parseMaritimeCoords,
} from "./baltic.mjs";

test("parseMaritimeCoords & geometryFromMaritimeText parse BHMW / naval DMM & DMS coordinates into Polygons and Circles", () => {
  const txt = `
    OSTRZEŻENIE NAWIGACYJNE NR 142/26 — POŁUDNIOWY BAŁTYK.
    STRZELANIA ARTYLERYJSKIE I RAKIETOWE MARYNARKI WOJENNEJ W AKWENIE ZAMKNIĘTYM:
    54°40.0'N 018°30.0'E
    54°50.0'N 018°55.0'E
    54°32.5'N 018°58.0'E
    54°30.0'N 018°35.0'E
    ŻEGLUGA ZABRONIONA.
  `;
  const pts = parseMaritimeCoords(txt);
  assert.equal(pts.length, 4);
  const { geometry, center } = geometryFromMaritimeText(txt);
  assert.equal(geometry.type, "Polygon");
  assert.equal(geometry.coordinates[0].length, 5); // closed ring
  assert.ok(center[0] > 18.4 && center[1] > 54.5);
  assert.equal(classifyBaltic(txt).category, "firing");

  const items = parseBalticPayload(txt, { id: "bhmw", name: "BHMW" });
  assert.equal(items.length, 1);
  assert.equal(items[0].category, "firing");
  assert.deepEqual(items[0].voivodeships, ["pomorskie"]);

  const circle = geometryFromMaritimeText("NIEWYBUCH DENNY W POZYCJI 54-12.5N 015-35.0E W PROMIENIU 2 MIL MORSKICH.");
  assert.equal(circle.geometry.type, "Polygon");
  assert.ok(circle.geometry.coordinates[0].length > 12);
});

test("evaluateBalticAis flags subsea loitering, BHMW closed-zone entry and GNSS jamming overlap", () => {
  const now = Date.now();
  const bhmwItems = [
    {
      id: "zone-1",
      category: "firing",
      title: "Strzelania Zatoka Gdańska",
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [18.5, 54.5],
            [18.9, 54.5],
            [18.9, 54.8],
            [18.5, 54.8],
            [18.5, 54.5],
          ],
        ],
      },
    },
  ];
  const gnssCells = [{ lat: 54.41, lon: 18.72, level: "high", spoof: true }];
  const vessels = [
    { mmsi: "261001", name: "BALTIC LOITER", lat: 54.12, lon: 15.09, sog_kn: 0.4, cog_deg: 90, ts: now },
    { mmsi: "261002", name: "ZONE INTRUDER", lat: 54.65, lon: 18.7, sog_kn: 11.2, cog_deg: 180, ts: now },
    { mmsi: "261003", name: "SPOOF AREA", lat: 54.415, lon: 18.72, sog_kn: 9.0, cog_deg: 270, ts: now },
    { mmsi: "261004", name: "NORMAL TRANSIT", lat: 54.9, lon: 17.5, sog_kn: 13.5, cog_deg: 80, ts: now },
  ];

  const res = evaluateBalticAis(vessels, bhmwItems, gnssCells, now, { configured: true });
  assert.equal(res.configured, true);
  assert.equal(res.vessel_count, 4);
  assert.equal(res.anomaly_count, 3);
  assert.match(res.anomalies.find((v) => v.mmsi === "261001").anomaly_note_pl, /Baltic Pipe/);
  assert.match(res.anomalies.find((v) => v.mmsi === "261002").anomaly_note_pl, /strefie zamkniętej/);
  assert.match(res.anomalies.find((v) => v.mmsi === "261003").anomaly_note_pl, /spoofingu GPS/);
  assert.equal(res.vessels.find((v) => v.mmsi === "261004").anomaly, false);
});
