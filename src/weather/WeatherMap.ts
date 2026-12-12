import type * as maplibregl from "maplibre-gl";
import type { Map as MapLibreMap } from "maplibre-gl";
import { Manifest, REGIONS, Station, tileUrl } from "./data";

const REGIONS_SOURCE_ID = "weather-regions";
const REGIONS_OUTLINE_LAYER_ID = "weather-regions-outline";
const REGIONS_LABEL_LAYER_ID = "weather-regions-labels";

const ARROWS_IMAGE_ID = "weather-arrow";
const ARROWS_SOURCE_ID = "weather-arrows";
const ARROWS_LAYER_ID = "weather-arrows";

const STATIONS_SOURCE_ID = "weather-stations";
const STATIONS_LAYER_ID = "weather-stations";

const RASTER_PREFIX = "weather-raster|";

const DEFAULT_LAYER_OPACITY = 0.72;
const LAYER_OPACITY: Record<string, number> = {
  class: 0.68,
  depth_cm: 0.72,
  hn24_cm: 0.78,
  hn72_cm: 0.78,
  surface_c: 0.72,
  wind_kmh: 0.62,
  gust_kmh: 0.62,
  freezing_m: 0.6,
  sun_wm2: 0.7,
  vis: 0.65,
};

const EMPTY_FC: GeoJSON.FeatureCollection = {
  type: "FeatureCollection",
  features: [],
};

const MAX_ARROW_CACHE_ENTRIES = 40;
const arrowCache = new Map<string, Promise<GeoJSON.FeatureCollection>>();

function opacityForLayer(layer: string): number {
  return LAYER_OPACITY[layer] ?? DEFAULT_LAYER_OPACITY;
}

function createArrowImage(): ImageData | null {
  const size = 40;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.beginPath();
  ctx.moveTo(20, 4);
  ctx.lineTo(30, 18);
  ctx.lineTo(23.5, 16.5);
  ctx.lineTo(23.5, 36);
  ctx.lineTo(16.5, 36);
  ctx.lineTo(16.5, 16.5);
  ctx.lineTo(10, 18);
  ctx.closePath();
  ctx.lineJoin = "round";
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = "rgba(255,255,255,.95)";
  ctx.stroke();
  ctx.fillStyle = "#16202a";
  ctx.fill();
  return ctx.getImageData(0, 0, size, size);
}

function loadArrowData(url: string): Promise<GeoJSON.FeatureCollection> {
  const existing = arrowCache.get(url);
  if (existing) {
    arrowCache.delete(url);
    arrowCache.set(url, existing);
    return existing;
  }

  const promise = fetch(url)
    .then((res) => (res.ok ? res.json() : []))
    .catch(() => [])
    .then(
      (
        list: [number, number, number, number, number][],
      ): GeoJSON.FeatureCollection => ({
        type: "FeatureCollection",
        features: Array.isArray(list)
          ? list.map(([lon, lat, d, k, g]) => ({
              type: "Feature",
              geometry: { type: "Point", coordinates: [lon, lat] },
              properties: { d, k, g },
            }))
          : [],
      }),
    );

  arrowCache.set(url, promise);
  if (arrowCache.size > MAX_ARROW_CACHE_ENTRIES) {
    const oldest = arrowCache.keys().next().value;
    if (oldest !== undefined) {
      arrowCache.delete(oldest);
    }
  }
  return promise;
}

interface WeatherState {
  run: string;
  manifest: Manifest;
  frame: number;
  layer: string;
  stations: boolean;
}

interface PendingRaster {
  id: string;
  layer: string;
}

export class WeatherMap {
  private map: MapLibreMap;
  private destroyed = false;
  private state: WeatherState | null = null;
  private shownId: string | null = null;
  private shownLayer: string | null = null;
  private pending: PendingRaster | null = null;
  private arrowToken = 0;

  constructor(map: MapLibreMap) {
    this.map = map;
    this.map.on("sourcedata", this.onSourceData);
    this.map.on("idle", this.onIdle);
    this.map.on("style.load", this.onStyleLoad);

    if (this.isStyleReady()) {
      this.ensureStaticLayers();
    }
  }

