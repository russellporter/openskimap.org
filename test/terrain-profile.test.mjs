import assert from "node:assert/strict";
import { test } from "node:test";
import { distance } from "@turf/distance";
import {
  linePoints,
  pitchSeries,
  terrainSamples,
} from "../src/components/TerrainProfile.ts";

function close(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} != ${expected}`);
}

test("line points divide a bent line evenly and land on the exact endpoint", () => {
  const start = [7, 46];
  const bend = [7, 46.0002];
  const end = [7.0003, 46.0002];
  const length =
    distance(start, bend, { units: "meters" }) +
    distance(bend, end, { units: "meters" });
  const points = linePoints([start, start, bend, end], 5);
  assert.deepEqual(points[0], { lng: 7, lat: 46, distance: 0 });
  assert.deepEqual(points.at(-1), {
    lng: end[0],
    lat: end[1],
    distance: length,
  });
  assert.equal(points[1].lng, start[0]);
  assert.equal(points.at(-2).lat, end[1]);
  for (let i = 1; i < points.length; i++) {
    const gap = points[i].distance - points[i - 1].distance;
    assert.ok(gap <= 5);
    close(gap, length / (points.length - 1));
  }
});

const zoom = 15;
const size = 512;
const middle = 2 ** (zoom - 1);
const degreesPerPixel = 360 / (2 ** zoom * size);
const line = [
  [-5.25 * degreesPerPixel, 0],
  [7.5 * degreesPerPixel, 0],
];

function planeTile(x, y) {
  const data = new Float32Array(size * size);
  for (let i = 0; i < data.length; i++) {
    const px = (x - middle) * size + (i % size);
    const py = (y - middle) * size + Math.floor(i / size);
    data[i] = 1000 - px + 0.5 * py;
  }
  return { width: size, height: size, data };
}

test("a plane across tile edges gives the same slope even at the ends", async () => {
  const { signal } = new AbortController();
  const calls = [];
  const ready = Promise.withResolvers();
  const result = terrainSamples(
    line,
    async (z, x, y, receivedSignal) => {
      assert.equal(z, zoom);
      assert.equal(receivedSignal, signal);
      calls.push([x - middle, y - middle]);
      await ready.promise;
      return planeTile(x, y);
    },
    signal,
    { zoom, spacing: 3, window: 7 },
  );
  // The line lies on a horizontal seam and crosses a vertical one.
  assert.deepEqual(calls.sort(), [
    [-1, -1],
    [-1, 0],
    [0, -1],
    [0, 0],
  ]);
  ready.resolve();
  const samples = await result;
  const length = distance(...line, { units: "meters" });
  assert.equal(samples.length, Math.ceil(length / 3) + 1);
  const slope = 12.75 / length;
  for (const sample of samples) {
    const x = -5.25 + slope * sample.distance;
    close(sample.elevation, 1000 - (x - 0.5) + 0.5 * -0.5);
    close(sample.pitch, (Math.atan(slope) * 180) / Math.PI);
  }
  assert.equal(calls.length, 4);
});

test("pitch interpolates the heights at both window edges and allows uphill", () => {
  const pitches = pitchSeries([0, 4, 10], [10, 6, 18], 6);
  // The window slides inward at the end so it keeps its full width.
  close(pitches[0], 0);
  close(pitches[1], (Math.atan(-0.5) * 180) / Math.PI);
  close(pitches[2], (Math.atan(-2) * 180) / Math.PI);
});

test("one rejected tile or missing pixel discards the entire profile", async () => {
  const { signal } = new AbortController();
  for (const missing of [null, NaN, Infinity, -10000, -12000]) {
    const samples = await terrainSamples(
      line,
      async (_, x, y) => {
        const tile = planeTile(x, y);
        if (x === middle - 1 && y === middle - 1) {
          if (missing === null) throw new Error("tile unavailable");
          tile.data[tile.data.length - 6] = missing;
        }
        return tile;
      },
      signal,
      { zoom },
    );
    assert.equal(samples, null);
  }
});

test("aborted requests and lines with no length give no samples", async () => {
  const controller = new AbortController();
  let calls = 0;
  const load = async (_, x, y) => {
    calls++;
    return planeTile(x, y);
  };
  for (const coordinates of [[], [line[0]], [line[0], line[0]]]) {
    assert.equal(
      await terrainSamples(coordinates, load, controller.signal),
      null,
    );
  }
  assert.equal(calls, 0);
  const result = terrainSamples(line, load, controller.signal, { zoom });
  controller.abort();
  assert.equal(await result, null);
  const before = calls;
  assert.equal(await terrainSamples(line, load, controller.signal), null);
  assert.equal(calls, before);
});

test("aborting settles the profile even if a tile never responds", async () => {
  const controller = new AbortController();
  const stalled = Promise.withResolvers();
  const result = terrainSamples(line, () => stalled.promise, controller.signal);
  controller.abort();
  assert.equal(await result, null);
});

test("a steep first 5 m is measured over a full window, not a clipped one", () => {
  const pitches = pitchSeries([0, 5, 15], [105, 100, 100], 10);
  close(pitches[0], (Math.atan2(5, 10) * 180) / Math.PI);
});

test("a segment across the antimeridian requests tiles on both sides, not the rest of the world", async () => {
  const { signal } = new AbortController();
  const requested = new Set();
  const samples = await terrainSamples(
    [
      [179.9999, 60],
      [-179.9999, 60],
    ],
    async (z, x, y) => {
      requested.add(x);
      return { width: size, height: size, data: new Float32Array(size * size) };
    },
    signal,
  );
  assert.ok(samples);
  assert.ok(samples.every((s) => s.elevation === 0));
  assert.deepEqual(
    [...requested].sort((a, b) => a - b),
    [0, 2 ** 14 - 1],
  );
});
