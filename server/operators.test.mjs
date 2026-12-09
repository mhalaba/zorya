// Run: node --test server/operators.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {
  ENERGA_BRANCHES,
  eneaItemsFromHtml,
  eneaRegionsFromIndex,
  energaItems,
  placeOf,
  pgeItem,
  pgeItems,
  stoenItems,
  tauronItem,
  tauronItems,
  tauronUrl,
} from "./operators.mjs";
import { createLocalStore } from "./local.mjs";
import { warsawToUtc } from "./util.mjs";

const REF = warsawToUtc(2026, 10, 11, 9, 0); // 11.10.2026 09:00 Warsaw
const H = 3600_000;

const tauronRow = (o = {}) => ({
  OutageId: 123456,
  Modified: "2026-10-10T12:00:00Z",
  StartDate: "2026-10-12T06:00:00Z",
  EndDate: "2026-10-12T12:00:00Z",
  Message: "Zabrze: Wolności 1-15, Roosevelta 2",
  TypeId: 1,
  IsActive: true,
  Coordinates: [{ lat: 50.3249, lng: 18.7857 }],
  Center: { lat: 50.3249, lng: 18.7857 },
  ...o,
});

test("placeOf: place before the colon, otherwise a short head", () => {
  assert.equal(placeOf("Jastrzębie-Zdrój: Norwida 1-5"), "Jastrzębie-Zdrój");
  assert.equal(placeOf("Miejscowość Knurów: Szpitalna"), "Knurów");
  assert.ok(placeOf("x ".repeat(80)).length <= 48);
});

test("tauronItem: planned outage in Zabrze → śląskie, power, source window", () => {
  const it = tauronItem(tauronRow(), REF);
  assert.equal(it.id, "tauron-123456");
  assert.equal(it.source, "tauron");
  assert.deepEqual(it.categories, ["power"]);
  assert.equal(it.kind, "planned");
  assert.equal(it.window, "source");
  assert.deepEqual(it.voivodeships, ["slaskie"]);
  assert.equal(it.title, "Planowane wyłączenie prądu: Zabrze");
  assert.equal(it.starts_at, "2026-10-12T06:00:00.000Z");
  assert.equal(tauronItem(tauronRow({ TypeId: 2 }), REF).kind, "outage");
});

test("tauronItem: ended, inactive and beyond the horizon are dropped", () => {
  assert.equal(tauronItem(tauronRow({ EndDate: "2026-10-11T06:00:00Z" }), REF), null);
  assert.equal(tauronItem(tauronRow({ IsActive: false }), REF), null);
  assert.equal(tauronItem(tauronRow({ StartDate: "2026-10-20T06:00:00Z", EndDate: "2026-10-20T12:00:00Z" }), REF), null);
  assert.equal(tauronItems([tauronRow(), null, {}], REF).length, 1);
  // The same OutageId listed twice (two areas) → one item.
  const two = tauronItems([tauronRow(), tauronRow({ Center: { lat: 50.06, lng: 19.94 }, Coordinates: [] })], REF);
  assert.equal(two.length, 1);
  assert.deepEqual(two[0].voivodeships, ["slaskie", "malopolskie"]);
});

test("tauronItem: long messages are clipped to keep the payload small", () => {
  const it = tauronItem(tauronRow({ Message: `Gliwice: ${"Ulica 1, ".repeat(200)}` }), REF);
  assert.ok(it.summary.length <= 300);
});

test("tauronUrl: from now to the horizon", () => {
  const u = new URL(tauronUrl(REF));
  assert.equal(u.searchParams.get("fromDate"), new Date(REF).toISOString());
  assert.ok(Date.parse(u.searchParams.get("toDate")) > REF);
});

const pgeRow = (o = {}) => ({
  id: 77,
  uuid: "a-b-c",
  type: 2,
  description: "Lublin: ul. Nadbystrzycka 10-20",
  regionName: "Lublin",
  startAt: "2026-10-12 08:00:00",
  stopAt: "2026-10-12 14:00:00",
  revoked: false,
  addresses: [{ teryt: { voivodeshipCode: "06", cityName: "Lublin" } }],
  coordinates: [{ latitude: 51.24, longitude: 22.57 }],
  updatedAt: "2026-10-10 10:00:00",
  ...o,
});

test("pgeItem: Warsaw local times, TERYT voivodeship, planned/outage", () => {
  const it = pgeItem(pgeRow(), REF);
  assert.equal(it.id, "pge-a-b-c");
  assert.equal(it.kind, "planned");
  assert.deepEqual(it.voivodeships, ["lubelskie"]);
  assert.equal(it.starts_at, new Date(warsawToUtc(2026, 10, 12, 8, 0)).toISOString());
  assert.equal(it.title, "Planowane wyłączenie prądu: Lublin");
  assert.match(it.source_name, /RE Lublin/);
  assert.equal(pgeItem(pgeRow({ type: 1 }), REF).kind, "outage");
});

test("pgeItem: revoked dropped; no addresses → voivodeship from coordinates", () => {
  assert.equal(pgeItem(pgeRow({ revoked: true }), REF), null);
  assert.deepEqual(pgeItem(pgeRow({ addresses: null }), REF).voivodeships, ["lubelskie"]);
});