  update(
    run: string,
    manifest: Manifest,
    frame: number,
    layer: string,
    stations: boolean,
  ): void {
    if (this.destroyed) return;

    const prevRun = this.state?.run;
    const clampedFrame =
      manifest.frames.length > 0
        ? Math.min(Math.max(frame, 0), manifest.frames.length - 1)
        : 0;

    this.state = {
      run,
      manifest,
      frame: clampedFrame,
      layer,
      stations,
    };

    if (!this.isStyleReady()) return;

    this.ensureStaticLayers();
    if (prevRun && prevRun !== run) {
      this.clearRasters();
    }
    this.applyState();
  }

  /** Keep at most one invisible upcoming raster beside the visible frame. */
  prepareFrame(index: number): boolean {
    if (!this.state || !this.map.getLayer(STATIONS_LAYER_ID)) return false;
    const { manifest, run, layer, frame } = this.state;
    const next = manifest.frames[index];
    if (!next || next.missing?.includes(layer)) return true;
    const id = this.rasterId(run, next.key, layer);
    if (this.pending?.id === id) return Boolean(this.map.isSourceLoaded(id));
    if (this.pending || frame === index) return false;
    this.syncRaster(run, manifest, next.key, layer);
    return false;
  }

  stationAt(point: maplibregl.Point): Station | undefined {
    if (this.destroyed || !this.state || !this.state.stations) {
      return undefined;
    }
    if (!this.isStyleReady() || !this.map.getLayer(STATIONS_LAYER_ID)) {
      return undefined;
    }

    const currentFrame = this.state.manifest.frames[this.state.frame];
    const stationList = currentFrame?.stations;
    if (!stationList || stationList.length === 0) return undefined;

    const canHover =
      typeof window !== "undefined" &&
      window.matchMedia("(hover: hover) and (pointer: fine)").matches;
    const r = canHover ? 6 : 10;

    const hits = this.map.queryRenderedFeatures(
      [
        [point.x - r, point.y - r],
        [point.x + r, point.y + r],
      ],
      { layers: [STATIONS_LAYER_ID] },
    );

    let bestIndex = -1;
    let bestDistSq = Number.POSITIVE_INFINITY;
    for (const feature of hits) {
      if (feature.geometry.type !== "Point") continue;
      const coords = feature.geometry.coordinates as [number, number];
      const projected = this.map.project(coords);
      const dx = projected.x - point.x;
      const dy = projected.y - point.y;
      const distSq = dx * dx + dy * dy;
      const idx = Number(feature.properties?.i);
      if (Number.isInteger(idx) && distSq < bestDistSq) {
        bestDistSq = distSq;
        bestIndex = idx;
      }
    }

    return bestIndex >= 0 ? stationList[bestIndex] : undefined;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.arrowToken++;
    this.state = null;

    this.map.off("sourcedata", this.onSourceData);
    this.map.off("idle", this.onIdle);
    this.map.off("style.load", this.onStyleLoad);

    if (!this.hasStyle()) {
      this.shownId = null;
      this.shownLayer = null;
      this.pending = null;
      return;
    }

    this.clearRasters();
    this.removeLayerIfExists(STATIONS_LAYER_ID);
    this.removeSourceIfExists(STATIONS_SOURCE_ID);
    this.removeLayerIfExists(ARROWS_LAYER_ID);
    this.removeSourceIfExists(ARROWS_SOURCE_ID);
    this.removeLayerIfExists(REGIONS_LABEL_LAYER_ID);
    this.removeLayerIfExists(REGIONS_OUTLINE_LAYER_ID);
    this.removeSourceIfExists(REGIONS_SOURCE_ID);

    if (this.map.hasImage(ARROWS_IMAGE_ID)) {
      this.map.removeImage(ARROWS_IMAGE_ID);
    }
  }

  private hasStyle(): boolean {
    try {
      return Boolean(this.map.getStyle());
    } catch {
      return false;
    }
  }

  private isStyleReady(): boolean {
    try {
      // isStyleLoaded also waits for every basemap tile. A style with layers
      // is already editable while those requests are in flight.
      return Boolean(this.map.getStyle()?.layers?.length);
    } catch {
      return false;
    }
  }

