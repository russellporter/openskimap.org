import type { Map as MapLibreMap } from "maplibre-gl";

export const SNOWCAST_BASE_URL = (
  import.meta.env.VITE_SNOWCAST_BASE_URL ?? location.origin + "/snow"
).replace(/\/+$/, "");

export interface Region {
  run: string;
  name: string;
  bounds: [number, number, number, number];
  outline?: number[][];
}

export interface Station {
  id: string;
  name: string;
  lon: number;
  lat: number;
  elevation_m: number;
  cell_elevation_m: number;
  model_cm: number | null;
  measured_cm: number | null;
  credit?: string;
}

export interface ManifestFrame {
  time: string;
  key: string;
  stations?: Station[];
  missing?: string[];
  forecast?: boolean;
  outlook?: boolean;
}

export interface MapTiles {
  url: string;
  values: string;
  arrows?: string;
  size: number;
  minzoom: number;
  maxzoom: number;
  bounds: [number, number, number, number];
}

export interface LayerClass {
  name: string;
  colour: string;
}

export interface LayerTop {
  from?: number;
  name: string;
  colour: string;
}

export interface LayerSpec {
  title: string;
  kind?: "classes" | string;
  unit?: string;
  min?: number;
  max?: number;
  min_show?: number;
  only_snow?: boolean;
  arrows?: boolean;
  top?: LayerTop;
  stops?: [number, string][];
  classes?: Record<string, LayerClass>;
}

export interface ManifestBulletin {
  name: string;
  url: string;
}

export interface ManifestWeatherStatus {
  provider_time?: string;
  waiting_for?: string | boolean | null;
}

export interface ManifestForecast {
  from: string;
  to: string;
  source: string;
}

export interface ManifestOutlook {
  from?: string;
  to?: string;
  source?: string;
  resolution_m?: number;
}

export interface Manifest {
  run: string;
  region?: string;
  title?: string;
  tiles?: number;
  timezone?: string;
  locale?: string;
  bulletin?: ManifestBulletin | null;
  corners: [number, number][];
  outline?: number[][];
  map_tiles: MapTiles;
  frames: ManifestFrame[];
  now: number;
  weather_status?: ManifestWeatherStatus | null;
  forecast?: ManifestForecast | null;
  outlook?: ManifestOutlook | null;
  layers: Record<string, LayerSpec>;
  classes?: Record<string, LayerClass>;
  class_thresholds?: Record<string, number>;
  class_thresholds_changed?: Record<string, number>;
  attribution?: string;
}

export const REGIONS: Region[] = [
  {
    run: "live",
    name: "Northern Alps",
    bounds: [9.73, 46.433, 13.122, 47.977],
    outline: [
      [9.7504, 47.9769],
      [13.1218, 47.9053],
      [13.0092, 46.4332],
      [9.7298, 46.5012],
    ],
  },
  {
    run: "live_sea_to_sky",
    name: "Sea to Sky",
    bounds: [-123.426, 48.99, -121.794, 50.812],
    outline: [
      [-123.4258, 50.812],
      [-121.7936, 50.8065],
      [-121.8381, 48.99],
      [-123.4101, 48.9952],
    ],
  },
];

export function runBaseUrl(run: string): string {
  return `${SNOWCAST_BASE_URL}/data/${run}/`;
}

export function tileUrl(
  run: string,
  template: string,
  key: string,
  layer: string,
): string {
  return `${runBaseUrl(run)}${template
    .replace(/\{key\}/g, key)
    .replace(/\{layer\}/g, layer)}`;
}

function inBounds(
  [w, s, e, n]: [number, number, number, number],
  lng: number,
  lat: number,
): boolean {
  return lng >= w && lng <= e && lat >= s && lat <= n;
}

function inRing(ring: number[][], lng: number, lat: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (
      yi > lat !== yj > lat &&
      lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi
    ) {
      inside = !inside;
    }
  }
  return inside;
}

export function inArea(region: Region, lng: number, lat: number): boolean {
  return region.outline
    ? inRing(region.outline, lng, lat)
    : inBounds(region.bounds, lng, lat);
}

export function regionAt(lng: number, lat: number): Region | undefined {
  return REGIONS.find((r) => inArea(r, lng, lat));
}

