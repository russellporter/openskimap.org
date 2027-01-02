import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const SAMPLE_MANIFEST = {
  run: "live",
  title: "Northern Alps",
  timezone: "Europe/Vienna",
  corners: [
    [9.73, 46.433],
    [13.122, 47.977],
  ],
  map_tiles: {
    url: "tiles/{key}/{layer}/{z}/{x}/{y}.png",
    values: "values/{key}/{layer}/{x}/{y}.png",
    size: 256,
    minzoom: 6,
    maxzoom: 12,
    bounds: [9.73, 46.433, 13.122, 47.977],
  },
  frames: [
    { time: "2026-01-15T10:00:00Z", key: "20260115T10" },
    { time: "2026-01-15T11:00:00Z", key: "20260115T11", forecast: true },
  ],
  now: 0,
  layers: {
    class: {
      title: "Snow surface",
      kind: "classes",
      only_snow: true,
      classes: {
        1: { name: "Powder", colour: "#38bdf8" },
        2: { name: "Wind-packed crust", colour: "#f59e0b" },
        3: { name: "Wet spring snow", colour: "#ef4444" },
      },
    },
    depth_cm: {
      title: "Snow depth",
      unit: "cm",
      min: 0,
      max: 250,
      only_snow: true,
      top: { from: 250, name: "250+ cm", colour: "#1e3a8a" },
      stops: [
        [0, "#e2e8f0"],
        [100, "#38bdf8"],
        [250, "#1d4ed8"],
      ],
    },
  },
};

function createFakeMap() {
  const listeners = new Map();
  return {
    listeners,
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
    },
    off(event, fn) {
      listeners.get(event)?.delete(fn);
    },
    emit(event, payload) {
      for (const fn of listeners.get(event) ?? []) {
        fn(payload);
      }
    },
    getCanvas() {
      return {
        getBoundingClientRect() {
          return { left: 0, top: 0, width: 1280, height: 800 };
        },
      };
    },
  };
}

