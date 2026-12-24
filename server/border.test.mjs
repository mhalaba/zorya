import test from "node:test";
import assert from "node:assert/strict";
import { gminaAt } from "./admin.mjs";
import {
  BORDER_CROSSINGS,
  BUFFER_ZONES,
  CAMERAS_CATALOG,
  correlateAdsbAt,
  evaluateCameras,
  extractTransportAlerts,
  parseDatex2Xml,
  parseMetar,
  probeCameraBatch,
  queryShelters,
} from "./border.mjs";

test("evaluateCameras enforces OPSEC blackout when powiat OR voivodeship reaches priority", () => {
  const calmState = {
    voivodeships: [{ id: "lubelskie", level: "watch" }, { id: "podlaskie", level: "info" }],
    powiaty: { list: [["0662", "w", 2.4, 0, 40]] },
  };
  const calmCams = evaluateCameras(calmState, []);
  const chelmCalm = calmCams.find((c) => c.id === "cam-chelm");
  assert.equal(chelmCalm.blackout, false);
  assert.equal(chelmCalm.status, "link");
  assert.ok(chelmCalm.url?.startsWith("https://"));

  // Powiat-level priority triggers blackout only on matching powiat (0662 = Chełm), leaving Podlaskie visible:
  const powAlarm = {
    voivodeships: [{ id: "lubelskie", level: "watch" }, { id: "podlaskie", level: "info" }],
    powiaty: { list: [["0662", "p", 4.5, 0, 12]] },
  };
  const powCams = evaluateCameras(powAlarm, []);
  const chelmBlackout = powCams.find((c) => c.id === "cam-chelm");
  const suwalkiOk = powCams.find((c) => c.id === "cam-suwalki");
  assert.equal(chelmBlackout.blackout, true);
  assert.equal(chelmBlackout.status, "blackout");
  assert.equal(chelmBlackout.url, null);
  assert.equal(chelmBlackout.snapshot_url, null);
  assert.match(chelmBlackout.note, /OPSEC/);
  assert.equal(suwalkiOk.blackout, false);

  // Voivodeship-level priority redacts all cameras in that voivodeship:
  const voivAlarm = {
    voivodeships: [{ id: "podlaskie", level: "priority" }],
    powiaty: { list: [] },
  };
  const voivCams = evaluateCameras(voivAlarm, []);
  assert.equal(voivCams.filter((c) => c.voivodeship === "podlaskie").every((c) => c.blackout && c.url === null), true);
});

test("parseMetar converts visibility to km, extracts lowest ceiling, and adds acoustic note on low overcast", () => {
  const stations = parseMetar([
    {
      icaoId: "EPRZ",
      name: "Rzeszów/Jasionka, PL",
      lat: 50.11,
      lon: 22.02,
      temp: 2,
      wdir: 240,
      wspd: 12,
      visib: 2.5,
      clouds: [
        { cover: "SCT", base: 2400 },
        { cover: "OVC", base: 700 },
      ],
      fltCat: "IFR",
      rawOb: "METAR EPRZ 091630Z 24012KT 4000 OVC007 02/01 Q1010",
    },
    {
      icaoId: "EPLB",
      name: "Lublin, PL",
      visib: "10+",
      clouds: [{ cover: "FEW", base: 4000 }],
      fltCat: "VFR",
    },
  ]);
  assert.equal(stations.length, 2);
  assert.equal(stations[0].icao, "EPRZ");
  assert.equal(stations[0].ceiling_ft, 700);
  assert.equal(stations[0].visib_km, 4);
  assert.ok(stations[0].acoustic_note_pl);
  assert.equal(stations[1].ceiling_ft, null);
  assert.equal(stations[1].acoustic_note_pl, null);
});

test("correlateAdsbAt finds aircraft within 40 km and distinguishes military flights", () => {
  const fusion = {
    adsb: [
      { id: "a1", callsign: "PLF101", type: "C295", mil: true, lat: 51.24, lon: 22.65, alt_ft: 14000 },
      { id: "a2", callsign: "LOT381", type: "B738", mil: false, lat: 52.23, lon: 21.01, alt_ft: 34000 },
    ],
  };
  const near = correlateAdsbAt(51.25, 22.57, fusion);
  assert.equal(near.active, true);
  assert.equal(near.count, 1);
  assert.equal(near.military, 1);
  assert.match(near.note_pl, /PLF101.*wojskowy/);

  // > 40 km from both → null
  assert.equal(correlateAdsbAt(54.35, 18.65, fusion), null);
});

test("queryShelters, BORDER_CROSSINGS and BUFFER_ZONES keep valid geometry", () => {
  const res = queryShelters(51.25, 22.57, 5, [
    { id: "s1", name: "MDS Szkoła Podstawowa nr 1", kind: "MDS", address: "ul. Szkolna 2", capacity: 320, lat: 51.255, lon: 22.575 },
    { id: "s2", name: "Daleko", kind: "Schron", lat: 52.25, lon: 21.0 },
  ]);
  assert.equal(res.ready, true);
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].id, "s1");

  assert.ok(BORDER_CROSSINGS.length >= 16);
  assert.equal(BUFFER_ZONES.features[0].geometry.type, "Polygon");
  const ring = BUFFER_ZONES.features[0].geometry.coordinates[0];
  assert.deepEqual(ring[0], ring[ring.length - 1]);
});