export function inManifestArea(
  manifest: Manifest,
  lng: number,
  lat: number,
): boolean {
  if (manifest.outline) {
    return inRing(manifest.outline, lng, lat);
  }
  return inBounds(manifest.map_tiles.bounds, lng, lat);
}

export function regionInView(map: MapLibreMap): Region | undefined {
  const center = map.getCenter();
  const under = regionAt(center.lng, center.lat);
  if (under) return under;

  const bounds = map.getBounds();
  let best: Region | undefined;
  let most = 0;
  for (const r of REGIONS) {
    const [w, s, e, n] = r.bounds;
    const width = Math.max(
      0,
      Math.min(e, bounds.getEast()) - Math.max(w, bounds.getWest()),
    );
    const height = Math.max(
      0,
      Math.min(n, bounds.getNorth()) - Math.max(s, bounds.getSouth()),
    );
    const area = width * height;
    if (area > most) {
      most = area;
      best = r;
    }
  }
  return best;
}

export async function loadManifest(run: string): Promise<Manifest> {
  const response = await fetch(`${runBaseUrl(run)}manifest.json`, {
    cache: "no-store",
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  const manifest: Manifest = await response.json();
  if (typeof manifest.now !== "number") {
    manifest.now = Math.max(manifest.frames.length - 1, 0);
  }
  const region = REGIONS.find((r) => r.run === run);
  if (region) {
    if (manifest.corners && manifest.corners.length > 0) {
      const lons = manifest.corners.map((c) => c[0]);
      const lats = manifest.corners.map((c) => c[1]);
      region.bounds = [
        Math.min(...lons),
        Math.min(...lats),
        Math.max(...lons),
        Math.max(...lats),
      ];
    } else if (manifest.map_tiles?.bounds) {
      region.bounds = manifest.map_tiles.bounds;
    }
    if (manifest.outline) {
      region.outline = manifest.outline;
    }
  }
  return manifest;
}

interface ValueTile {
  width: number;
  height: number;
  data: Uint8Array;
}

interface ValueCacheEntry {
  promise: Promise<ValueTile>;
  bytes: number;
}

const DEFAULT_VALUE_CACHE_MAX_BYTES = 20 * 1024 * 1024;
export const HARD_VALUE_CACHE_MAX_BYTES = 64 * 1024 * 1024;
const VALUE_CACHE_HEADROOM_TILES = 64;
const DEFAULT_CHART_LAYER_COUNT = 5;

const valueCache = new Map<string, ValueCacheEntry>();
let valueCacheBytes = 0;
let valueCacheMaxBytes = DEFAULT_VALUE_CACHE_MAX_BYTES;
let budgetManifestKey: string | null = null;

let scratchCanvas: HTMLCanvasElement | null = null;
let scratchCtx: CanvasRenderingContext2D | null = null;

function getScratchContext(
  width: number,
  height: number,
): CanvasRenderingContext2D {
  if (!scratchCanvas) {
    scratchCanvas = document.createElement("canvas");
  }
  const resized =
    scratchCanvas.width !== width || scratchCanvas.height !== height;
  if (resized) {
    scratchCanvas.width = width;
    scratchCanvas.height = height;
  }
  if (!scratchCtx) {
    scratchCtx = scratchCanvas.getContext("2d", { willReadFrequently: true });
    if (!scratchCtx) {
      throw new Error("Could not create 2D canvas context for value tile");
    }
  }
  if (!resized) {
    scratchCtx.clearRect(0, 0, width, height);
  }
  return scratchCtx;
}

function evictValueCacheIfNeeded(protectedUrl?: string): void {
  if (valueCacheBytes <= valueCacheMaxBytes) return;
  for (const [key, entry] of valueCache) {
    if (valueCacheBytes <= valueCacheMaxBytes) break;
    if (key === protectedUrl) continue;
    valueCache.delete(key);
    valueCacheBytes = Math.max(0, valueCacheBytes - entry.bytes);
  }
}

export function ensureValueCacheBudget(
  manifest: Manifest,
  layerCount: number = DEFAULT_CHART_LAYER_COUNT,
): number {
  const tileSize = manifest.map_tiles?.size || 256;
  const tileBytes = Math.max(1, tileSize * tileSize);
  const workingSetTiles =
    Math.max(manifest.frames.length, 1) * Math.max(layerCount, 1) +
    VALUE_CACHE_HEADROOM_TILES;
  const desiredBytes = Math.min(
    HARD_VALUE_CACHE_MAX_BYTES,
    Math.max(DEFAULT_VALUE_CACHE_MAX_BYTES, workingSetTiles * tileBytes),
  );
  const nextManifestKey = `${manifest.run}:${manifest.frames.length}:${tileSize}`;
  if (budgetManifestKey === nextManifestKey) {
    valueCacheMaxBytes = Math.max(valueCacheMaxBytes, desiredBytes);
  } else {
    budgetManifestKey = nextManifestKey;
    valueCacheMaxBytes = desiredBytes;
  }
  evictValueCacheIfNeeded();
  return valueCacheMaxBytes;
}

export function getValueCacheStats(): {
  entries: number;
  bytes: number;
  maxBytes: number;
} {
  return {
    entries: valueCache.size,
    bytes: valueCacheBytes,
    maxBytes: valueCacheMaxBytes,
  };
}

export function clearValueCache(): void {
  valueCache.clear();
  valueCacheBytes = 0;
  valueCacheMaxBytes = DEFAULT_VALUE_CACHE_MAX_BYTES;
  budgetManifestKey = null;
  scratchCanvas = null;
  scratchCtx = null;
}

function loadValues(url: string, estimatedBytes: number): Promise<ValueTile> {
  const existing = valueCache.get(url);
  if (existing) {
    valueCache.delete(url);
    valueCache.set(url, existing);
    return existing.promise;
  }

  const entry: ValueCacheEntry = {
    promise: Promise.resolve() as unknown as Promise<ValueTile>,
    bytes: Math.max(1, estimatedBytes),
  };

  const promise = (async (): Promise<ValueTile> => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.src = url;
    await img.decode();
    const ctx = getScratchContext(img.width, img.height);
    ctx.drawImage(img, 0, 0);
    const rgba = ctx.getImageData(0, 0, img.width, img.height).data;
    const data = new Uint8Array(img.width * img.height);
    for (let i = 0; i < data.length; i++) {
      data[i] = rgba[4 * i];
    }
    const tile: ValueTile = { width: img.width, height: img.height, data };
    if (valueCache.get(url) === entry) {
      valueCacheBytes = Math.max(
        0,
        valueCacheBytes - entry.bytes + data.byteLength,
      );
      entry.bytes = data.byteLength;
      evictValueCacheIfNeeded(url);
    }
    return tile;
  })();

  entry.promise = promise;

  promise.catch(() => {
    if (valueCache.get(url) === entry) {
      valueCache.delete(url);
      valueCacheBytes = Math.max(0, valueCacheBytes - entry.bytes);
    }
  });
  valueCache.set(url, entry);
  valueCacheBytes += entry.bytes;
  evictValueCacheIfNeeded(url);
  return promise;
}

export async function byteAt(
  run: string,
  manifest: Manifest,
  key: string,
  layer: string,
  lng: number,
  lat: number,
): Promise<number | null> {
  if (!inManifestArea(manifest, lng, lat)) return null;
  const tiles = manifest.map_tiles;
  if (!tiles?.values) return null;

  ensureValueCacheBudget(manifest);

  const size = tiles.size;
  const world = size * 2 ** tiles.maxzoom;
  const sin = Math.sin((lat * Math.PI) / 180);
  const x = Math.floor(((lng + 180) / 360) * world);
  const y = Math.floor(
    (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * world,
  );
  const tileX = Math.floor(x / size);
  const tileY = Math.floor(y / size);
  const url = tileUrl(run, tiles.values, key, layer)
    .replace(/\{x\}/g, String(tileX))
    .replace(/\{y\}/g, String(tileY));

  try {
    const tile = await loadValues(url, size * size);
    const px = ((x % size) + size) % size;
    const py = ((y % size) + size) % size;
    return tile.data[py * tile.width + px];
  } catch {
    return null;
  }
}

export function valueOf(
  manifest: Manifest,
  layer: string,
  byte: number,
): number {
  const spec = manifest.layers[layer];
  if (!spec || byte <= 0) return Number.NaN;
  if (spec.kind === "classes") return byte;
  const lo = spec.min ?? 0;
  const hi = spec.max ?? 1;
  if (spec.top && byte === 255) return hi;
  return lo + ((byte - 1) * (hi - lo)) / (spec.top ? 253 : 254);
}
