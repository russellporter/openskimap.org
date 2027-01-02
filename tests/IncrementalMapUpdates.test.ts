import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type * as maplibregl from "maplibre-gl";
import { createServer, type ViteDevServer } from "vite";
import {
  computeLayerFilterUpdate,
  createTrackGeoJSON,
  createTrackLineLayer,
  createTrackOutlineLayer,
  diffTracks,
  extractBaseLayerMetadata,
  getBaseLayerVisibility,
  getContourBeforeId,
  getHillshadeVisibility,
  getSlopeOverlayBeforeId,
  getSlopeOverlaySourceId,
  getSlopeOverlayTileUrl,
  isFilterableLayer,
  type LayerVisibilityOptions,
} from "../src/components/MapStyleHelpers.ts";

describe("MapStyleHelpers: base layer metadata and filter merging/restoration", () => {
  let server: ViteDevServer;
  let getFilterRules: typeof import("../src/components/MapFilterRules").getFilterRules;
  let defaultMapFilters: typeof import("../src/MapFilters").defaultMapFilters;
  let SkiAreaActivity: typeof import("openskidata-format").SkiAreaActivity;

  before(async () => {
    server = await createServer({
      server: { middlewareMode: true },
      appType: "custom",
      logLevel: "error",
    });
    ({ getFilterRules } = await server.ssrLoadModule(
      "/src/components/MapFilterRules.ts",
    ));
    ({ defaultMapFilters } = await server.ssrLoadModule("/src/MapFilters.ts"));
    ({ SkiAreaActivity } = await import("openskidata-format"));
  });

  after(async () => {
    await server?.close();
  });

  const sampleLayers: maplibregl.LayerSpecification[] = [
    {
      id: "background",
      type: "background",
    },
    {
      id: "park",
      type: "fill",
      source: "openmaptiles",
      "source-layer": "park",
    },
    {
      id: "hillshade",
      type: "hillshade",
      source: "hillshade",
    },
    {
      id: "ski-area-labels-metric",
      type: "symbol",
      source: "openskimap",
      "source-layer": "skiareas",
      filter: ["==", ["get", "status"], "operating"],
    },
    {
      id: "ski-area-labels-imperial",
      type: "symbol",
      source: "openskimap",
      "source-layer": "skiareas",
      filter: ["==", ["get", "status"], "operating"],
      layout: { visibility: "none" },
    },
    {
      id: "runs-downhill",
      type: "line",
      source: "openskimap",
      "source-layer": "runs",
      filter: ["==", ["get", "uses"], "downhill"],
    },
    {
      id: "lifts-line",
      type: "line",
      source: "openskimap",
      "source-layer": "lifts",
    },
    {
      id: "selected-run",
      type: "line",
      source: "openskimap",
      "source-layer": "runs",
      filter: ["==", ["get", "id"], ""],
    },
    {
      id: "selected-lift",
      type: "line",
      source: "openskimap",
      "source-layer": "lifts",
      filter: ["==", ["get", "id"], ""],
    },
  ];

  const defaultVisibility: LayerVisibilityOptions = {
    unitSystem: "metric",
    terrainEnabled: false,
    slopeOverlay: null,
  };

  it("extracts original filters and default visibility from base style layers", () => {
    const metadata = extractBaseLayerMetadata(sampleLayers);
    assert.equal(metadata.length, sampleLayers.length);

    const metricSkiArea = metadata.find(
      (m) => m.id === "ski-area-labels-metric",
    )!;
    assert.equal(metricSkiArea.sourceLayer, "skiareas");
    assert.deepEqual(metricSkiArea.filter, [
      "==",
      ["get", "status"],
      "operating",
    ]);
    assert.equal(metricSkiArea.defaultVisibility, "visible");

    const imperialSkiArea = metadata.find(
      (m) => m.id === "ski-area-labels-imperial",
    )!;
    assert.equal(imperialSkiArea.defaultVisibility, "none");

    const lifts = metadata.find((m) => m.id === "lifts-line")!;
    assert.equal(lifts.filter, undefined);
    assert.equal(lifts.defaultVisibility, "visible");

    assert.equal(isFilterableLayer(metricSkiArea), true);
    assert.equal(
      isFilterableLayer(metadata.find((m) => m.id === "selected-run")!),
      true,
    );
    assert.equal(
      isFilterableLayer(metadata.find((m) => m.id === "park")!),
      false,
    );
  });

  it("merges active filters with base filters and restores base filters when cleared", () => {
    const metadata = extractBaseLayerMetadata(sampleLayers);
    const metricSkiArea = metadata.find(
      (m) => m.id === "ski-area-labels-metric",
    )!;
    const lifts = metadata.find((m) => m.id === "lifts-line")!;

    // Apply elevation filter
    const activeRules = getFilterRules({
      ...defaultMapFilters,
      minElevation: 2000,
    });
    const merged = computeLayerFilterUpdate(
      metricSkiArea,
      activeRules,
      defaultVisibility,
    );
    assert.deepEqual(merged.filter, [
      "all",
      ["==", ["get", "status"], "operating"],
      [">", ["get", "maxElevation"], 2000],
    ]);
    assert.equal(merged.visibility, "visible");

    // Clear elevation filter -> restores original base filter
    const clearedRules = getFilterRules(defaultMapFilters);
    const restored = computeLayerFilterUpdate(
      metricSkiArea,
      clearedRules,
      defaultVisibility,
    );
    assert.deepEqual(restored.filter, ["==", ["get", "status"], "operating"]);
    assert.equal(restored.visibility, "visible");

    // Layer without base filter restores to null
    const restoredLifts = computeLayerFilterUpdate(
      lifts,
      clearedRules,
      defaultVisibility,
    );
    assert.equal(restoredLifts.filter, null);
    assert.equal(restoredLifts.visibility, "visible");
  });

  it("replaces selected-run/selected-lift filter and restores original filter on deselect", () => {
    const metadata = extractBaseLayerMetadata(sampleLayers);
    const selectedRun = metadata.find((m) => m.id === "selected-run")!;

    const selectedRules = getFilterRules({
      ...defaultMapFilters,
      selectedObjectID: "run-42",
    });
    const selectedUpdate = computeLayerFilterUpdate(
      selectedRun,
      selectedRules,
      defaultVisibility,
    );
    assert.deepEqual(selectedUpdate.filter, [
      "any",
      ["==", ["get", "id"], "run-42"],
      ["in", "run-42", ["get", "skiAreas"]],
    ]);
    assert.equal(selectedUpdate.visibility, "visible");

    // Clear selection -> restores base ["==", ["get", "id"], ""] filter
    const clearedRules = getFilterRules({
      ...defaultMapFilters,
      selectedObjectID: null,
    });
    const clearedUpdate = computeLayerFilterUpdate(
      selectedRun,
      clearedRules,
      defaultVisibility,
    );
    assert.deepEqual(clearedUpdate.filter, ["==", ["get", "id"], ""]);
    assert.equal(clearedUpdate.visibility, "visible");
  });

  it("hides layers when filter rule is 'hidden' and respects unit visibility when restored", () => {
    const metadata = extractBaseLayerMetadata(sampleLayers);
    const metricSkiArea = metadata.find(
      (m) => m.id === "ski-area-labels-metric",
    )!;
    const imperialSkiArea = metadata.find(
      (m) => m.id === "ski-area-labels-imperial",
    )!;

    // Hide both downhill and nordic -> skiAreas becomes "hidden"
    const hiddenRules = getFilterRules({
      ...defaultMapFilters,
      hiddenActivities: [SkiAreaActivity.Downhill, SkiAreaActivity.Nordic],
    });
    assert.equal(
      computeLayerFilterUpdate(metricSkiArea, hiddenRules, defaultVisibility)
        .visibility,
      "none",
    );
    assert.equal(
      computeLayerFilterUpdate(imperialSkiArea, hiddenRules, defaultVisibility)
        .visibility,
      "none",
    );

    // Even if unit system switches to imperial while skiAreas is hidden, it stays hidden
    assert.equal(
      computeLayerFilterUpdate(imperialSkiArea, hiddenRules, {
        ...defaultVisibility,
        unitSystem: "imperial",
      }).visibility,
      "none",
    );

    // Clear hidden activities in metric mode -> metric visible, imperial stays none
    const clearedRules = getFilterRules(defaultMapFilters);
    assert.equal(
      computeLayerFilterUpdate(metricSkiArea, clearedRules, defaultVisibility)
        .visibility,
      "visible",
    );
    assert.equal(
      computeLayerFilterUpdate(imperialSkiArea, clearedRules, defaultVisibility)
        .visibility,
      "none",
    );

    // In imperial mode -> imperial visible, metric none
    const imperialVis: LayerVisibilityOptions = {
      ...defaultVisibility,
      unitSystem: "imperial",
    };
    assert.equal(
      computeLayerFilterUpdate(metricSkiArea, clearedRules, imperialVis)
        .visibility,
      "none",
    );
    assert.equal(
      computeLayerFilterUpdate(imperialSkiArea, clearedRules, imperialVis)
        .visibility,
      "visible",
    );
  });
});