test("CAMERAS_CATALOG has valid geometry/TERYT metadata and covers all 16 voivodeships with deep Śląsk & Małopolska OPSEC blackout", () => {
  assert.ok(CAMERAS_CATALOG.length >= 1500, `expected >= 1500 cameras, got ${CAMERAS_CATALOG.length}`);

  const byWoj = new Map();
  const seenIds = new Set();
  for (const cam of CAMERAS_CATALOG) {
    assert.ok(!seenIds.has(cam.id), `duplicate camera id: ${cam.id}`);
    seenIds.add(cam.id);
    assert.ok(cam.url.startsWith("https://"), `expected https url for ${cam.id}: ${cam.url}`);
    assert.doesNotThrow(() => new URL(cam.url), `invalid url for ${cam.id}: ${cam.url}`);
    assert.equal(cam.snapshot_url, null, `expected snapshot_url === null for ${cam.id}`);
    assert.ok(["city", "weather", "road"].includes(cam.kind), `invalid kind for ${cam.id}: ${cam.kind}`);
    const g = gminaAt(cam.lat, cam.lon);
    assert.ok(g, `coordinates outside Poland for ${cam.id}`);
    assert.equal(g.woj, cam.voivodeship, `voivodeship mismatch for ${cam.id}`);
    assert.equal(g.pow, cam.powiat, `powiat mismatch for ${cam.id}`);
    byWoj.set(cam.voivodeship, (byWoj.get(cam.voivodeship) || 0) + 1);
  }

  assert.equal(byWoj.size, 16, `expected all 16 voivodeships covered, got ${byWoj.size}`);
  for (const [woj, count] of byWoj) {
    assert.ok(count >= 18, `expected >= 18 cameras in ${woj}, got ${count}`);
  }

  assert.ok((byWoj.get("slaskie") || 0) >= 180, `expected >= 180 slaskie cameras, got ${byWoj.get("slaskie")}`);
  assert.ok((byWoj.get("malopolskie") || 0) >= 340, `expected >= 340 malopolskie cameras, got ${byWoj.get("malopolskie")}`);

  // Voivodeship priority redacts all slaskie cameras while leaving malopolskie visible
  const slAlarm = evaluateCameras(
    { voivodeships: [{ id: "slaskie", level: "priority" }], powiaty: { list: [] } },
    []
  );
  assert.equal(slAlarm.find((c) => c.id === "cam-wc-katowice-rynek").blackout, true);
  assert.equal(slAlarm.find((c) => c.id === "cam-wc-katowice-rynek").url, null);
  assert.equal(slAlarm.find((c) => c.id === "cam-wc-bielsko-biala-stary-rynek").blackout, true);
  assert.equal(slAlarm.find((c) => c.id === "cam-wc-krakow-rynek").blackout, false);
  assert.ok(slAlarm.find((c) => c.id === "cam-wc-krakow-rynek").url?.startsWith("https://"));

  // Powiat 1261 (Kraków) priority redacts Kraków cameras while leaving 1217 (Zakopane) visible
  const krkAlarm = evaluateCameras(
    { voivodeships: [{ id: "malopolskie", level: "watch" }], powiaty: { list: [["1261", "p", 4.5, 0, 10]] } },
    []
  );
  assert.equal(krkAlarm.find((c) => c.id === "cam-wc-krakow-rynek").blackout, true);
  assert.equal(krkAlarm.find((c) => c.id === "cam-wc-krakow-rynek").url, null);
  assert.equal(krkAlarm.find((c) => c.id === "cam-wc-zakopane-krupowki-street-poland").blackout, false);
  assert.ok(krkAlarm.find((c) => c.id === "cam-wc-zakopane-krupowki-street-poland").url?.startsWith("https://"));
});

test("parseDatex2Xml, extractTransportAlerts, seeded SOR shelters & probeCameraBatch work cleanly", async () => {
  const now = Date.parse("2026-12-10T12:00:00Z");
  const xml = `<d2LogicalModel>
    <situationRecord id="kpd-a4-krk">
      <validity><validityTimeSpecification><overallStartTime>2026-12-10T10:00:00Z</overallStartTime><overallEndTime>2026-12-10T18:00:00Z</overallEndTime></validityTimeSpecification></validity>
      <groupOfLocations><locationForDisplay><latitude>50.015</latitude><longitude>19.995</longitude></locationForDisplay><roadNumber>A4</roadNumber></groupOfLocations>
      <generalPublicComment><comment><values><value lang="pl">Zablokowana jezdnia w kierunku Rzeszowa</value></values></comment></generalPublicComment>
    </situationRecord>
  </d2LogicalModel>`;
  const kpd = parseDatex2Xml(xml, now);
  assert.equal(kpd.length, 1);
  assert.match(kpd[0].title, /^A4.*malopolskie/);
  assert.deepEqual(kpd[0].voivodeships, ["malopolskie"]);

  const tr = extractTransportAlerts({
    items: [
      { id: "r1", title: "Wypadek na A4 w pobliżu Katowic", summary: "Zablokowana trasa, objazd", state: "active", voivodeships: ["slaskie"] },
      { id: "t1", title: "Awaria sieci trakcyjnej PKP na szlaku Przemyśl–Rzeszów", summary: "Wstrzymany ruch pociągów", state: "active", voivodeships: ["podkarpackie"] },
    ],
  });
  assert.equal(tr.roads.length, 1);
  assert.equal(tr.rail.length, 1);

  const katShelters = queryShelters(50.259, 19.021, 15);
  assert.equal(katShelters.ready, true);
  assert.ok(katShelters.total_loaded >= 70);
  assert.ok(katShelters.items.some((s) => /Katowice/i.test(s.name)));

  const dead = await probeCameraBatch(
    [
      { id: "ok-1", blackout: false, url: "https://webcamera.pl/" },
      { id: "bad-404", blackout: false, url: "https://webcamera.pl/missing" },
    ],
    async (u) => ({ status: u.includes("missing") ? 404 : 200 }),
    { lookup: async () => [{ address: "93.184.216.34", family: 4 }] }
  );
  assert.equal(dead.has("ok-1"), false);
  assert.equal(dead.has("bad-404"), true);
});
