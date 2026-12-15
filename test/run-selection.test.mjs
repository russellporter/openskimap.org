import assert from "node:assert/strict";
import { test } from "node:test";
import { RunSelection, profile } from "../src/components/RunSelection.ts";

function feature(id) {
  return {
    geometry: {
      type: "LineString",
      coordinates: [
        [0, 0],
        [0, 0.0002],
      ],
    },
    properties: {
      type: "run",
      id,
      name: id,
      skiAreas: [],
      elevationProfile: { heights: [50, 40, 35], resolution: 10 },
    },
  };
}
function fixture(refine) {
  const updates = [],
    moves = [];
  const model = new RunSelection(
    (runs, message) => updates.push({ runs, message }),
    (target) => moves.push(target),
    refine,
  );
  const click = (id) => model.select(id, false, async () => feature(id));
  const current = () => updates.at(-1);
  const ids = () => current().runs.map((run) => run.id);
  return { model, click, current, ids, moves, updates };
}

test("the first click gets the last slot when responses arrive backwards", async () => {
  const { model, click, ids, current } = fixture();
  for (const id of ["a", "b", "c", "d"]) await click(id);
  const slow = Promise.withResolvers();
  const fifth = model.select("e", false, () => slow.promise);
  await click("f");
  slow.resolve(feature("e"));
  await fifth;
  assert.deepEqual(ids(), ["a", "b", "c", "d", "e"]);
  assert.match(current().message, /Remove/);
  const { runs } = current();
  await click("f");
  assert.equal(
    current().runs,
    runs,
    "a rejection preserves the cursor's input array",
  );
});

test("removing a selected line is synchronous and frees its color", async () => {
  const { model, click, ids, current } = fixture();
  for (const id of ["a", "b", "c", "d", "e"]) await click(id);
  const color = current().runs[0].color;
  let fetched = false;
  model.select("a", false, () => {
    fetched = true;
    return Promise.resolve(feature("a"));
  });
  assert.equal(fetched, false);
  assert.deepEqual(ids(), ["b", "c", "d", "e"]);
  await click("f");
  assert.equal(current().runs[4].color, color);
});

test("only the most recent search moves the map", async () => {
  const { model, ids, moves } = fixture();
  const slow = Promise.withResolvers(),
    latest = feature("b");
  const first = model.select("a", true, () => slow.promise);
  await model.select("b", true, async () => latest);
  slow.resolve(feature("a"));
  await first;
  assert.deepEqual(ids(), ["a", "b"]);
  assert.equal(moves.length, 1);
  assert.equal(moves[0], latest.geometry);
});

test("toggling a pending line or clearing cancels obsolete requests", async () => {
  const { model, click, ids } = fixture();
  const slow = Promise.withResolvers();
  const first = model.select("a", false, () => slow.promise);
  await click("b");
  await click("a");
  assert.deepEqual(ids(), ["b"]);
  const second = model.select("a", true, () => slow.promise);
  model.clear();
  slow.resolve(feature("a"));
  await Promise.all([first, second]);
  assert.deepEqual(ids(), []);
});

test("a failed lookup is reported together with later selections", async () => {
  const { model, click, ids, current, updates } = fixture();
  const slow = Promise.withResolvers();
  const first = model.select("a", false, () => slow.promise);
  await click("b");
  assert.equal(updates.length, 0);
  slow.reject(new Error("missing"));
  await first;
  assert.equal(updates.length, 1);
  assert.deepEqual(ids(), ["b"]);
  assert.equal(current().message, "Could not load this run. Try again.");
});

