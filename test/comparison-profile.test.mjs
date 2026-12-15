import assert from "node:assert/strict";
import test from "node:test";
import { LineElement } from "chart.js";
import { chartData, readingAt } from "../src/components/ComparisonProfile.ts";

test("the plotted gradient holds the same pitch as the cursor through each interval", () => {
  const run = {
    distance: 17,
    samples: [
      { distance: 0, pitch: 10, elevation: 100 },
      { distance: 9, pitch: 35, elevation: 98 },
      { distance: 17, pitch: 35, elevation: 92 },
    ],
  };
  const [dataset] = chartData([run], "pitch", "distance", "finish").datasets;
  const path = [];
  const point = (x, y) => path.push([x, y]);
  const line = new LineElement({
    options: {
      stepped: dataset.stepped,
      spanGaps: false,
      borderDash: [],
      tension: 0,
    },
    points: dataset.data,
  });
  line.path({ moveTo: point, lineTo: point });
  assert.deepEqual(path.slice(0, 4), [
    [0, 10],
    [9, 10],
    [9, 35],
    [17, 35],
  ]);
  assert.deepEqual(readingAt(run, 4.5), { pitch: 10, elevation: 99 });
  assert.equal(readingAt(run, 9).pitch, 35);
  assert.equal(readingAt(run, 17).pitch, 35);
});

test("terrain gradients and cursor readings interpolate between samples", () => {
  const run = {
    detail: "terrain",
    distance: 5,
    samples: [
      { distance: 0, pitch: 20, elevation: 100 },
      { distance: 5, pitch: -10, elevation: 99 },
    ],
  };
  const [terrain, stored] = chartData(
    [run, { ...run, detail: "profile" }],
    "pitch",
    "distance",
    "finish",
  ).datasets;
  assert.equal(terrain.stepped, false);
  assert.equal(stored.stepped, "before");
  assert.deepEqual(readingAt(run, 2), { pitch: 8, elevation: 99.6 });
  assert.deepEqual(readingAt(run, 5), { pitch: -10, elevation: 99 });
});
