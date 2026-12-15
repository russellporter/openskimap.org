export type WoodlandInput = {
  center: [number, number];
  radius: number;
  woods: GeoJSON.Geometry[];
  clearings: GeoJSON.Geometry[];
};

const circumference = 40030228.884;
const maxLatitude = 85.05112878;
const degreesPerRow = (13 * 360) / circumference;
const subrowsPerRow = 6;
const lineBuffer = 11;
const maxRadius = 5000;

type Point = [number, number];
type SampleRow = {
  y: number;
  id: number;
  columns: Uint32Array;
  xs: Float64Array;
  mask: Uint8Array;
};
type Edge = { a: Point; b: Point; first: number; end: number };

function mercatorY(latitude: number): number {
  return -Math.asinh(Math.tan((latitude * Math.PI) / 180)) / (2 * Math.PI);
}

function latitudeAt(y: number): number {
  return (Math.atan(Math.sinh(-y * 2 * Math.PI)) * 180) / Math.PI;
}

function wrap(value: number, period: number): number {
  return value - period * Math.floor(value / period);
}

function random(column: number, row: number, salt: number): number {
  let hash = Math.imul(column, 0x27d4eb2d) ^ Math.imul(row, 0x9e3779b9) ^ salt;
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return ((hash ^ (hash >>> 16)) >>> 0) / 4294967296;
}

function lowerBound(
  length: number,
  value: number,
  at: (i: number) => number,
): number {
  let first = 0;
  while (first < length) {
    const middle = Math.floor((first + length) / 2);
    if (at(middle) < value) first = middle + 1;
    else length = middle;
  }
  return first;
}

