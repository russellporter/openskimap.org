import { distance } from "@turf/distance";

export const terrainZoom = 14;
export const sampleSpacingMeters = 5;
export const pitchWindowMeters = 10;
const tileSize = 512;

export type DemTile = { width: number; height: number; data: Float32Array };
export type LoadTile = (
  z: number,
  x: number,
  y: number,
  signal: AbortSignal,
) => Promise<DemTile>;

export function linePoints(coordinates: GeoJSON.Position[], spacing: number) {
  const lengths = [0];
  for (let i = 1; i < coordinates.length; i++) {
    lengths.push(
      lengths[i - 1] +
        distance(coordinates[i - 1], coordinates[i], { units: "meters" }),
    );
  }
  const length = lengths[lengths.length - 1];
  const intervals = Math.ceil(length / spacing);
  if (!Number.isSafeInteger(intervals) || intervals < 1) return [];

  const points = [
    { lng: coordinates[0][0], lat: coordinates[0][1], distance: 0 },
  ];
  let segment = 1;
  for (let i = 1; i < intervals; i++) {
    const d = (length * i) / intervals;
    while (lengths[segment] < d) segment++;
    const start = lengths[segment - 1];
    const fraction = (d - start) / (lengths[segment] - start);
    const [lng, lat] = coordinates[segment - 1];
    const [nextLng, nextLat] = coordinates[segment];
    points.push({
      lng: lng + fraction * (nextLng - lng),
      lat: lat + fraction * (nextLat - lat),
      distance: d,
    });
  }
  const [lng, lat] = coordinates[coordinates.length - 1];
  points.push({ lng, lat, distance: length });
  return points;
}

export function pitchSeries(
  distances: number[],
  heights: number[],
  window: number,
) {
  // Each end of the sliding window advances independently along the line.
  function interpolator() {
    let i = 0;
    return (d: number) => {
      while (distances[i + 1] < d) i++;
      const fraction = (d - distances[i]) / (distances[i + 1] - distances[i]);
      return heights[i] + fraction * (heights[i + 1] - heights[i]);
    };
  }
  const left = interpolator();
  const right = interpolator();
  const length = distances[distances.length - 1];
  return distances.map((d) => {
    const a = Math.max(0, d - window / 2);
    const b = Math.min(length, d + window / 2);
    return (Math.atan2(left(a) - right(b), b - a) * 180) / Math.PI;
  });
}

function projectedPoint(lng: number, lat: number, zoom: number) {
  const x = (lng + 180) / 360;
  const y = (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2;
  return { x: x * 2 ** zoom, y: y * 2 ** zoom };
}

function bilinear(
  gx: number,
  gy: number,
  pixel: (x: number, y: number) => number,
) {
  const x = Math.floor(gx),
    y = Math.floor(gy);
  const dx = gx - x,
    dy = gy - y;
  const top = pixel(x, y) * (1 - dx) + pixel(x + 1, y) * dx;
  const bottom = pixel(x, y + 1) * (1 - dx) + pixel(x + 1, y + 1) * dx;
  return top * (1 - dy) + bottom * dy;
}

async function terrainHeights(
  points: { x: number; y: number }[],
  zoom: number,
  loadTile: LoadTile,
  signal: AbortSignal,
) {
  const tiles = new Map<string, DemTile>();
  const needed = new Map<string, { x: number; y: number }>();
  let width = tileSize,
    height = tileSize;

  function pixel(x: number, y: number) {
    const tx = Math.floor(x / width),
      ty = Math.floor(y / height);
    const key = `${tx}/${ty}`;
    const tile = tiles.get(key);
    if (!tile) {
      needed.set(key, { x: tx, y: ty });
      return NaN;
    }
    if (tile.width !== width || tile.height !== height) return NaN;
    const value = tile.data[(y - ty * height) * width + (x - tx * width)];
    return Number.isFinite(value) && value > -10000 ? value : NaN;
  }

  // Plan all four reads per point on the 512 px grid before fetching any tiles.
  function read() {
    return points.map(({ x, y }) =>
      bilinear(x * width - 0.5, y * height - 0.5, pixel),
    );
  }
  let heights = read();
  while (needed.size) {
    await Promise.all(
      Array.from(needed, async ([key, { x, y }]) => {
        const tile = await loadTile(zoom, x, y, signal);
        if (!tiles.size) ({ width, height } = tile);
        tiles.set(key, tile);
      }),
    );
    if (signal.aborted) return null;
    needed.clear();
    heights = read();
  }
  return heights.every(Number.isFinite) ? heights : null;
}

export async function terrainSamples(
  coordinates: GeoJSON.Position[],
  loadTile: LoadTile,
  signal: AbortSignal,
  options: { zoom?: number; spacing?: number; window?: number } = {},
) {
  let abort: (() => void) | undefined;
  try {
    const {
      zoom = terrainZoom,
      spacing = sampleSpacingMeters,
      window = pitchWindowMeters,
    } = options;
    if (signal.aborted || !(window > 0)) return null;
    const points = linePoints(coordinates, spacing);
    if (points.length < 2) return null;

    const aborted = new Promise<null>((resolve) => {
      abort = () => resolve(null);
      signal.addEventListener("abort", abort);
    });
    const heights = await Promise.race([
      terrainHeights(
        points.map(({ lng, lat }) => projectedPoint(lng, lat, zoom)),
        zoom,
        loadTile,
        signal,
      ),
      aborted,
    ]);
    if (!heights || signal.aborted) return null;
    const pitches = pitchSeries(
      points.map((p) => p.distance),
      heights,
      window,
    );
    return points.map(({ distance }, i) => ({
      distance,
      elevation: heights[i],
      pitch: pitches[i],
    }));
  } catch {
    return null;
  } finally {
    if (abort) signal.removeEventListener("abort", abort);
  }
}
