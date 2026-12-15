import assert from "node:assert/strict";
import { test } from "node:test";
import { sampleWoodland } from "../src/components/utils/WoodlandSamples.ts";

const circumference = 40030228.884;
const radians = Math.PI / 180;
const mercatorY = (latitude) =>
  -Math.asinh(Math.tan(latitude * radians)) / (2 * Math.PI);

function position(x, y) {
  return [
    (x * 360) / circumference,
    Math.atan(Math.sinh((-y * 2 * Math.PI) / circumference)) / radians,
  ];
}

function ring(left, top, right, bottom) {
  return [
    position(left, top),
    position(right, top),
    position(right, bottom),
    position(left, bottom),
    position(left, top),
  ];
}

function polygon(...coordinates) {
  return { type: "Polygon", coordinates };
}

function trees(samples) {
  assert.ok(samples instanceof Float32Array);
  assert.equal(samples.length % 4, 0);
  return Array.from({ length: samples.length / 4 }, (_, i) =>
    Array.from(samples.slice(i * 4, i * 4 + 4)),
  );
}

const center = [0, 0];
const woods = [polygon(ring(-5000, -5000, 5000, 5000))];

test("clips to a north-up square and generates deterministic appearance", () => {
  const input = { center, radius: 150, woods, clearings: [] };
  const samples = sampleWoodland(input);
  assert.deepEqual(samples, sampleWoodland(input));
  const data = trees(samples);
  assert.ok(data.length > 450 && data.length < 650);
  assert.ok(
    data.every(
      ([x, y, height, seed]) =>
        Math.abs(x) <= 150 &&
        Math.abs(y) <= 150 &&
        height >= 9 &&
        height <= 29 &&
        seed >= 0 &&
        seed <= 1,
    ),
  );
  assert.ok(new Set(data.map(([, , height]) => height)).size > 100);
});

test("distributes candidates across latitude subrows and sorts by seed", () => {
  const data = trees(
    sampleWoodland({ center, radius: 150, woods, clearings: [] }),
  );
  const latitudes = new Set(data.map(([, y]) => y));
  assert.ok(latitudes.size > 100);
  for (let i = 1; i < data.length; i++) {
    assert.ok(data[i - 1][3] <= data[i][3]);
  }
});

test("unions overlapping woods and preserves holes and tile seams", () => {
  const whole = polygon(ring(-250, -250, 250, 250));
  const fragments = [
    {
      type: "MultiPolygon",
      coordinates: [[ring(-250, -250, 0, 250)], [ring(0, -250, 250, 250)]],
    },
    polygon(ring(-30, -250, 30, 250)),
  ];
  const input = { center, radius: 220, clearings: [] };
  const sample = (...woods) => sampleWoodland({ ...input, woods });
  assert.deepEqual(sample(whole), sample(...fragments));
  const hole = (x, y) => Math.abs(x) < 80 && Math.abs(y) < 80;
  const expected = trees(sample(whole)).filter(([x, y]) => !hole(x, y));
  assert.deepEqual(
    trees(sample(polygon(whole.coordinates[0], ring(-80, -80, 80, 80)))),
    expected,
  );
});

test("clears polygons with holes and buffers lines through endpoints", () => {
  const input = { center, radius: 180, woods };
  const clearings = [
    {
      type: "MultiPolygon",
      coordinates: [[ring(-80, 50, 80, 130), ring(-30, 75, 30, 105)]],
    },
    {
      type: "MultiLineString",
      coordinates: [
        [position(-100, -20), position(100, -20)],
        [position(130, -100), position(130, 100)],
      ],
    },
    {
      type: "LineString",
      coordinates: [position(-170, -130), position(-130, -170)],
    },
  ];
  const baseline = trees(sampleWoodland({ ...input, clearings: [] }));
  const expected = baseline.filter(([x, y]) => {
    const insideArea = Math.abs(x) < 80 && y > 50 && y < 130;
    const insideHole = Math.abs(x) < 30 && y > 75 && y < 105;
    const horizontalDistance = Math.hypot(
      Math.max(Math.abs(x) - 100, 0),
      y + 20,
    );
    const verticalDistance = Math.hypot(
      x - 130,
      Math.max(Math.abs(y) - 100, 0),
    );
    const t = Math.max(0, Math.min(1, (x - y + 40) / 80));
    const diagonalDistance = Math.hypot(
      x - (-170 + 40 * t),
      y - (-130 - 40 * t),
    );
    return (
      (!insideArea || insideHole) &&
      Math.min(horizontalDistance, verticalDistance, diagonalDistance) >= 11
    );
  });
  assert.ok(expected.length < baseline.length);
  assert.deepEqual(trees(sampleWoodland({ ...input, clearings })), expected);
});

test("keeps positions and appearance stable across pans over the antimeridian", () => {
  const woods = [
    polygon([
      [179.95, 49.95],
      [-179.95, 49.95],
      [-179.95, 50.05],
      [179.95, 50.05],
      [179.95, 49.95],
    ]),
  ];
  const centerA = [179.999, 49.999];
  const centerB = [-179.999, 50.001];
  const inputs = { radius: 550, woods, clearings: [] };
  function worldTrees([lon, lat], samples) {
    const scale = circumference * Math.cos(lat * radians);
    const centerX = lon < 0 ? lon + 360 : lon;
    return trees(samples).map(([x, y, height, seed]) => [
      centerX / 360 + x / scale,
      mercatorY(lat) + y / scale,
      height,
      seed,
    ]);
  }

  const a = worldTrees(centerA, sampleWoodland({ ...inputs, center: centerA }));
  const b = worldTrees(centerB, sampleWoodland({ ...inputs, center: centerB }));
  const overlap = ([x, y]) =>
    Math.abs(x - 0.5) < 0.000013 && Math.abs(y - mercatorY(50)) < 0.00001;
  const sharedA = a.filter(overlap);
  const sharedB = b.filter(overlap);
  assert.ok(sharedA.length > 1000);
  assert.equal(sharedA.length, sharedB.length);
  sharedA.forEach(([x, y, height, seed], i) => {
    const [otherX, otherY, otherHeight, otherSeed] = sharedB[i];
    assert.ok(Math.abs(x - otherX) < 1e-10);
    assert.ok(Math.abs(y - otherY) < 1e-10);
    assert.equal(height, otherHeight);
    assert.equal(seed, otherSeed);
  });
});

test("handles malformed coordinates and out-of-range sample windows", () => {
  const input = {
    center,
    radius: 150,
    woods: [
      polygon([
        [0, 0],
        [NaN, 10],
        [1, 1],
      ]),
    ],
    clearings: [],
  };
  assert.equal(sampleWoodland(input).length, 0);
  assert.equal(sampleWoodland({ ...input, woods, radius: Infinity }).length, 0);
  assert.equal(sampleWoodland({ ...input, woods, radius: 6000 }).length, 0);
  assert.equal(sampleWoodland({ ...input, woods, center: [0, 90] }).length, 0);
});