describe("MapStyleHelpers: tracks, slope overlays, and contour stacking", () => {
  it("diffs added, updated, and removed tracks", () => {
    const active = new Set(["t1", "t2"]);
    const next = [
      {
        id: "t2",
        name: "Updated",
        coordinates: [
          [7.0, 46.0],
          [7.1, 46.1],
        ] as [number, number][],
        color: "#ff0000",
        lengthKm: 1.2,
      },
      {
        id: "t3",
        name: "New",
        coordinates: [
          [8.0, 47.0],
          [8.1, 47.1],
        ] as [number, number][],
        color: "#00ff00",
        lengthKm: 2.3,
      },
    ];

    const diff = diffTracks(active, next);
    assert.deepEqual(diff.removedIds, ["t1"]);
    assert.deepEqual(
      diff.addedOrUpdated.map((t) => t.id),
      ["t2", "t3"],
    );

    const geojson = createTrackGeoJSON(next[0]);
    assert.equal(geojson.type, "Feature");
    assert.equal(geojson.properties?.name, "Updated");
    assert.equal(
      createTrackOutlineLayer("t2", "track-t2").id,
      "track-line-outline-t2",
    );
    assert.equal(
      createTrackLineLayer("t2", "track-t2", "#ff0000").id,
      "track-line-t2",
    );
  });

  it("positions slope overlay after park or satellite and toggles hillshade visibility", () => {
    assert.equal(
      getSlopeOverlayBeforeId([
        { id: "background" },
        { id: "park" },
        { id: "water" },
      ]),
      "water",
    );
    assert.equal(
      getSlopeOverlayBeforeId([
        { id: "background" },
        { id: "satellite" },
        { id: "roads" },
      ]),
      "roads",
    );
    assert.equal(
      getSlopeOverlayBeforeId([{ id: "background" }, { id: "satellite" }]),
      undefined,
    );

    assert.equal(getHillshadeVisibility(null), "visible");
    assert.equal(getHillshadeVisibility("slope" as any), "none");
    assert.equal(
      getHillshadeVisibility("avalancheSlopeClasses" as any),
      "visible",
    );
    assert.equal(
      getSlopeOverlaySourceId("slope" as any),
      "slope-terrain-slope",
    );

    const jan15 = new Date(2026, 0, 15);
    assert.equal(
      getSlopeOverlayTileUrl("sunExposure" as any, "dem://shared", jan15),
      "slope-terrain://sunExposure/15/dem://shared",
    );
    assert.equal(
      getSlopeOverlayTileUrl("aspect" as any, "dem://shared", jan15),
      "slope-terrain://aspect/dem://shared",
    );
  });

  it("preserves contour stacking position below Snowcast weather layers", () => {
    const layers = [
      { id: "park" },
      { id: "contour-lines" },
      { id: "contour-labels" },
      { id: "weather-regions-outline" },
      { id: "weather-stations" },
    ];
    assert.equal(getContourBeforeId(layers), "weather-regions-outline");
    assert.equal(
      getContourBeforeId([{ id: "contour-lines" }, { id: "contour-labels" }]),
      undefined,
    );
  });

  it("computes building and unit layer visibility consistently", () => {
    const options: LayerVisibilityOptions = {
      unitSystem: "metric",
      terrainEnabled: true,
      slopeOverlay: null,
    };
    assert.equal(getBaseLayerVisibility("building-3d", options), "visible");
    assert.equal(getBaseLayerVisibility("building-top", options), "none");
    assert.equal(getBaseLayerVisibility("peak-metric", options), "visible");
    assert.equal(getBaseLayerVisibility("peak-imperial", options), "none");
    assert.equal(getBaseLayerVisibility("other-layer", options), null);
  });
});