function flushMicrotasks() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("Weather hover isolation", () => {
  let server;
  let createWeatherHoverStore;
  let normalizeHoverByte;
  let computeTooltipPosition;
  let attachHoverController;
  let WeatherLegend;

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
    ({ createWeatherHoverStore, normalizeHoverByte } =
      await server.ssrLoadModule("/src/weather/hoverStore.ts"));
    ({ computeTooltipPosition, attachHoverController } =
      await server.ssrLoadModule("/src/weather/WeatherHoverTooltip.tsx"));
    ({ WeatherLegend } = await server.ssrLoadModule(
      "/src/weather/WeatherLegend.tsx",
    ));
  });

  after(async () => {
    await server?.close();
  });

  it("normalizes hover bytes and only notifies subscribers on change", () => {
    assert.equal(normalizeHoverByte(null), null);
    assert.equal(normalizeHoverByte(0), null);
    assert.equal(normalizeHoverByte(-1), null);
    assert.equal(normalizeHoverByte(42), 42);

    const store = createWeatherHoverStore();
    let notifications = 0;
    const unsubscribe = store.subscribe(() => {
      notifications += 1;
    });

    assert.equal(store.getSnapshot(), null);
    store.setByte(0);
    store.setByte(null);
    assert.equal(notifications, 0);

    store.setByte(2);
    assert.equal(store.getSnapshot(), 2);
    assert.equal(notifications, 1);

    store.setByte(2);
    assert.equal(notifications, 1);

    store.setByte(0);
    assert.equal(store.getSnapshot(), null);
    assert.equal(notifications, 2);

    unsubscribe();
    store.setByte(3);
    assert.equal(store.getSnapshot(), 3);
    assert.equal(notifications, 2);
  });

  it("clamps tooltip coordinates accurately near right and bottom viewport edges", () => {
    assert.deepEqual(computeTooltipPosition(100, 100, 150, 30, 1280, 800), {
      x: 116,
      y: 118,
    });

    // Fits when short, flips left when tooltip text widens
    assert.deepEqual(computeTooltipPosition(1150, 200, 80, 30, 1280, 800), {
      x: 1166,
      y: 218,
    });
    assert.deepEqual(computeTooltipPosition(1150, 200, 160, 30, 1280, 800), {
      x: 978,
      y: 218,
    });

    // Flips above near bottom edge
    assert.deepEqual(computeTooltipPosition(300, 760, 120, 36, 1280, 800), {
      x: 316,
      y: 712,
    });

    // Clamps to minimum 8px margin on tiny viewports
    assert.deepEqual(computeTooltipPosition(40, 20, 200, 40, 180, 50), {
      x: 8,
      y: 8,
    });
  });

  it("coalesces rapid mousemove bursts to one lookup per animation frame", async () => {
    const map = createFakeMap();
    const store = createWeatherHoverStore();
    const frames = new Map();
    const cancelled = [];
    let nextRafId = 1;
    const readCalls = [];
    const tooltips = [];

    const detach = attachHoverController({
      map,
      run: "live",
      manifest: SAMPLE_MANIFEST,
      frameKey: "20260115T10",
      layer: "class",
      hoverStore: store,
      readByte: async (_run, _manifest, _key, _layer, lng, lat) => {
        readCalls.push({ lng, lat });
        return 1;
      },
      onTooltip: (next) => tooltips.push(next),
      requestFrame: (cb) => {
        const id = nextRafId++;
        frames.set(id, cb);
        return id;
      },
      cancelFrame: (id) => {
        cancelled.push(id);
        frames.delete(id);
      },
    });

    for (let i = 0; i < 100; i++) {
      map.emit("mousemove", {
        lngLat: { lng: 10 + i * 0.001, lat: 47 },
        point: { x: 100 + i, y: 200 },
        originalEvent: { clientX: 100 + i, clientY: 200 },
      });
    }

    assert.equal(frames.size, 1, "should schedule only one rAF per burst");
    assert.equal(readCalls.length, 0, "should not query byteAt before rAF");

    const [[rafId, cb]] = Array.from(frames.entries());
    frames.delete(rafId);
    cb(16);
    await flushMicrotasks();

    assert.equal(readCalls.length, 1, "should run exactly one byteAt per rAF");
    assert.ok(Math.abs(readCalls[0].lng - 10.099) < 1e-9);
    assert.equal(store.getSnapshot(), 1);
    assert.deepEqual(tooltips.at(-1), {
      x: 199,
      y: 200,
      text: "Powder",
      swatch: "#38bdf8",
    });

    // Pending frame is cancelled on dragstart and hover is cleared
    map.emit("mousemove", {
      lngLat: { lng: 11, lat: 47 },
      point: { x: 250, y: 250 },
      originalEvent: { clientX: 250, y: 250, clientY: 250 },
    });
    assert.equal(frames.size, 1);
    map.emit("dragstart");
    assert.equal(frames.size, 0);
    assert.equal(cancelled.length, 1);
    assert.equal(store.getSnapshot(), null);
    assert.equal(tooltips.at(-1), null);

    // Pending frame is cancelled on mouseout and unmount
    map.emit("mousemove", {
      lngLat: { lng: 11.2, lat: 47 },
      point: { x: 260, y: 260 },
      originalEvent: { clientX: 260, clientY: 260 },
    });
    map.emit("mouseout");
    assert.equal(frames.size, 0);
    assert.equal(cancelled.length, 2);

    map.emit("mousemove", {
      lngLat: { lng: 11.3, lat: 47 },
      point: { x: 270, y: 270 },
      originalEvent: { clientX: 270, clientY: 270 },
    });
    detach();
    assert.equal(frames.size, 0);
    assert.equal(cancelled.length, 3);
    assert.equal(map.listeners.get("mousemove")?.size ?? 0, 0);
  });

  it("ignores stale out-of-order byteAt resolutions and handles byte 0", async () => {
    const map = createFakeMap();
    const store = createWeatherHoverStore();
    const frames = [];
    const deferred = [];
    const tooltips = [];

    const detach = attachHoverController({
      map,
      run: "live",
      manifest: SAMPLE_MANIFEST,
      frameKey: "20260115T10",
      layer: "class",
      hoverStore: store,
      readByte: () =>
        new Promise((resolve) => {
          deferred.push(resolve);
        }),
      onTooltip: (next) => tooltips.push(next),
      requestFrame: (cb) => {
        frames.push(cb);
        return frames.length;
      },
      cancelFrame: () => {},
    });

    map.emit("mousemove", {
      lngLat: { lng: 10.1, lat: 47 },
      point: { x: 10, y: 20 },
      originalEvent: { clientX: 10, clientY: 20 },
    });
    frames.shift()(16);

    map.emit("mousemove", {
      lngLat: { lng: 10.2, lat: 47 },
      point: { x: 30, y: 40 },
      originalEvent: { clientX: 30, clientY: 40 },
    });
    frames.shift()(32);

    // Resolve newer request first with byte 0 (no snow)
    deferred[1](0);
    await flushMicrotasks();
    assert.equal(store.getSnapshot(), null);
    assert.deepEqual(tooltips.at(-1), {
      x: 30,
      y: 40,
      text: "No snow",
      swatch: null,
    });

    // Resolve older request later: must be ignored
    deferred[0](2);
    await flushMicrotasks();
    assert.equal(store.getSnapshot(), null);
    assert.equal(tooltips.at(-1).text, "No snow");

    detach();
  });

  it("renders WeatherLegend ARIA attributes and hover highlights from hoverStore", () => {
    const store = createWeatherHoverStore();
    store.setByte(2);
    const classHtml = renderToStaticMarkup(
      React.createElement(WeatherLegend, {
        manifest: SAMPLE_MANIFEST,
        layer: "class",
        spec: SAMPLE_MANIFEST.layers.class,
        hoverStore: store,
        isMissingLayer: false,
        isStaleNow: false,
        nowFrameAgeMs: 0,
        isWaiting: false,
      }),
    );
    assert.match(classHtml, /aria-live="polite"/);
    assert.match(classHtml, /class="on"/);
    assert.match(classHtml, /Wind-packed crust/);

    store.setByte(255);
    const topHtml = renderToStaticMarkup(
      React.createElement(WeatherLegend, {
        manifest: SAMPLE_MANIFEST,
        layer: "depth_cm",
        spec: SAMPLE_MANIFEST.layers.depth_cm,
        hoverStore: store,
        isMissingLayer: false,
        isStaleNow: false,
        nowFrameAgeMs: 0,
        isWaiting: false,
      }),
    );
    assert.match(topHtml, /sc-top-chip on/);
    assert.match(topHtml, /250\+ cm/);

    store.setByte(128);
    const rampHtml = renderToStaticMarkup(
      React.createElement(WeatherLegend, {
        manifest: SAMPLE_MANIFEST,
        layer: "depth_cm",
        spec: SAMPLE_MANIFEST.layers.depth_cm,
        hoverStore: store,
        isMissingLayer: false,
        isStaleNow: false,
        nowFrameAgeMs: 0,
        isWaiting: false,
      }),
    );
    assert.match(rampHtml, /sc-ramp-mark/);
    assert.match(rampHtml, /125 cm/);
  });

  it("keeps WeatherInspector and WeatherPanel idle during 100 Hz hover sweeps in Chrome", async (t) => {
    const chromePath = "/usr/bin/google-chrome";
    if (!existsSync(chromePath)) {
      t.skip("google-chrome not installed");
      return;
    }

    const harnessServer = await createServer({
      server: { port: 0, host: "127.0.0.1", hmr: false },
      logLevel: "error",
      plugins: [
        {
          name: "weather-hover-harness",
          resolveId(id) {
            if (id === "virtual:weather-hover-test") {
              return "\0virtual:weather-hover-test";
            }
          },
          load(id) {
            if (id === "\0virtual:weather-hover-test") {
              return `
import * as React from "react";
import { createRoot } from "react-dom/client";
import { createWeatherHoverStore } from "/src/weather/hoverStore.ts";
import { WeatherHoverTooltip } from "/src/weather/WeatherHoverTooltip.tsx";
import { WeatherInspector } from "/src/weather/WeatherInspector.tsx";
import { WeatherLegend } from "/src/weather/WeatherLegend.tsx";
import { WeatherPanel } from "/src/weather/WeatherPanel.tsx";

const manifest = ${JSON.stringify(SAMPLE_MANIFEST)};

function createFakeMap() {
  const listeners = new Map();
  const canvas = document.createElement("canvas");
  canvas.style.width = "1280px";
  canvas.style.height = "800px";
  document.body.appendChild(canvas);
  return {
    listeners,
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
    },
    off(event, fn) {
      listeners.get(event)?.delete(fn);
    },
    emit(event, payload) {
      for (const fn of listeners.get(event) ?? []) fn(payload);
    },
    getCanvas() {
      return canvas;
    },
  };
}

window.__runHoverTest = async function () {
  const origMatchMedia = window.matchMedia;
  let hoverMatches = true;
  window.matchMedia = (q) => ({
    matches: q.includes("hover") ? hoverMatches : false,
    media: q,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { return false; },
  });

  const map = createFakeMap();
  const hoverStore = createWeatherHoverStore();
  const renders = { panel: 0, inspector: 0, tooltip: 0, legend: 0 };
  let readCalls = 0;
  let currentByte = 1;

  const readByte = async () => {
    readCalls += 1;
    return currentByte;
  };

  function SpyPanel(props) {
    renders.panel += 1;
    return WeatherPanel(props);
  }

  function SpyInspector(props) {
    renders.inspector += 1;
    return WeatherInspector(props);
  }

  function SpyTooltip(props) {
    renders.tooltip += 1;
    return WeatherHoverTooltip(props);
  }

  function SpyLegend(props) {
    renders.legend += 1;
    return WeatherLegend(props);
  }

  function App() {
    return React.createElement(
      React.Fragment,
      null,
      React.createElement(SpyPanel, {
        manifest,
        run: "live",
        layer: "class",
        frame: 0,
        playing: false,
        stations: false,
        covered: true,
        hoverStore,
        onLayer: () => {},
        onFrame: () => {},
        onPlaying: () => {},
        onStations: () => {},
        onRegion: () => {},
        onClose: () => {},
      }),
      React.createElement(SpyLegend, {
        manifest,
        layer: "class",
        spec: manifest.layers.class,
        hoverStore,
        isMissingLayer: false,
        isStaleNow: false,
        nowFrameAgeMs: 0,
        isWaiting: false,
      }),
      React.createElement(SpyInspector, {
        map,
        playing: false,
        elevationAt: async () => 2100,
        run: "live",
        manifest,
        frame: 0,
        layer: "class",
        selection: null,
        onClose: () => {},
        onFrame: () => {},
      }),
      React.createElement(SpyTooltip, {
        map,
        run: "live",
        manifest,
        frame: 0,
        layer: "class",
        hoverStore,
        readByte,
      }),
    );
  }

  const rootEl = document.getElementById("root");
  const root = createRoot(rootEl);
  root.render(React.createElement(App));
  await new Promise((r) =>
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 150))),
  );

  const baseline = { ...renders };

  // Frame 1: fire 20 rapid moves with byte=1 (coalesced into 1 lookup)
  for (let i = 0; i < 20; i++) {
    map.emit("mousemove", {
      lngLat: { lng: 10.5 + i * 0.001, lat: 47.0 },
      point: { x: 200 + i, y: 200 },
      originalEvent: { clientX: 200 + i, clientY: 200 },
    });
  }
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));

  const tooltipEl = document.querySelector(".weather-inspector-tooltip");
  if (!tooltipEl) throw new Error("Tooltip did not mount");

  // Spy on offsetWidth / offsetHeight reads on the mounted tooltip element
  let layoutReads = 0;
  const origOW = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
  const origOH = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
  Object.defineProperty(tooltipEl, "offsetWidth", {
    configurable: true,
    get() { layoutReads += 1; return origOW.get.call(this); },
  });
  Object.defineProperty(tooltipEl, "offsetHeight", {
    configurable: true,
    get() { layoutReads += 1; return origOH.get.call(this); },
  });

  const rendersAfterFirstHover = { ...renders };
  const transformBefore = tooltipEl.style.transform;

  // Frames 2..6: move pointer across 5 animation frames with SAME byte=1 (100 moves total)
  for (let f = 0; f < 5; f++) {
    for (let i = 0; i < 20; i++) {
      map.emit("mousemove", {
        lngLat: { lng: 10.6 + f * 0.01 + i * 0.0001, lat: 47.0 },
        point: { x: 250 + f * 30 + i, y: 240 + f * 10 },
        originalEvent: { clientX: 250 + f * 30 + i, clientY: 240 + f * 10 },
      });
    }
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 20)));
  }

  const sameByteLayoutReads = layoutReads;
  const sameByteTooltipRenders = renders.tooltip - rendersAfterFirstHover.tooltip;
  const sameByteLegendRenders = renders.legend - rendersAfterFirstHover.legend;
  const transformAfterSameByte = tooltipEl.style.transform;

  // Move near right edge with longer text (byte=2: "Wind-packed crust")
  currentByte = 2;
  map.emit("mousemove", {
    lngLat: { lng: 10.9, lat: 47.1 },
    point: { x: window.innerWidth - 20, y: window.innerHeight - 20 },
    originalEvent: { clientX: window.innerWidth - 20, clientY: window.innerHeight - 20 },
  });
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));

  const edgeRect = tooltipEl.getBoundingClientRect();
  const edgeText = tooltipEl.textContent;
  const legendReadout = document.querySelector(".sc-hover-readout")?.textContent ?? "";

  // Check touch device never attaches listeners
  hoverMatches = false;
  const touchMap = createFakeMap();
  const touchContainer = document.createElement("div");
  document.body.appendChild(touchContainer);
  const touchRoot = createRoot(touchContainer);
  touchRoot.render(
    React.createElement(WeatherHoverTooltip, {
      map: touchMap,
      run: "live",
      manifest,
      frame: 0,
      layer: "class",
      hoverStore: createWeatherHoverStore(),
      readByte,
    }),
  );
  await new Promise((r) => setTimeout(r, 40));
  const touchListenerCount = touchMap.listeners.get("mousemove")?.size ?? 0;

  touchRoot.unmount();
  root.unmount();
  window.matchMedia = origMatchMedia;

  return {
    panelRendersDelta: renders.panel - baseline.panel,
    inspectorRendersDelta: renders.inspector - baseline.inspector,
    readCalls,
    sameByteLayoutReads,
    sameByteTooltipRenders,
    sameByteLegendRenders,
    legendRendersAfterByteChange: renders.legend - rendersAfterFirstHover.legend,
    transformChanged: transformBefore !== transformAfterSameByte,
    edgeText,
    legendReadout,
    edgeRightInViewport: edgeRect.right <= window.innerWidth,
    edgeBottomInViewport: edgeRect.bottom <= window.innerHeight,
    touchListenerCount,
  };
};
`;
            }
          },
          configureServer(devServer) {
            devServer.middlewares.use(async (req, res, next) => {
              if (req.url === "/__weather_hover_test.html") {
                const rawHtml = `<!doctype html>
<html>
  <body>
    <div id="root"></div>
    <script type="module">import "virtual:weather-hover-test";</script>
  </body>
</html>`;
                const html = await devServer.transformIndexHtml(
                  req.url,
                  rawHtml,
                );
                res.setHeader("Content-Type", "text/html");
                res.end(html);
                return;
              }
              next();
            });
          },
        },
      ],
    });

    await harnessServer.listen();
    const { port } = harnessServer.httpServer.address();
    const userDataDir = mkdtempSync(join(tmpdir(), "weather-hover-chrome-"));
    const debugPort = 19222 + Math.floor(Math.random() * 1000);

    const chrome = spawn(
      chromePath,
      [
        "--headless=new",
        "--no-sandbox",
        "--disable-dev-shm-usage",
        `--remote-debugging-port=${debugPort}`,
        `--user-data-dir=${userDataDir}`,
        "--window-size=1280,800",
        "about:blank",
      ],
      { stdio: "ignore", detached: true },
    );

    try {
      let wsUrl;
      for (let attempt = 0; attempt < 40; attempt++) {
        try {
          const targets = await fetch(
            `http://127.0.0.1:${debugPort}/json/list`,
          ).then((r) => r.json());
          const page = targets.find((item) => item.type === "page");
          if (page?.webSocketDebuggerUrl) {
            wsUrl = page.webSocketDebuggerUrl;
            break;
          }
        } catch {
          // Wait for Chrome CDP to become ready
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.ok(wsUrl, "Chrome CDP failed to start");

      const ws = new WebSocket(wsUrl);
      await new Promise((resolve, reject) => {
        ws.addEventListener("open", resolve, { once: true });
        ws.addEventListener("error", reject, { once: true });
      });

      let msgId = 1;
      const send = (method, params = {}) =>
        new Promise((resolve, reject) => {
          const id = msgId++;
          const onMessage = (event) => {
            const msg = JSON.parse(event.data);
            if (msg.id !== id) return;
            ws.removeEventListener("message", onMessage);
            if (msg.error) reject(new Error(msg.error.message));
            else resolve(msg.result);
          };
          ws.addEventListener("message", onMessage);
          ws.send(JSON.stringify({ id, method, params }));
        });

      const browserErrors = [];
      ws.addEventListener("message", (event) => {
        const msg = JSON.parse(event.data);
        if (msg.method === "Runtime.exceptionThrown") {
          browserErrors.push(
            msg.params?.exceptionDetails?.exception?.description ??
              msg.params?.exceptionDetails?.text ??
              "unknown exception",
          );
        }
      });

      await send("Page.enable");
      await send("Runtime.enable");

      await send("Page.navigate", {
        url: `http://127.0.0.1:${port}/__weather_hover_test.html`,
      });

      let ready = false;
      for (let attempt = 0; attempt < 80; attempt++) {
        const check = await send("Runtime.evaluate", {
          expression: "typeof window.__runHoverTest === 'function'",
          returnByValue: true,
        });
        if (check.result?.value === true) {
          ready = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 150));
      }
      assert.equal(
        ready,
        true,
        `Harness failed to load. Browser errors: ${browserErrors.join("; ")}`,
      );

      const evalRes = await send("Runtime.evaluate", {
        expression: "window.__runHoverTest()",
        awaitPromise: true,
        returnByValue: true,
      });

      ws.close();

      assert.equal(
        evalRes.exceptionDetails,
        undefined,
        `Browser test threw: ${JSON.stringify(evalRes.exceptionDetails)}`,
      );
      const result = evalRes.result.value;

      assert.equal(
        result.inspectorRendersDelta,
        0,
        "WeatherInspector must not re-render on pointer hover",
      );
      assert.equal(
        result.panelRendersDelta,
        0,
        "WeatherPanel must not re-render on pointer hover",
      );
      assert.equal(
        result.readCalls,
        7,
        "121 mousemoves across 7 frames should coalesce to 7 byteAt lookups",
      );
      assert.equal(
        result.sameByteLayoutReads,
        0,
        "Zero offsetWidth/offsetHeight reads during pointer movement when text is unchanged",
      );
      assert.equal(
        result.sameByteTooltipRenders,
        0,
        "Zero React re-renders of tooltip when text/swatch is unchanged",
      );
      assert.equal(
        result.sameByteLegendRenders,
        0,
        "Zero React re-renders of WeatherLegend when hovering same byte value",
      );
      assert.equal(
        result.legendRendersAfterByteChange,
        1,
        "WeatherLegend should re-render once when normalized hoverByte changes",
      );
      assert.equal(
        result.transformChanged,
        true,
        "Tooltip transform should update directly on DOM",
      );
      assert.equal(result.edgeText, "Wind-packed crust");
      assert.equal(result.legendReadout, "Wind-packed crust");
      assert.equal(
        result.edgeRightInViewport,
        true,
        "Tooltip should stay clamped inside right viewport edge",
      );
      assert.equal(
        result.edgeBottomInViewport,
        true,
        "Tooltip should stay clamped inside bottom viewport edge",
      );
      assert.equal(
        result.touchListenerCount,
        0,
        "Touch device without fine hover must not attach mousemove listeners",
      );
    } finally {
      const exited = new Promise((resolve) => chrome.once("exit", resolve));
      try {
        process.kill(-chrome.pid, "SIGKILL");
      } catch {
        chrome.kill("SIGKILL");
      }
      await Promise.race([exited, new Promise((r) => setTimeout(r, 2000))]);
      harnessServer.httpServer?.closeAllConnections?.();
      await harnessServer.close();
      try {
        rmSync(userDataDir, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 100,
        });
      } catch {
        // Best-effort cleanup of temp Chrome profile
      }
    }
  });
});
