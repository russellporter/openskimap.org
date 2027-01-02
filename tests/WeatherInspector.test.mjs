import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { createServer } from "vite";

function createTestManifest({
  run = "live",
  frameCount = 100,
  tileSize = 256,
  missingByFrame = {},
} = {}) {
  const start = Date.parse("2026-01-01T00:00:00Z");
  const frames = Array.from({ length: frameCount }, (_, i) => ({
    time: new Date(start + i * 3600 * 1000).toISOString(),
    key: `f${String(i).padStart(3, "0")}`,
    ...(missingByFrame[i] ? { missing: missingByFrame[i] } : {}),
  }));
  return {
    run,
    corners: [
      [9.73, 46.433],
      [13.122, 47.977],
    ],
    map_tiles: {
      url: "tiles/{key}/{layer}/{z}/{x}/{y}.png",
      values: "values/{key}/{layer}/{x}/{y}.png",
      size: tileSize,
      minzoom: 6,
      maxzoom: 8,
      bounds: [9.73, 46.433, 13.122, 47.977],
    },
    frames,
    now: Math.floor(frameCount / 2),
    layers: {
      depth_cm: { title: "Snow depth", unit: "cm", min: 0, max: 300 },
      hn24_cm: { title: "New snow (24 h)", unit: "cm", min: 0, max: 100 },
      wind_kmh: { title: "Wind", unit: "km/h", min: 0, max: 120 },
      gust_kmh: { title: "Wind gusts", unit: "km/h", min: 0, max: 150 },
      freezing_m: { title: "Freezing level", unit: "m", min: 0, max: 4000 },
    },
  };
}

