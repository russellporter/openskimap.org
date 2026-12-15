import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import {
  COMPARISON_LINE_LAYER_ID,
  removeComparisonLines,
  watchComparisonLines,
} from "../src/components/ComparisonMapLayers.ts";

const geometry = {
  type: "LineString",
  coordinates: [
    [0, 0],
    [1, 1],
  ],
};
const run = { id: "run-id", color: "#1463df", geometry };

test("restores tappable comparison lines after a style diff without refreshing intact lines", () => {
  const map = new EventEmitter();
  const sources = new Map();
  const layers = new Map();
  let sourceUpdates = 0;
  Object.assign(map, {
    getStyle: () => ({}),
    getSource: (id) => sources.get(id),
    addSource: (id, { data }) =>
      sources.set(id, {
        data,
        setData: () => sourceUpdates++,
      }),
    getLayer: (id) => layers.get(id),
    addLayer: (layer) => layers.set(layer.id, layer),
    removeLayer: (id) => layers.delete(id),
    removeSource: (id) => sources.delete(id),
  });

  const stopWatching = watchComparisonLines(map, [run]);
  layers.clear();
  sources.clear();

  map.emit("idle");
  const line = layers.get(COMPARISON_LINE_LAYER_ID);
  assert.ok(line.id.includes("tappable"));
  assert.equal(layers.size, 2);
  assert.equal(sources.get(line.source).data.features[0].properties.id, run.id);

  map.emit("idle");
  assert.equal(sourceUpdates, 0);

  stopWatching();
  removeComparisonLines(map);
  map.emit("idle");
  map.emit("style.load");
  assert.equal(layers.size, 0);
  assert.equal(sources.size, 0);
});