test("a stalled lookup expires and its late result is ignored", async ({
  mock,
}) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const { model, current, ids, moves, updates } = fixture();
  const slow = Promise.withResolvers();
  const first = model.select("a", true, () => slow.promise);
  const latest = feature("b");
  await model.select("b", true, async () => latest);
  assert.equal(updates.length, 0);

  mock.timers.tick(10_000);
  await first;
  assert.equal(updates.length, 1);
  assert.deepEqual(ids(), ["b"]);
  assert.equal(current().message, "Could not load this run. Try again.");
  assert.deepEqual(moves, [latest.geometry]);

  slow.resolve(feature("a"));
  await slow.promise;
  assert.equal(updates.length, 1);
  assert.deepEqual(moves, [latest.geometry]);
});

test("the last sample and gradient use the actual endpoint", () => {
  const run = feature("a");
  // A 15 m meridian arc with a 10 m interval and a 5 m final interval.
  run.geometry.coordinates[1][1] = ((15 / 6371008.8) * 180) / Math.PI;
  const { distance, samples } = profile(run);
  assert.ok(Math.abs(distance - 15) < 1e-8);
  assert.equal(samples.at(-1).distance, distance);
  assert.ok(Math.abs(samples[1].pitch - 45) < 1e-8);
  run.properties.elevationProfile = null;
  assert.equal(profile(run), null);
});

const refined = [
  { distance: 0, elevation: 51, pitch: 30 },
  { distance: 5, elevation: 48, pitch: 32 },
];

test("refinement updates the stored run once in the same slot and color", async () => {
  const pending = Promise.withResolvers();
  const { click, current, updates } = fixture((run) =>
    run.id === "a" ? pending.promise : Promise.resolve(null),
  );
  await click("a");
  await click("b");
  const [a, b] = current().runs;
  assert.equal(a.detail, "profile");
  assert.deepEqual(a.samples, profile(feature("a")).samples);
  pending.resolve(refined);
  await pending.promise;
  assert.equal(updates.length, 3);
  assert.deepEqual(current().runs[0], {
    ...a,
    detail: "terrain",
    samples: refined,
  });
  assert.equal(current().runs[1], b);
});

test("removing or clearing aborts refinement and ignores results even after re-adding", async () => {
  for (const action of ["remove", "clear"]) {
    const pending = Promise.withResolvers();
    const signals = [];
    const { click, model, current, updates } = fixture((_, signal) => {
      signals.push(signal);
      return signals.length === 1 ? pending.promise : Promise.resolve(null);
    });
    await click("a");
    assert.equal(signals[0].aborted, false);
    if (action === "remove") model.remove("a");
    else model.clear();
    assert.equal(signals[0].aborted, true);
    await click("a");
    const replacement = current();
    pending.resolve(refined);
    await pending.promise;
    assert.equal(updates.length, 3);
    assert.equal(current(), replacement);
    assert.equal(current().runs[0].detail, "profile");
  }
});

test("a failed or unavailable refinement silently keeps the profile", async () => {
  const { click, current, updates } = fixture(async (run) => {
    if (run.id === "a") throw new Error("missing");
    return null;
  });
  await click("a");
  await click("b");
  assert.equal(updates.length, 2);
  assert.equal(current().message, undefined);
  for (const run of current().runs) {
    assert.equal(run.detail, "profile");
    assert.deepEqual(run.samples, profile(feature(run.id)).samples);
  }
});

test("a finished refinement keeps the message from a later selection", async () => {
  const pending = Promise.withResolvers();
  const { model, click, current } = fixture((run) =>
    run.id === "a" ? pending.promise : Promise.resolve(null),
  );
  await click("a");
  await model.select("b", false, async () => {
    throw new Error("missing");
  });
  assert.equal(current().message, "Could not load this run. Try again.");
  pending.resolve(refined);
  await pending.promise;
  assert.equal(current().runs[0].detail, "terrain");
  assert.equal(current().message, "Could not load this run. Try again.");
});

test("the stored drop does not change when samples are refined", async () => {
  const { click, current } = fixture(async () => refined);
  await click("a");
  await new Promise((r) => setImmediate(r));
  assert.equal(current().runs[0].detail, "terrain");
  assert.equal(current().runs[0].drop, 15);
});