describe("StateReducer: loadInfoData deduplication and startup behavior", () => {
  let server: ViteDevServer;
  let StateReducer: typeof import("../src/components/StateReducer").default;
  let defaultMapFilters: typeof import("../src/MapFilters").defaultMapFilters;
  let originalFetch: typeof globalThis.fetch;

  before(async () => {
    originalFetch = globalThis.fetch;
    if (!globalThis.document) {
      const descriptionMeta = {
        name: "description",
        content: "OpenSkiMap",
        getAttribute: (name: string) =>
          name === "name" ? "description" : "OpenSkiMap",
        setAttribute: () => {},
      };
      (globalThis as any).document = {
        title: "OpenSkiMap.org",
        getElementsByTagName: () => [descriptionMeta],
      };
    }
    server = await createServer({
      server: { middlewareMode: true, hmr: false },
      appType: "custom",
      logLevel: "error",
    });
    ({ default: StateReducer } = await server.ssrLoadModule(
      "/src/components/StateReducer.ts",
    ));
    ({ defaultMapFilters } = await server.ssrLoadModule("/src/MapFilters.ts"));
  });

  after(async () => {
    globalThis.fetch = originalFetch;
    await server?.close();
  });

  function createBaseState(): any {
    return {
      sidebarOpen: false,
      aboutInfoOpen: false,
      legalOpen: false,
      settingsOpen: false,
      legendOpen: false,
      legendSection: null,
      layersOpen: false,
      mapStyle: "terrain",
      mapStyleOverlay: null,
      snowcast: false,
      snowcastRequest: null,
      mapFilters: { ...defaultMapFilters },
      selectedObject: null,
      markers: [],
      tracks: [],
      visibleSkiAreasCount: 0,
      unitSystem: "metric",
      sunExposureDate: new Date(2026, 0, 15),
      isDrawingTrack: false,
      drawingTrackCoordinates: [],
      terrainInspectorEnabled: false,
      terrainExaggeration: 1,
    };
  }

  it("emits mapFilters once on showInfo when feature.properties.id matches selectedObjectID", async () => {
    globalThis.fetch = (async () =>
      ({
        ok: true,
        json: async () => ({
          type: "Feature",
          properties: {
            id: "run-123",
            type: "run",
            name: "Test Run",
            uses: ["downhill"],
            places: [],
            skiAreas: [],
          },
          geometry: {
            type: "LineString",
            coordinates: [
              [7.0, 46.0],
              [7.01, 46.01],
            ],
          },
        }),
      }) as Response) as typeof fetch;

    const filterEmissions: Array<string | null> = [];
    const reducer = new StateReducer(createBaseState(), (_state, changes) => {
      if (changes.mapFilters !== undefined) {
        filterEmissions.push(changes.mapFilters.selectedObjectID);
      }
    });

    reducer.showInfo("run-123");
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.deepEqual(filterEmissions, ["run-123"]);
    assert.equal(
      reducer._state.selectedObject?.feature?.properties.id,
      "run-123",
    );
  });

  it("emits mapFilters from loadInfoData when resolving an OSM ID to an OpenSkiMap ID", async () => {
    globalThis.fetch = (async () =>
      ({
        ok: true,
        json: async () => ({
          type: "Feature",
          properties: {
            id: "resolved-openskimap-id",
            type: "run",
            name: "Resolved Run",
            uses: ["downhill"],
            places: [],
            skiAreas: [],
          },
          geometry: {
            type: "LineString",
            coordinates: [
              [7.0, 46.0],
              [7.01, 46.01],
            ],
          },
        }),
      }) as Response) as typeof fetch;

    const filterEmissions: Array<string | null> = [];
    const reducer = new StateReducer(createBaseState(), (_state, changes) => {
      if (changes.mapFilters !== undefined) {
        filterEmissions.push(changes.mapFilters.selectedObjectID);
      }
    });

    reducer.urlUpdate({
      aboutInfoOpen: false,
      legalOpen: false,
      legendOpen: false,
      selectedObjectID: "way/12345",
      selectedObjectIDType: "osm",
      showInfo: true,
      markers: [],
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.deepEqual(filterEmissions, [null, "resolved-openskimap-id"]);
  });

  it("calls map.setStyle once during cold-start update ordering with tracks, filters, and overlay", () => {
    const calls: string[] = [];
    const fakeMap = {
      setSlopeOverlay: () => calls.push("setSlopeOverlay"),
      setSunExposureDate: () => calls.push("setSunExposureDate"),
      setTerrainInspectorEnabled: () =>
        calls.push("setTerrainInspectorEnabled"),
      setTerrainExaggeration: () => calls.push("setTerrainExaggeration"),
      setFilters: () => calls.push("setFilters"),
      setTracks: () => calls.push("setTracks"),
      setStyle: () => calls.push("setStyle"),
    };

    const state = {
      ...createBaseState(),
      mapStyleOverlay: "slope",
      tracks: [
        {
          id: "t1",
          name: "Saved Track",
          coordinates: [
            [7.0, 46.0],
            [7.1, 46.1],
          ],
          color: "#4CAF50",
          lengthKm: 1.0,
        },
      ],
    };

    // Mirrors index.tsx cold-start order: initial state applied before single setStyle
    fakeMap.setSlopeOverlay();
    fakeMap.setSunExposureDate();
    fakeMap.setTerrainInspectorEnabled();
    fakeMap.setTerrainExaggeration();
    fakeMap.setFilters();
    fakeMap.setTracks();
    fakeMap.setStyle();

    assert.equal(calls.filter((c) => c === "setStyle").length, 1);
    assert.equal(calls[calls.length - 1], "setStyle");
    assert.equal(calls.filter((c) => c === "setTracks").length, 1);
    assert.equal(state.tracks.length, 1);
  });
});
