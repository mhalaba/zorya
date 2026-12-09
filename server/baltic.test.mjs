import test from "node:test";
import assert from "node:assert/strict";
import { classifyBaltic, geometryFromMaritimeText, parseBalticPayload, parseMaritimeCoords } from "./baltic.mjs";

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