  private onStyleLoad = (): void => {
    if (this.destroyed) return;
    this.shownId = null;
    this.shownLayer = null;
    this.pending = null;
    this.ensureStaticLayers();
    if (this.state) {
      this.applyState();
    }
  };

  private onSourceData = (e: maplibregl.MapSourceDataEvent): void => {
    if (this.destroyed || !this.pending) return;
    if (e.sourceId === this.pending.id && e.tile) {
      this.checkPending();
    }
  };

  private onIdle = (): void => {
    if (this.destroyed) return;
    // A diffed setStyle can remove custom layers without firing style.load.
    if (this.state && !this.map.getLayer(STATIONS_LAYER_ID)) this.onStyleLoad();
    else if (this.pending) this.checkPending();
  };

  private findRasterBeforeId(): string | undefined {
    const layers = this.map.getStyle()?.layers;
    if (!layers) return undefined;

    const firstSkiLayer = layers.find((layer) => {
      const src = "source" in layer ? layer.source : undefined;
      const srcLayer =
        "source-layer" in layer ? layer["source-layer"] : undefined;
      return (
        src === "openskimap" ||
        srcLayer === "runs" ||
        srcLayer === "lifts" ||
        srcLayer === "skiareas" ||
        layer.id === "selected-run" ||
        layer.id === "selected-lift"
      );
    });
    if (firstSkiLayer) return firstSkiLayer.id;

    const firstSymbol = layers.find((layer) => layer.type === "symbol");
    return firstSymbol?.id;
  }

  private ensureStaticLayers(): void {
    if (!this.hasStyle()) return;

    if (!this.map.hasImage(ARROWS_IMAGE_ID)) {
      const imageData = createArrowImage();
      if (imageData) {
        this.map.addImage(ARROWS_IMAGE_ID, imageData, { pixelRatio: 2 });
      }
    }

    if (!this.map.getSource(REGIONS_SOURCE_ID)) {
      this.map.addSource(REGIONS_SOURCE_ID, {
        type: "geojson",
        data: this.buildOutlineData(this.state?.run),
      });
    }

    if (!this.map.getLayer(REGIONS_OUTLINE_LAYER_ID)) {
      this.map.addLayer({
        id: REGIONS_OUTLINE_LAYER_ID,
        type: "line",
        source: REGIONS_SOURCE_ID,
        filter: ["==", ["geometry-type"], "Polygon"],
        paint: {
          "line-color": "#0b5cd6",
          "line-opacity": ["case", ["get", "active"], 0.85, 0.6],
          "line-width": ["interpolate", ["linear"], ["zoom"], 4, 1.5, 10, 2.5],
          "line-dasharray": [3, 2],
        },
      });
    }

    if (!this.map.getLayer(REGIONS_LABEL_LAYER_ID)) {
      this.map.addLayer({
        id: REGIONS_LABEL_LAYER_ID,
        type: "symbol",
        source: REGIONS_SOURCE_ID,
        filter: ["==", ["geometry-type"], "Point"],
        layout: {
          "text-field": ["get", "name"],
          "text-font": ["Noto Sans Regular"],
          "text-size": 13,
          "text-anchor": "bottom-left",
          "text-offset": [0.2, -0.3],
          "text-allow-overlap": true,
        },
        paint: {
          "text-color": "#0b5cd6",
          "text-halo-color": "#ffffff",
          "text-halo-width": 1.5,
        },
      });
    }

    if (!this.map.getSource(ARROWS_SOURCE_ID)) {
      this.map.addSource(ARROWS_SOURCE_ID, {
        type: "geojson",
        data: EMPTY_FC,
      });
    }

    if (!this.map.getLayer(ARROWS_LAYER_ID)) {
      this.map.addLayer({
        id: ARROWS_LAYER_ID,
        type: "symbol",
        source: ARROWS_SOURCE_ID,
        layout: {
          "icon-image": ARROWS_IMAGE_ID,
          "icon-rotate": ["+", ["get", "d"], 180],
          "icon-rotation-alignment": "map",
          "icon-size": [
            "interpolate",
            ["linear"],
            ["zoom"],
            6,
            0.55,
            9,
            0.8,
            12,
            1.1,
          ],
          "icon-padding": 8,
        },
        paint: {
          "icon-opacity": 0.85,
        },
      });
    }

    if (!this.map.getSource(STATIONS_SOURCE_ID)) {
      this.map.addSource(STATIONS_SOURCE_ID, {
        type: "geojson",
        data: EMPTY_FC,
      });
    }

    if (!this.map.getLayer(STATIONS_LAYER_ID)) {
      this.map.addLayer({
        id: STATIONS_LAYER_ID,
        type: "circle",
        source: STATIONS_SOURCE_ID,
        paint: {
          "circle-radius": [
            "interpolate",
            ["linear"],
            ["zoom"],
            7,
            ["case", ["get", "measured"], 2, 1.2],
            11,
            ["case", ["get", "measured"], 6.5, 4.5],
          ],
          "circle-color": "#ffffff",
          "circle-stroke-color": [
            "case",
            ["get", "measured"],
            "#16202a",
            "#6b7782",
          ],
          "circle-stroke-width": [
            "interpolate",
            ["linear"],
            ["zoom"],
            7,
            ["case", ["get", "measured"], 1.2, 0.8],
            11,
            ["case", ["get", "measured"], 3, 2],
          ],
        },
      });
    }
  }

