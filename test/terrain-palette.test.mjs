import assert from "node:assert/strict";
import test from "node:test";
import { TerrainPalette } from "../src/components/TerrainPalette.ts";

test("dark terrain preserves ski data, icons, satellite and overlays", () => {
  const layers = [
    {
      id: "downhill-runs",
      type: "line",
      "source-layer": "runs",
      paint: { "line-color": ["get", "color"] },
    },
    {
      id: "run-names",
      type: "symbol",
      "source-layer": "runs",
      layout: { "text-field": ["get", "name"] },
      paint: { "text-color": ["get", "color"], "text-halo-color": "#fff" },
    },
    {
      id: "lift-casing",
      type: "line",
      "source-layer": "lifts",
      paint: { "line-color": "#fff" },
    },
    {
      id: "road_shield_us",
      type: "symbol",
      layout: { "icon-image": "road_us", "text-field": ["get", "ref"] },
    },
    {
      id: "road_oneway",
      type: "symbol",
      layout: { "icon-image": "arrow" },
    },
    { id: "satellite", type: "raster" },
    { id: "slope-terrain-overlay", type: "raster" },
    { id: "selected-run", type: "line" },
    { id: "track-line-outline-1", type: "line" },
  ];
  const styled = new TerrainPalette().prepare(layers, true);
  assert.deepEqual(styled, layers);
});

test("dark terrain recolors hillshade, ferries and cable cars", () => {
  const layers = [
    {
      id: "hillshade",
      type: "hillshade",
      paint: { "hillshade-highlight-color": "#ffedc5" },
    },
    ...["ferry", "cablecar", "cablecar-dash"].map((id) => ({
      id,
      type: "line",
      paint: { "line-color": "#aaa", "line-dasharray": [2, 3] },
    })),
  ];
  const dark = new TerrainPalette().prepare(layers, true);
  assert.notEqual(dark[0].paint["hillshade-highlight-color"], "#ffedc5");
  for (const layer of dark.slice(1)) {
    assert.notEqual(layer.paint["line-color"], "#aaa");
    assert.deepEqual(layer.paint["line-dasharray"], [2, 3]);
  }
});

test("live switches restore expressions and defaults without mutating the base", () => {
  const palette = new TerrainPalette();
  const color = ["interpolate", ["linear"], ["zoom"], 12, "#bbb", 16, "#aaa"];
  const layers = [
    { id: "building", type: "fill", paint: { "fill-color": color } },
    {
      id: "label_town",
      type: "symbol",
      layout: { "text-field": ["get", "name"], "icon-image": "town" },
      paint: { "icon-color": "#000" },
    },
    { id: "background", type: "background" },
  ];
  const original = structuredClone(layers);
  const light = palette.prepare(layers, false);
  assert.deepEqual(light[0].paint["fill-color"], color);
  assert.equal(light[1].paint["text-color"], undefined);
  const dark = palette.prepare(layers, true);
  assert.notDeepEqual(dark[0].paint["fill-color"], color);
  assert.equal(dark[1].paint["icon-color"], "#000");
  assert.deepEqual(layers, original);

  const calls = [];
  const map = {
    getLayer: (id) => id !== "background",
    setPaintProperty: (...args) => calls.push(args),
  };
  palette.update(map, true);
  palette.update(map, false);
  assert.deepEqual(calls, [
    ["building", "fill-color", dark[0].paint["fill-color"]],
    ["label_town", "text-color", dark[1].paint["text-color"]],
    ["label_town", "text-halo-color", dark[1].paint["text-halo-color"]],
    ["building", "fill-color", color],
    ["label_town", "text-color", null],
    ["label_town", "text-halo-color", null],
  ]);
  palette.prepare([], false);
  palette.update(map, true);
  assert.equal(calls.length, 6);
});

test("dark terrain outlines the uncased dashed runs and removes the outline in light", () => {
  const width = ["interpolate", ["exponential", 1.1], ["zoom"], 7, 0.25, 22, 6];
  const layers = [
    { id: "water", type: "fill", paint: { "fill-color": "#9cf" } },
    {
      id: "skitour-runs",
      type: "line",
      "source-layer": "runs",
      filter: ["has", "skitour"],
      paint: {
        "line-color": ["get", "color"],
        "line-dasharray": [3, 6],
        "line-width": width,
      },
    },
    {
      id: "downhill-runs",
      type: "line",
      "source-layer": "runs",
      paint: { "line-color": ["get", "color"], "line-width": width },
    },
  ];
  const original = structuredClone(layers);
  const palette = new TerrainPalette();

  // Light: no extra layer, ski layers untouched.
  const light = palette.prepare(layers, false);
  assert.deepEqual(
    light.map((layer) => layer.id),
    ["water", "skitour-runs", "downhill-runs"],
  );
  assert.deepEqual(light.slice(1), layers.slice(1));

  // Dark: a white outline directly under the dashed run, twice as wide,
  // with the same dash lengths and the same filter. The run itself is unchanged.
  const dark = palette.prepare(layers, true);
  assert.deepEqual(
    dark.map((layer) => layer.id),
    ["water", "skitour-runs-outline", "skitour-runs", "downhill-runs"],
  );
  const outline = dark[1];
  assert.deepEqual(outline.filter, ["has", "skitour"]);
  assert.equal(outline.paint["line-color"], "hsl(0, 0%, 100%)");
  assert.deepEqual(outline.paint["line-dasharray"], [1.5, 3]);
  assert.deepEqual(outline.paint["line-width"], [
    "interpolate",
    ["exponential", 1.1],
    ["zoom"],
    7,
    0.5,
    22,
    12,
  ]);
  assert.deepEqual(dark.slice(2), layers.slice(1));
  assert.deepEqual(layers, original);

  // A live switch adds or removes the outline, once, under its run.
  const present = new Set(["water", "skitour-runs", "downhill-runs"]);
  const calls = [];
  const map = {
    getLayer: (id) => present.has(id),
    setPaintProperty: () => {},
    addLayer: (layer, before) => {
      present.add(layer.id);
      calls.push(["add", layer.id, before]);
    },
    removeLayer: (id) => {
      present.delete(id);
      calls.push(["remove", id]);
    },
  };
  palette.update(map, true);
  palette.update(map, true);
  palette.update(map, false);
  palette.update(map, false);
  assert.deepEqual(calls, [
    ["add", "skitour-runs-outline", "skitour-runs"],
    ["remove", "skitour-runs-outline"],
  ]);
});

test("a run whose width or dashes cannot be scaled gets no outline", () => {
  const layers = [
    {
      id: "other-runs",
      type: "line",
      "source-layer": "runs",
      paint: {
        "line-dasharray": [3, 3],
        "line-width": ["step", ["zoom"], 1, 12, 2],
      },
    },
  ];
  assert.deepEqual(new TerrainPalette().prepare(layers, true), layers);
});
