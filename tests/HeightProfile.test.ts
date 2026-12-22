import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computePaddedBoundingBox,
  findSegmentIndex,
  getInterpolatedElevation,
  getInterpolatedSlope,
  interpolateLngLatAtDistance,
  isPointInBoundingBox,
  resampleElevationPoints,
} from "../src/components/utils/heightProfileMath.ts";

describe("findSegmentIndex", () => {
  const points = [{ x: 0 }, { x: 10 }, { x: 25 }, { x: 100 }];

  it("returns 0 for empty, single-element, or negative distances", () => {
    assert.equal(findSegmentIndex([], 5), 0);
    assert.equal(findSegmentIndex([{ x: 0 }], 5), 0);
    assert.equal(findSegmentIndex(points, -5), 0);
  });

  it("finds exact vertices and interior points", () => {
    assert.equal(findSegmentIndex(points, 0), 0);
    assert.equal(findSegmentIndex(points, 5), 0);
    assert.equal(findSegmentIndex(points, 10), 1);
    assert.equal(findSegmentIndex(points, 24.999), 1);
    assert.equal(findSegmentIndex(points, 25), 2);
    assert.equal(findSegmentIndex(points, 100), 3);
    assert.equal(findSegmentIndex(points, 150), 3);
  });

  it("returns the last matching index when duplicate x values exist", () => {
    const dupPoints = [{ x: 0 }, { x: 0 }, { x: 10 }, { x: 10 }, { x: 20 }];
    assert.equal(findSegmentIndex(dupPoints, 0), 1);
    assert.equal(findSegmentIndex(dupPoints, 10), 3);
  });
});

describe("getInterpolatedElevation and getInterpolatedSlope", () => {
  const profile = [
    { x: 0, y: 2000 },
    { x: 100, y: 1900 }, // 100% downhill -> 45 deg
    { x: 300, y: 1800 }, // 50% downhill -> atan(0.5)
    { x: 400, y: 1850 }, // 50% uphill -> abs 50%
  ];

  it("interpolates elevation accurately at vertices, midpoints, and boundaries", () => {
    assert.equal(getInterpolatedElevation([], 10), 0);
    assert.equal(getInterpolatedElevation(profile, 0), 2000);
    assert.equal(getInterpolatedElevation(profile, 50), 1950);
    assert.equal(getInterpolatedElevation(profile, 100), 1900);
    assert.equal(getInterpolatedElevation(profile, 200), 1850);
    assert.equal(getInterpolatedElevation(profile, 400), 1850);
    assert.equal(getInterpolatedElevation(profile, 500), 1850);
  });

  it("computes slope accurately across segments and clamps past the end", () => {
    assert.deepEqual(getInterpolatedSlope([], 0), { degrees: 0, percent: 0 });
    assert.deepEqual(getInterpolatedSlope([{ x: 0, y: 1000 }], 0), {
      degrees: 0,
      percent: 0,
    });

    const first = getInterpolatedSlope(profile, 50);
    assert.ok(Math.abs(first.degrees - 45) < 1e-9);
    assert.ok(Math.abs(first.percent - 100) < 1e-9);

    const second = getInterpolatedSlope(profile, 150);
    assert.ok(
      Math.abs(second.degrees - Math.atan(0.5) * (180 / Math.PI)) < 1e-9,
    );
    assert.ok(Math.abs(second.percent - 50) < 1e-9);

    const endClamped = getInterpolatedSlope(profile, 999);
    assert.ok(Math.abs(endClamped.percent - 50) < 1e-9);
  });

  it("handles zero-length segments safely without NaN", () => {
    const withDup = [
      { x: 0, y: 2000 },
      { x: 0, y: 1990 },
      { x: 100, y: 1890 },
    ];
    assert.equal(getInterpolatedElevation(withDup, 0), 1990);
    assert.equal(getInterpolatedElevation(withDup, 50), 1940);
    assert.ok(Math.abs(getInterpolatedSlope(withDup, 0).percent - 100) < 1e-9);
  });
});