  private applyState(): void {
    if (!this.state) return;
    const { run, manifest, frame, layer, stations } = this.state;

    const regionsSource = this.map.getSource(REGIONS_SOURCE_ID) as
      maplibregl.GeoJSONSource | undefined;
    regionsSource?.setData(this.buildOutlineData(run));

    const currentFrame = manifest.frames[frame];
    if (!currentFrame) {
      this.clearRasters();
      this.syncArrows(null);
      this.syncStations([], false);
      return;
    }

    const isMissing = Boolean(currentFrame.missing?.includes(layer));
    if (isMissing || !manifest.layers[layer]) {
      this.clearRasters();
    } else {
      this.syncRaster(run, manifest, currentFrame.key, layer);
    }

    this.syncArrows(
      isMissing ? null : { run, manifest, key: currentFrame.key, layer },
    );
    this.syncStations(currentFrame.stations ?? [], stations);
  }

  private rasterId(run: string, key: string, layer: string): string {
    return `${RASTER_PREFIX}${run}|${key}|${layer}`;
  }

  private syncRaster(
    run: string,
    manifest: Manifest,
    key: string,
    layer: string,
  ): void {
    const id = this.rasterId(run, key, layer);

    if (id === this.shownId) {
      if (this.pending) {
        this.dropRaster(this.pending.id);
        this.pending = null;
      }
      if (this.shownLayer !== layer && this.map.getLayer(id)) {
        this.map.setPaintProperty(id, "raster-opacity", opacityForLayer(layer));
        this.shownLayer = layer;
      }
      return;
    }

    if (this.pending && this.pending.id === id) {
      this.checkPending();
      return;
    }

    if (this.pending) {
      this.dropRaster(this.pending.id);
      this.pending = null;
    }

    const tiles = manifest.map_tiles;
    const url = tileUrl(run, tiles.url, key, layer);
    const beforeId = this.findRasterBeforeId();

    if (!this.map.getSource(id)) {
      this.map.addSource(id, {
        type: "raster",
        tiles: [url],
        tileSize: tiles.size,
        minzoom: tiles.minzoom,
        maxzoom: tiles.maxzoom,
        bounds: tiles.bounds,
      });
    }

    if (!this.map.getLayer(id)) {
      this.map.addLayer(
        {
          id,
          type: "raster",
          source: id,
          paint: {
            "raster-opacity": 0,
            "raster-opacity-transition": { duration: 0 },
            "raster-resampling": "nearest",
            "raster-fade-duration": 0,
          },
        },
        beforeId,
      );
    }

    this.pending = { id, layer };
    this.checkPending();
  }