describe("WeatherInspector bounded parallel pool and dynamic valueCache", () => {
  let server;
  let dataMod;
  let inspectorMod;

  before(async () => {
    if (!globalThis.location) {
      globalThis.location = {
        hostname: "openskimap.org",
        origin: "https://openskimap.org",
        href: "https://openskimap.org/",
      };
    }
    server = await createServer({
      server: { middlewareMode: true, hmr: false },
      appType: "custom",
      logLevel: "error",
    });
    dataMod = await server.ssrLoadModule("/src/weather/data.ts");
    inspectorMod = await server.ssrLoadModule(
      "/src/weather/WeatherInspector.tsx",
    );
  });

  after(async () => {
    await server?.close();
  });

  beforeEach(() => {
    dataMod.clearValueCache();
  });

  it("prioritizes active frame and primary chart layers before secondary layers", () => {
    const manifest = createTestManifest({ frameCount: 6 });
    const { tasks, neededLayers } = inspectorMod.buildChartTileTasks(
      manifest,
      3,
    );

    assert.deepEqual(neededLayers, [
      "depth_cm",
      "hn24_cm",
      "wind_kmh",
      "gust_kmh",
      "freezing_m",
    ]);

    // First 5 tasks are the active frame (index 3) in layer priority order.
    assert.deepEqual(tasks.slice(0, 5), [
      { layer: "depth_cm", frameIndex: 3 },
      { layer: "hn24_cm", frameIndex: 3 },
      { layer: "wind_kmh", frameIndex: 3 },
      { layer: "gust_kmh", frameIndex: 3 },
      { layer: "freezing_m", frameIndex: 3 },
    ]);

    // Remaining frames are scheduled layer-by-layer in priority order.
    const rest = tasks.slice(5);
    assert.equal(rest.length, 5 * 5);
    assert.ok(rest.slice(0, 5).every((t) => t.layer === "depth_cm"));
    assert.ok(rest.slice(5, 10).every((t) => t.layer === "hn24_cm"));
    assert.ok(rest.slice(10, 15).every((t) => t.layer === "wind_kmh"));
    assert.ok(rest.slice(15, 20).every((t) => t.layer === "gust_kmh"));
    assert.ok(rest.slice(20, 25).every((t) => t.layer === "freezing_m"));
  });

  it("dispatches bounded parallel fetches and emits charts progressively", async () => {
    const manifest = createTestManifest({ frameCount: 30 });
    const concurrency = inspectorMod.CHART_TILE_CONCURRENCY;
    assert.ok(concurrency >= 12 && concurrency <= 16);

    let inFlight = 0;
    let maxInFlight = 0;
    let totalCalls = 0;
    const readyOrder = [];
    const callsAtChartReady = {};
    const waveAtChartReady = {};
    let wave = 0;
    let pendingResolvers = [];

    const fetchByte = (_run, _manifest, key, layer) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      totalCalls += 1;
      const idx = Number(key.slice(1));
      const val = ((idx + layer.length) % 200) + 1;
      return new Promise((resolve) => {
        pendingResolvers.push(() => {
          inFlight -= 1;
          resolve(val);
        });
      });
    };

    const poolPromise = inspectorMod.loadChartSeriesPool({
      run: manifest.run,
      manifest,
      lng: 11.0,
      lat: 47.0,
      activeFrameIndex: 10,
      fetchByte,
      isCancelled: () => false,
      onChartReady: (chartId, series) => {
        readyOrder.push(chartId);
        callsAtChartReady[chartId] = totalCalls;
        waveAtChartReady[chartId] = wave;
        for (const vals of Object.values(series)) {
          assert.equal(vals.length, 30);
        }
      },
    });

    // Advance deterministic network waves until the pool completes.
    while (true) {
      await new Promise((resolve) => setImmediate(resolve));
      if (pendingResolvers.length === 0) break;
      wave += 1;
      const batch = pendingResolvers;
      pendingResolvers = [];
      for (const done of batch) {
        done();
      }
    }
    await poolPromise;

    assert.equal(totalCalls, 30 * 5);
    assert.equal(
      maxInFlight,
      concurrency,
      `expected pool to reach concurrency ${concurrency}, saw ${maxInFlight}`,
    );
    assert.equal(
      wave,
      Math.ceil((30 * 5) / concurrency),
      `expected ${Math.ceil((30 * 5) / concurrency)} parallel waves (vs 30 serial waves per layer), saw ${wave}`,
    );
    // Progressive emission: depth and hn24 finish in early waves before all 150 fetches finish.
    assert.deepEqual(readyOrder, ["depth", "hn24", "wind", "freezing"]);
    assert.ok(
      waveAtChartReady.depth < wave,
      `expected depth chart to emit before final wave ${wave}, emitted on wave ${waveAtChartReady.depth}`,
    );
    assert.ok(
      waveAtChartReady.hn24 < wave,
      `expected hn24 chart to emit before final wave ${wave}, emitted on wave ${waveAtChartReady.hn24}`,
    );
    assert.ok(callsAtChartReady.depth < totalCalls);
    assert.ok(callsAtChartReady.hn24 < totalCalls);
  });

  it("stops scheduling queued frames immediately on cancellation and discards stale results", async () => {
    const manifest = createTestManifest({ frameCount: 40 });
    let cancelled = false;
    let started = 0;
    const emitted = [];

    const fetchByte = async () => {
      started += 1;
      if (started === 12) {
        cancelled = true;
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
      return 42;
    };

    await inspectorMod.loadChartSeriesPool({
      run: manifest.run,
      manifest,
      lng: 11.0,
      lat: 47.0,
      activeFrameIndex: 0,
      fetchByte,
      isCancelled: () => cancelled,
      onChartReady: (chartId) => {
        emitted.push(chartId);
      },
    });

    assert.equal(
      started,
      12,
      "no additional queued tasks should start after cancellation",
    );
    assert.deepEqual(
      emitted,
      [],
      "no stale chart updates should be emitted after cancellation",
    );
  });

  it("preserves missing-layer handling, failed-tile null fallbacks, and exact valueOf output", async () => {
    const manifest = createTestManifest({
      frameCount: 4,
      missingByFrame: {
        1: ["depth_cm"],
        0: ["freezing_m"],
        2: ["freezing_m"],
        3: ["freezing_m"],
      },
    });
    // Mark frame 1 missing for freezing_m too so all freezing_m frames are missing.
    manifest.frames[1].missing.push("freezing_m");

    const requested = [];
    const seriesMap = {};

    const fetchByte = async (_run, _manifest, key, layer) => {
      requested.push(`${layer}:${key}`);
      if (layer === "depth_cm" && key === "f002") {
        throw new Error("network failure");
      }
      if (layer === "depth_cm" && key === "f003") {
        return 0;
      }
      return 128;
    };

    await inspectorMod.loadChartSeriesPool({
      run: manifest.run,
      manifest,
      lng: 11.0,
      lat: 47.0,
      activeFrameIndex: 0,
      fetchByte,
      isCancelled: () => false,
      onChartReady: (_chartId, series) => {
        Object.assign(seriesMap, series);
      },
    });

    assert.ok(!requested.includes("depth_cm:f001"));
    assert.ok(!requested.some((r) => r.startsWith("freezing_m:")));
    assert.deepEqual(seriesMap.freezing_m, [null, null, null, null]);
    assert.equal(
      seriesMap.depth_cm[0],
      dataMod.valueOf(manifest, "depth_cm", 128),
    );
    assert.equal(seriesMap.depth_cm[1], null);
    assert.equal(seriesMap.depth_cm[2], null);
    assert.equal(seriesMap.depth_cm[3], null);
  });

  it("reuses a single scratch canvas with willReadFrequently and decodes identical red-channel bytes", async () => {
    const origDocument = globalThis.document;
    const origImage = globalThis.Image;

    let canvasCreations = 0;
    let contextOptionsSeen = null;
    let clearRectCalls = 0;
    const tileImages = new Map();

    globalThis.Image = class FakeImage {
      constructor() {
        this.width = 4;
        this.height = 4;
        this.src = "";
        this.crossOrigin = "";
      }
      async decode() {
        const seed = tileImages.get(this.src) ?? 1;
        this._pixels = new Uint8ClampedArray(this.width * this.height * 4);
        for (let i = 0; i < this.width * this.height; i++) {
          this._pixels[4 * i] = (seed + i) % 256;
          this._pixels[4 * i + 1] = 10;
          this._pixels[4 * i + 2] = 20;
          this._pixels[4 * i + 3] = 255;
        }
      }
    };

    globalThis.document = {
      createElement(tag) {
        assert.equal(tag, "canvas");
        canvasCreations += 1;
        let currentPixels = null;
        return {
          width: 0,
          height: 0,
          getContext(type, options) {
            assert.equal(type, "2d");
            contextOptionsSeen = options;
            return {
              clearRect() {
                clearRectCalls += 1;
                currentPixels = null;
              },
              drawImage(img) {
                currentPixels = img._pixels;
              },
              getImageData(_x, _y, w, h) {
                return {
                  data: currentPixels ?? new Uint8ClampedArray(w * h * 4),
                };
              },
            };
          },
        };
      },
    };

    try {
      const manifest = createTestManifest({ frameCount: 5, tileSize: 4 });
      for (let i = 0; i < 5; i++) {
        const key = manifest.frames[i].key;
        const url = `${dataMod.runBaseUrl(manifest.run)}values/${key}/depth_cm/135/90.png`;
        tileImages.set(url, (i + 1) * 17);
      }

      const bytes = [];
      for (let i = 0; i < 5; i++) {
        const b = await dataMod.byteAt(
          manifest.run,
          manifest,
          manifest.frames[i].key,
          "depth_cm",
          11.0,
          47.0,
        );
        bytes.push(b);
      }

      assert.equal(
        canvasCreations,
        1,
        "expected exactly one reused scratch canvas across 5 decoded tiles",
      );
      assert.deepEqual(contextOptionsSeen, { willReadFrequently: true });
      assert.equal(
        clearRectCalls,
        4,
        "expected clearRect before reusing same-sized scratch canvas",
      );
      assert.equal(new Set(bytes).size, 5);
    } finally {
      globalThis.document = origDocument;
      globalThis.Image = origImage;
    }
  });

  it("retains 500 tiles across 100 frames without eviction and triggers zero repeat fetches on scrub-back", async () => {
    const origDocument = globalThis.document;
    const origImage = globalThis.Image;

    const decodeCounts = new Map();
    const tileSize = 256;

    globalThis.Image = class FakeTileImage {
      constructor() {
        this.width = tileSize;
        this.height = tileSize;
        this.src = "";
        this.crossOrigin = "";
      }
      async decode() {
        decodeCounts.set(this.src, (decodeCounts.get(this.src) ?? 0) + 1);
      }
    };

    const sharedRgba = new Uint8ClampedArray(tileSize * tileSize * 4);
    sharedRgba.fill(77);

    globalThis.document = {
      createElement() {
        return {
          width: 0,
          height: 0,
          getContext() {
            return {
              clearRect() {},
              drawImage() {},
              getImageData() {
                return { data: sharedRgba };
              },
            };
          },
        };
      },
    };

    try {
      const manifest = createTestManifest({
        frameCount: 100,
        tileSize,
      });

      await inspectorMod.loadChartSeriesPool({
        run: manifest.run,
        manifest,
        lng: 11.0,
        lat: 47.0,
        activeFrameIndex: 50,
        isCancelled: () => false,
        onChartReady: () => {},
      });

      const statsAfterLoad = dataMod.getValueCacheStats();
      assert.equal(
        statsAfterLoad.entries,
        500,
        "all 100 frames * 5 layers = 500 tiles must remain cached",
      );
      assert.equal(statsAfterLoad.bytes, 500 * tileSize * tileSize);
      assert.ok(statsAfterLoad.maxBytes >= statsAfterLoad.bytes);
      assert.ok(statsAfterLoad.maxBytes <= dataMod.HARD_VALUE_CACHE_MAX_BYTES);

      const totalDecodesBeforeScrub = Array.from(decodeCounts.values()).reduce(
        (a, b) => a + b,
        0,
      );
      assert.equal(totalDecodesBeforeScrub, 500);

      // Scrub back to frame 0 across all 5 chart layers — zero repeat fetches!
      for (const layer of [
        "depth_cm",
        "hn24_cm",
        "wind_kmh",
        "gust_kmh",
        "freezing_m",
      ]) {
        const b = await dataMod.byteAt(
          manifest.run,
          manifest,
          manifest.frames[0].key,
          layer,
          11.0,
          47.0,
        );
        assert.equal(b, 77);
      }

      const totalDecodesAfterScrub = Array.from(decodeCounts.values()).reduce(
        (a, b) => a + b,
        0,
      );
      assert.equal(
        totalDecodesAfterScrub,
        500,
        "scrubbing back to frame 0 must trigger zero repeat tile fetches",
      );
    } finally {
      globalThis.document = origDocument;
      globalThis.Image = origImage;
    }
  });

  it("enforces the hard 64 MiB upper byte bound on valueCache across huge workloads", async () => {
    const origDocument = globalThis.document;
    const origImage = globalThis.Image;

    // 512x512 tiles = 256 KiB each; 300 tiles = 75 MiB > 64 MiB hard cap.
    const tileSize = 512;
    const sharedRgba = new Uint8ClampedArray(tileSize * tileSize * 4);
    sharedRgba.fill(55);

    globalThis.Image = class FakeLargeTile {
      constructor() {
        this.width = tileSize;
        this.height = tileSize;
        this.src = "";
        this.crossOrigin = "";
      }
      async decode() {}
    };

    globalThis.document = {
      createElement() {
        return {
          width: 0,
          height: 0,
          getContext() {
            return {
              clearRect() {},
              drawImage() {},
              getImageData() {
                return { data: sharedRgba };
              },
            };
          },
        };
      },
    };

    try {
      const manifest = createTestManifest({
        frameCount: 300,
        tileSize,
      });

      for (let i = 0; i < 300; i++) {
        await dataMod.byteAt(
          manifest.run,
          manifest,
          manifest.frames[i].key,
          "depth_cm",
          11.0,
          47.0,
        );
      }

      const stats = dataMod.getValueCacheStats();
      assert.equal(stats.maxBytes, dataMod.HARD_VALUE_CACHE_MAX_BYTES);
      assert.ok(
        stats.bytes <= dataMod.HARD_VALUE_CACHE_MAX_BYTES,
        `expected valueCache bytes (${stats.bytes}) <= 64 MiB (${dataMod.HARD_VALUE_CACHE_MAX_BYTES})`,
      );
      assert.equal(
        stats.entries,
        Math.floor(dataMod.HARD_VALUE_CACHE_MAX_BYTES / (tileSize * tileSize)),
      );
    } finally {
      globalThis.document = origDocument;
      globalThis.Image = origImage;
    }
  });
});