export function sampleWoodland({
  center,
  radius,
  woods,
  clearings,
}: WoodlandInput): Float32Array {
  const [longitude, latitude] = center;
  if (
    !Number.isFinite(longitude) ||
    !Number.isFinite(latitude) ||
    Math.abs(latitude) > maxLatitude ||
    !Number.isFinite(radius) ||
    radius <= 0 ||
    radius > maxRadius ||
    !woods.length
  ) {
    return new Float32Array();
  }

  const worldMeters = circumference * Math.cos((latitude * Math.PI) / 180);
  const centerX = wrap(longitude / 360 + 0.5, 1);
  const centerY = mercatorY(latitude);
  const rows: SampleRow[] = [];
  const north = -latitudeAt(centerY - radius / worldMeters) / degreesPerRow;
  const south = -latitudeAt(centerY + radius / worldMeters) / degreesPerRow;

  // Anchor latitude rows and wrapping longitude columns in world coordinates.
  // Both jitter and tree appearance depend on grid IDs, independent of viewport.
  for (let id = Math.floor(north); id <= Math.ceil(south); id++) {
    const columnCount = Math.round(
      (circumference * Math.cos(((id + 0.5) * degreesPerRow * Math.PI) / 180)) /
        13,
    );
    const first = Math.floor((centerX - radius / worldMeters) * columnCount);
    const last = Math.floor((centerX + radius / worldMeters) * columnCount);
    const subrows = Array.from({ length: subrowsPerRow }, (_, subrow) => {
      const offset =
        (subrow + 0.1 + 0.8 * random(subrow, id, 1)) / subrowsPerRow;
      const rowLatitude = -(id + offset) * degreesPerRow;
      if (Math.abs(rowLatitude) > maxLatitude) return null;

      const y = (mercatorY(rowLatitude) - centerY) * worldMeters;
      if (Math.abs(y) > radius) return null;
      return { y, xs: [] as number[], columns: [] as number[] };
    });
    for (let col = first; col <= last; col++) {
      const column = wrap(col, columnCount);
      const subrow = subrows[Math.floor(random(column, id, 5) * subrowsPerRow)];
      if (!subrow) continue;

      const jitter = 0.15 + 0.7 * random(column, id, 2);
      const x = ((col + jitter) / columnCount - centerX) * worldMeters;
      if (Math.abs(x) <= radius) {
        subrow.xs.push(x);
        subrow.columns.push(column);
      }
    }
    for (const subrow of subrows) {
      if (!subrow?.xs.length) continue;
      rows.push({
        y: subrow.y,
        id,
        columns: Uint32Array.from(subrow.columns),
        xs: Float64Array.from(subrow.xs),
        mask: new Uint8Array(subrow.xs.length),
      });
    }
  }

  const rowIndex = (y: number) => lowerBound(rows.length, y, (i) => rows[i].y);

  function project(path: GeoJSON.Position[]): Point[] {
    const points: Point[] = [];
    let previousX = 0;
    for (const [lon, lat] of path) {
      if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90)
        return [];
      const dx = lon / 360 + 0.5 - centerX - previousX;
      previousX += wrap(dx + 0.5, 1) - 0.5;
      const limitedLat = Math.max(-maxLatitude, Math.min(maxLatitude, lat));
      points.push([
        previousX * worldMeters,
        (mercatorY(limitedLat) - centerY) * worldMeters,
      ]);
    }
    return points;
  }

  function fill(row: SampleRow, left: number, right: number, value: number) {
    if (right <= -radius || left > radius || right <= left) return;
    const first = lowerBound(row.xs.length, left, (i) => row.xs[i]);
    const end = lowerBound(row.xs.length, right, (i) => row.xs[i]);
    row.mask.fill(value, first, end);
  }

  function fillPolygon(rings: Point[][], value: number) {
    if (!rings.length || rings[0].length < 3) return;
    const edges: Edge[] = [];
    for (const ring of rings) {
      if (ring.length < 3) continue;
      for (let i = 0, last = ring.length - 1; i < ring.length; last = i++) {
        const p = ring[last];
        const q = ring[i];
        const [a, b] = p[1] < q[1] ? [p, q] : [q, p];
        if (a[1] === b[1] || a[1] > radius || b[1] <= -radius) continue;
        const first = rowIndex(a[1]);
        const end = rowIndex(b[1]);
        if (first < end) edges.push({ a, b, first, end });
      }
    }
    if (!edges.length) return;

    // Hold one row of crossings at a time. Pairing crossings leaves holes
    // unfilled while separate polygon calls union overlaps and tile fragments.
    edges.sort((a, b) => a.first - b.first);
    const active: Edge[] = [];
    const crossings: number[] = [];
    for (let row = edges[0].first, next = 0; row < rows.length; row++) {
      let count = 0;
      for (const edge of active) {
        if (edge.end > row) active[count++] = edge;
      }
      active.length = count;
      while (next < edges.length && edges[next].first === row)
        active.push(edges[next++]);
      if (!active.length && next === edges.length) break;

      const y = rows[row].y;
      crossings.length = 0;
      for (const { a, b } of active) {
        crossings.push(a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
      }
      crossings.sort((a, b) => a - b);
      for (let i = 1; i < crossings.length; i += 2) {
        fill(rows[row], crossings[i - 1], crossings[i], value);
      }
    }
  }

  function clearCircle([x, y]: Point) {
    if (Math.abs(x) > radius + lineBuffer) return;
    for (
      let i = rowIndex(y - lineBuffer);
      i < rows.length && rows[i].y < y + lineBuffer;
      i++
    ) {
      const halfWidth = Math.sqrt(lineBuffer ** 2 - (rows[i].y - y) ** 2);
      fill(rows[i], x - halfWidth, x + halfWidth, 0);
    }
  }

  function clearLine(path: GeoJSON.Position[]) {
    const points = project(path);
    for (let i = 0; i < points.length; i++) {
      const [x, y] = points[i];
      clearCircle(points[i]);
      if (i === 0) continue;

      const [px, py] = points[i - 1];
      if (
        Math.min(px, x) > radius + lineBuffer ||
        Math.max(px, x) < -radius - lineBuffer ||
        Math.min(py, y) > radius + lineBuffer ||
        Math.max(py, y) < -radius - lineBuffer
      ) {
        continue;
      }

      const length = Math.hypot(x - px, y - py);
      if (!length) continue;
      const dx = ((y - py) * lineBuffer) / length;
      const dy = ((px - x) * lineBuffer) / length;
      fillPolygon(
        [
          [
            [px + dx, py + dy],
            [x + dx, y + dy],
            [x - dx, y - dy],
            [px - dx, py - dy],
          ],
        ],
        0,
      );
    }
  }

  function rasterize(geometry: GeoJSON.Geometry, value: number) {
    switch (geometry.type) {
      case "Polygon":
        fillPolygon(geometry.coordinates.map(project), value);
        break;
      case "MultiPolygon":
        for (const polygon of geometry.coordinates)
          fillPolygon(polygon.map(project), value);
        break;
      case "LineString":
        if (!value) clearLine(geometry.coordinates);
        break;
      case "MultiLineString":
        if (!value) geometry.coordinates.forEach(clearLine);
        break;
      case "GeometryCollection":
        for (const member of geometry.geometries) rasterize(member, value);
        break;
    }
  }

  woods.forEach((geometry) => rasterize(geometry, 1));
  clearings.forEach((geometry) => rasterize(geometry, 0));

  let count = 0;
  for (const row of rows) {
    for (const value of row.mask) count += value;
  }
  const samples = new Float32Array(4 * count);
  const order = new Uint32Array(count);
  let index = 0;
  for (const { id, y, columns, xs, mask } of rows) {
    for (let i = 0; i < xs.length; i++) {
      if (!mask[i]) continue;
      const offset = 4 * index;
      samples[offset] = xs[i];
      samples[offset + 1] = y;
      samples[offset + 2] = 9 + 20 * random(columns[i], id, 3);
      samples[offset + 3] = random(columns[i], id, 4);
      order[index] = index;
      index++;
    }
  }
  order.sort((a, b) => samples[4 * a + 3] - samples[4 * b + 3]);

  const result = new Float32Array(samples.length);
  for (let i = 0; i < order.length; i++) {
    const from = 4 * order[i];
    const to = 4 * i;
    result[to] = samples[from];
    result[to + 1] = samples[from + 1];
    result[to + 2] = samples[from + 2];
    result[to + 3] = samples[from + 3];
  }
  return result;
}