test("pgeItem: several date ranges → the next live one, with a count of the rest", () => {
  const it = pgeItem(
    pgeRow({
      dateRanges: [
        { startAt: "2026-10-10 08:00:00", stopAt: "2026-10-10 12:00:00" },
        { startAt: "2026-10-12 08:00:00", stopAt: "2026-10-12 12:00:00" },
        { startAt: "2026-10-13 08:00:00", stopAt: "2026-10-13 12:00:00" },
      ],
    }),
    REF
  );
  assert.equal(it.starts_at, new Date(warsawToUtc(2026, 10, 12, 8, 0)).toISOString());
  assert.match(it.summary, /\+1 kolejne terminy/);
  assert.equal(pgeItems({ content: [pgeRow()] }, REF).length, 1);
});

test("store.replaceSource: withdrawn operator items disappear, other sources stay", () => {
  const store = createLocalStore({ file: null });
  const a = tauronItem(tauronRow(), REF);
  const b = tauronItem(tauronRow({ OutageId: 9 }), REF);
  const p = pgeItem(pgeRow(), REF);
  store.replaceSource("tauron", [a, b], REF);
  store.replaceSource("pge", [p], REF);
  assert.equal(store.snapshot(REF).items.length, 3);
  store.replaceSource("tauron", [a], REF + H);
  const ids = store.snapshot(REF + 2 * H).items.map((x) => x.id).sort();
  assert.deepEqual(ids, ["pge-a-b-c", "tauron-123456"]);
});

test("energaItems: parses real Energa-Operator RSS with reversed gmina title and Warsaw window", () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
  <rss xmlns:dc="http://purl.org/dc/elements/1.1/" version="2.0"><channel>
    <item>
      <title>Wyłączenie planowane - Region Gdańsk - Gdańsk gmina miejska</title>
      <link>https://energa-operator.pl/uslugi/awarie-i-wylaczenia/wylaczenia-planowane?guid=523d2f03#d2r5</link>
      <description>Gdańsk gmina miejska 12.10.2026 09:00-13:00 - Gdańsk ulica Altanki od 7 do 10.</description>
      <dc:date>2026-10-10T07:14:17Z</dc:date>
    </item>
  </channel></rss>`;
  const items = energaItems(xml, ENERGA_BRANCHES[0], "planned", REF);
  assert.equal(items.length, 1);
  assert.equal(items[0].source, "energa");
  assert.equal(items[0].kind, "planned");
  assert.deepEqual(items[0].voivodeships, ["pomorskie"]);
  assert.deepEqual(items[0].gminy, ["2261011"]); // m. Gdańsk TERYT
  assert.equal(items[0].starts_at, new Date(warsawToUtc(2026, 10, 12, 9, 0)).toISOString());
  assert.equal(items[0].ends_at, new Date(warsawToUtc(2026, 10, 12, 13, 0)).toISOString());
  assert.match(items[0].summary, /Altanki/);
});

test("eneaRegionsFromIndex & eneaItemsFromHtml: parses real Enea region map and outage cards", () => {
  const indexHtml = `
    <a id="zielona-gora" href="index.php?rejon=1" class="city-point red" title="9 planowanych wyłączeń"></a>
    <a id="gryfice" href="index.php?rejon=26" class="city-point" title="brak planowanych wyłączeń"></a>
    <a id="poznan" href="index.php?rejon=7" class="city-point red" title="49 planowanych wyłączeń"></a>
  `;
  assert.deepEqual(eneaRegionsFromIndex(indexHtml), [1, 7]);

  const rejonHtml = `
    <div class="unpl_cont" id="unplhash">
      <div class="unpl block info">
        <h4 class="title_">Obszar Czerwieńsk, Zielona Góra <span class="dzisiaj">jutro</span></h4>
        <p class="bold subtext">
          12 października 2026 r. w godz. 08:30 - 13:30
          <!-- 2026-10-12, w godz. 2026-10-12 08:30 - 2026-10-12 13:30 -->
        </p>
        <p class="description">miejscowości Czerwieńsk ul. Kąpielowa 1, 2, 3, Zielonogórska 44</p>
        <!-- c26c8592-dd44-40b8-aad7-ec77b20ca0b7 -->
      </div>
    </div>
  `;
  const items = eneaItemsFromHtml(rejonHtml, 1, REF);
  assert.equal(items.length, 1);
  assert.equal(items[0].id, "enea-c26c8592-dd44-40b8-aad7-ec77b20ca0b7");
  assert.equal(items[0].source, "enea");
  assert.deepEqual(items[0].voivodeships, ["lubuskie"]);
  assert.ok(items[0].gminy.includes("0809033")); // gm. Czerwieńsk
  assert.equal(items[0].starts_at, new Date(warsawToUtc(2026, 10, 12, 8, 30)).toISOString());
});

test("stoenItems: maps Warsaw outage entries to mazowieckie & TERYT 1465011", () => {
  const items = stoenItems(
    [{ id: "st-1", type: "failure", district: "Mokotów", startAt: "2026-10-11 08:00:00", endAt: "2026-10-11 12:00:00", description: "ul. Puławska 10-24" }],
    REF
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, "outage");
  assert.deepEqual(items[0].gminy, ["1465011"]);
  assert.match(items[0].title, /Warszawa \(Mokotów\)/);
});
