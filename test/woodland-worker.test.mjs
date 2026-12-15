import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { LngLat } from "maplibre-gl";
import { attachWoodlands } from "../src/components/Woodlands.ts";

class TestMap extends EventEmitter {
  center = new LngLat(-72, 44);
  moving = false;
  repaints = 0;
  trees = [];
  layers = new Map([["landcover-wood", {}]]);
  supportsWoodland = true;

  getZoom = () => 15;
  getPitch = () => 45;
  getTerrain = () => ({});
  getSource = () => ({});
  getCenter = () => this.center;
  getCanvas = () => ({ clientWidth: 1200, clientHeight: 800 });
  getStyle = () => ({ layers: [] });
  getLayer = (id) => this.layers.get(id);
  isMoving = () => this.moving;

  querySourceFeatures = (source, { sourceLayer }) =>
    sourceLayer === "lifts" || sourceLayer === "landcover"
      ? [{ geometry: { type: "Polygon", coordinates: [] } }]
      : [];

  addLayer(layer) {
    Object.defineProperty(layer, "supported", { value: this.supportsWoodland });
    layer.setTrees = (center, radius, data) =>
      this.trees.push({ center, radius, data });
    this.layers.set(layer.id, layer);
  }

  removeLayer(id) {
    this.layers.delete(id);
    this.trees.length = 0;
  }

  triggerRepaint() {
    this.repaints++;
  }
}

function setup(t) {
  const requests = [];
  let constructorFails = false;
  let attempts = 0;
  const originalWorker = globalThis.Worker;
  globalThis.Worker = class {
    constructor() {
      attempts++;
      if (constructorFails) throw new Error("Worker unavailable");
      requests.push(this);
    }
    postMessage(input) {
      this.input = input;
    }
    terminate() {
      this.terminated = true;
    }
    finish(data = new Float32Array([1, 2, 16, 0.2])) {
      this.onmessage({ data });
    }
  };
  t.after(() => {
    if (originalWorker === undefined) delete globalThis.Worker;
    else globalThis.Worker = originalWorker;
  });

  const map = new TestMap();
  attachWoodlands(map);
  return {
    map,
    requests,
    get attempts() {
      return attempts;
    },
    failConstructor(value) {
      constructorFails = value;
    },
  };
}

test("a tile update during an active request rearms idle when its result is discarded", (t) => {
  const { map, requests } = setup(t);
  map.emit("idle");
  map.emit("sourcedata", { sourceId: "openmaptiles", tile: {} });
  map.emit("idle");
  assert.equal(requests.length, 1);

  requests[0].finish();
  assert.deepEqual(map.trees, []);
  assert.equal(map.repaints, 1);
  assert.equal(requests[0].terminated, true);

  map.emit("idle");
  assert.equal(requests.length, 2);
  requests[1].finish();
  assert.equal(map.trees.length, 1);
});

test("an active drag rejects old trees and defers sampling until moveend", (t) => {
  const { map, requests } = setup(t);
  map.emit("idle");
  map.moving = true;
  map.center = new LngLat(-72.002, 44.001);

  requests[0].finish();
  assert.deepEqual(map.trees, []);
  map.emit("idle");
  assert.equal(requests.length, 1);

  map.moving = false;
  map.emit("moveend");
  map.emit("idle");
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].input.center, map.center.toArray());
  requests[1].finish();
  assert.equal(map.trees.length, 1);
});

test("a worker module error preserves trees and retries only after movement ends", (t) => {
  const state = setup(t);
  const { map, requests } = state;
  map.emit("idle");
  requests[0].finish();
  const [displayed] = map.trees;

  map.emit("moveend");
  map.emit("idle");
  requests[1].onerror(new Error("Worker module did not load"));
  assert.equal(requests[1].terminated, true);
  map.emit("sourcedata", { sourceId: "openskimap", tile: {} });
  map.emit("idle");
  assert.equal(state.attempts, 2);
  assert.deepEqual(map.trees, [displayed]);

  map.emit("moveend");
  map.emit("idle");
  requests[2].finish();
  assert.equal(map.trees.length, 2);
});

test("a worker constructor error preserves trees and retries on style load", (t) => {
  const state = setup(t);
  const { map, requests } = state;
  map.emit("idle");
  requests[0].finish();
  const [displayed] = map.trees;

  state.failConstructor(true);
  map.emit("moveend");
  map.emit("idle");
  map.emit("idle");
  assert.equal(state.attempts, 2);
  assert.deepEqual(map.trees, [displayed]);

  state.failConstructor(false);
  map.emit("style.load");
  map.emit("idle");
  requests[1].finish();
  assert.equal(map.trees.length, 2);
});

test("missing GL support permanently disables sampling", (t) => {
  const state = setup(t);
  const { map } = state;
  map.supportsWoodland = false;
  map.emit("idle");
  map.supportsWoodland = true;
  map.emit("moveend");
  map.emit("style.load");
  map.emit("idle");
  assert.equal(state.attempts, 0);
  assert.equal(map.layers.size, 1);
});