  private checkPending(): void {
    if (this.destroyed || !this.pending || !this.state) return;

    const { id, layer } = this.pending;
    if (!this.map.getSource(id) || !this.map.getLayer(id)) {
      this.pending = null;
      return;
    }

    if (!this.map.isSourceLoaded(id)) return;

    const currentFrame = this.state.manifest.frames[this.state.frame];
    if (
      !currentFrame ||
      id !== this.rasterId(this.state.run, currentFrame.key, this.state.layer)
    ) {
      // Preloaded for playback. update() promotes it when the clock advances.
      return;
    }

    this.map.setPaintProperty(id, "raster-opacity", opacityForLayer(layer));
    if (this.shownId && this.shownId !== id) {
      this.dropRaster(this.shownId);
    }
    this.shownId = id;
    this.shownLayer = layer;
    this.pending = null;
  }

  private dropRaster(id: string | null): void {
    if (!id) return;
    this.removeLayerIfExists(id);
    this.removeSourceIfExists(id);
  }

  private clearRasters(): void {
    this.dropRaster(this.shownId);
    this.shownId = null;
    this.shownLayer = null;
    if (this.pending) {
      this.dropRaster(this.pending.id);
      this.pending = null;
    }
  }

  private syncArrows(
    target: {
      run: string;
      manifest: Manifest;
      key: string;
      layer: string;
    } | null,
  ): void {
    const token = ++this.arrowToken;
    const source = this.map.getSource(ARROWS_SOURCE_ID) as
      maplibregl.GeoJSONSource | undefined;
    if (!source) return;

    if (!target) {
      source.setData(EMPTY_FC);
      return;
    }

    const spec = target.manifest.layers[target.layer];
    const template = target.manifest.map_tiles.arrows;
    if (!spec?.arrows || !template) {
      source.setData(EMPTY_FC);
      return;
    }

    const url = tileUrl(target.run, template, target.key, target.layer);
    loadArrowData(url).then((data) => {
      if (this.destroyed || token !== this.arrowToken || !this.hasStyle()) {
        return;
      }
      const currentSource = this.map.getSource(ARROWS_SOURCE_ID) as
        maplibregl.GeoJSONSource | undefined;
      currentSource?.setData(data);
    });
  }

  private syncStations(stations: Station[], visible: boolean): void {
    const source = this.map.getSource(STATIONS_SOURCE_ID) as
      maplibregl.GeoJSONSource | undefined;
    if (source) {
      const data: GeoJSON.FeatureCollection = {
        type: "FeatureCollection",
        features: visible
          ? stations.map((s, i) => ({
              type: "Feature",
              geometry: { type: "Point", coordinates: [s.lon, s.lat] },
              properties: { i, measured: s.measured_cm != null },
            }))
          : [],
      };
      source.setData(data);
    }

    if (this.map.getLayer(STATIONS_LAYER_ID)) {
      this.map.setLayoutProperty(
        STATIONS_LAYER_ID,
        "visibility",
        visible ? "visible" : "none",
      );
    }
  }

  private buildOutlineData(activeRun?: string): GeoJSON.FeatureCollection {
    const features: GeoJSON.Feature[] = [];
    for (const region of REGIONS) {
      const [w, s, e, n] = region.bounds;
      const active = region.run === activeRun;
      const ring = region.outline
        ? [...region.outline, region.outline[0]]
        : [
            [w, s],
            [e, s],
            [e, n],
            [w, n],
            [w, s],
          ];
      features.push({
        type: "Feature",
        properties: { active, run: region.run },
        geometry: { type: "Polygon", coordinates: [ring] },
      });
      features.push({
        type: "Feature",
        properties: { active, run: region.run, name: region.name },
        geometry: {
          type: "Point",
          coordinates: region.outline ? region.outline[0] : [w, n],
        },
      });
    }
    return { type: "FeatureCollection", features };
  }

  private removeLayerIfExists(id: string): void {
    if (this.map.getLayer(id)) {
      this.map.removeLayer(id);
    }
  }

  private removeSourceIfExists(id: string): void {
    if (this.map.getSource(id)) {
      this.map.removeSource(id);
    }
  }
}