describe("resampleElevationPoints", () => {
  it("matches binary-search linear interpolation on every sample via two-pointer sweep", () => {
    const geometryPoints = [
      { x: 0, y: 2500 },
      { x: 37, y: 2480 },
      { x: 37, y: 2475 },
      { x: 180, y: 2300 },
      { x: 420, y: 2150 },
      { x: 1000, y: 1800 },
    ];

    const resampled = resampleElevationPoints(geometryPoints, 25);
    assert.equal(resampled.length, 41);
    assert.equal(resampled[0].x, 0);
    assert.equal(resampled[resampled.length - 1].x, 1000);
    assert.equal(resampled[resampled.length - 1].y, 1800);

    for (const point of resampled) {
      const expectedY = getInterpolatedElevation(geometryPoints, point.x);
      assert.ok(
        Math.abs(point.y - expectedY) < 1e-9,
        `mismatch at x=${point.x}: got ${point.y}, expected ${expectedY}`,
      );
    }
  });

  it("handles empty and short profiles", () => {
    assert.deepEqual(resampleElevationPoints([], 25), []);
    const shortProfile = [
      { x: 0, y: 1000 },
      { x: 10, y: 995 },
    ];
    assert.deepEqual(resampleElevationPoints(shortProfile, 25), shortProfile);
  });
});

describe("interpolateLngLatAtDistance", () => {
  const coords: GeoJSON.Position[] = [
    [-122.0, 45.0, 2000],
    [-122.01, 45.01, 1900],
    [-122.03, 45.02, 1800],
  ];
  const geometryPoints = [
    { x: 0, y: 2000 },
    { x: 100, y: 1900 },
    { x: 300, y: 1800 },
  ];

  it("interpolates coordinates along cumulative distances", () => {
    assert.deepEqual(interpolateLngLatAtDistance([], [], 0), null);
    assert.deepEqual(
      interpolateLngLatAtDistance(coords, geometryPoints, 0),
      [-122.0, 45.0],
    );

    const mid1 = interpolateLngLatAtDistance(coords, geometryPoints, 50);
    assert.ok(mid1 !== null);
    assert.ok(Math.abs(mid1[0] - -122.005) < 1e-12);
    assert.ok(Math.abs(mid1[1] - 45.005) < 1e-12);

    const mid2 = interpolateLngLatAtDistance(coords, geometryPoints, 200);
    assert.ok(mid2 !== null);
    assert.ok(Math.abs(mid2[0] - -122.02) < 1e-12);
    assert.ok(Math.abs(mid2[1] - 45.015) < 1e-12);

    assert.deepEqual(
      interpolateLngLatAtDistance(coords, geometryPoints, 500),
      [-122.03, 45.02],
    );
  });
});

describe("computePaddedBoundingBox and isPointInBoundingBox", () => {
  const runLine: GeoJSON.LineString = {
    type: "LineString",
    coordinates: [
      [-106.82, 39.18, 3000],
      [-106.81, 39.19, 2700],
    ],
  };

  it("returns null for empty geometry", () => {
    assert.equal(
      computePaddedBoundingBox({ type: "LineString", coordinates: [] }),
      null,
    );
  });

  it("accepts points within 200m and rejects distant points", () => {
    const bbox = computePaddedBoundingBox(runLine, 250);
    assert.ok(bbox !== null);

    // On the run
    assert.equal(isPointInBoundingBox(-106.815, 39.185, bbox), true);
    // ~150m north of maxLat (150 / 111320 ~= 0.00135 deg)
    assert.equal(isPointInBoundingBox(-106.81, 39.19 + 0.00135, bbox), true);
    // ~500m north of maxLat (500 / 111320 ~= 0.0045 deg) -> rejected
    assert.equal(isPointInBoundingBox(-106.81, 39.19 + 0.0045, bbox), false);
    // ~500m east of maxLng (at lat 39.19, 1 deg lng ~= 86.3 km -> 500m ~= 0.0058 deg) -> rejected
    assert.equal(isPointInBoundingBox(-106.81 + 0.0058, 39.19, bbox), false);
  });

  it("accepts points on another copy of the world", () => {
    const bbox = computePaddedBoundingBox(runLine, 250);
    assert.ok(bbox !== null);
    assert.equal(isPointInBoundingBox(-106.815 + 360, 39.185, bbox), true);
    assert.equal(isPointInBoundingBox(-106.815 - 360, 39.185, bbox), true);
    assert.equal(isPointInBoundingBox(-106.7 + 360, 39.185, bbox), false);
  });

  it("clamps latitude cosine safely near polar coordinates", () => {
    const polarLine: GeoJSON.LineString = {
      type: "LineString",
      coordinates: [
        [10, 89.999, 100],
        [11, 90.0, 50],
      ],
    };
    const bbox = computePaddedBoundingBox(polarLine, 250);
    assert.ok(bbox !== null);
    assert.ok(Number.isFinite(bbox.minLng));
    assert.ok(Number.isFinite(bbox.maxLng));
    assert.ok(Number.isFinite(bbox.minLat));
    assert.ok(Number.isFinite(bbox.maxLat));
    assert.equal(isPointInBoundingBox(10.5, 89.9995, bbox), true);
  });
});
