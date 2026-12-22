export interface DistanceElevationPoint {
  x: number;
  y: number;
}

export interface BoundingBox {
  minLng: number;
  minLat: number;
  maxLng: number;
  maxLat: number;
}

const MIN_METERS_PER_DEGREE_LAT = 110574;
const MAX_METERS_PER_DEGREE_LNG = 111320;
const MIN_COS_LAT = 1e-6;

export function computePaddedBoundingBox(
  profileGeometry: GeoJSON.LineString,
  paddingMeters: number = 250,
): BoundingBox | null {
  const coords = profileGeometry.coordinates;
  if (coords.length === 0) {
    return null;
  }

  let minLng = Infinity;
  let maxLng = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;

  for (let i = 0; i < coords.length; i++) {
    const lng = coords[i][0];
    const lat = coords[i][1];
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }

  const latPadding = paddingMeters / MIN_METERS_PER_DEGREE_LAT;
  const maxAbsLat = Math.min(
    Math.max(Math.abs(minLat), Math.abs(maxLat)) + latPadding,
    90,
  );
  const cosLat = Math.max(Math.cos((maxAbsLat * Math.PI) / 180), MIN_COS_LAT);
  const lngPadding = Math.min(
    paddingMeters / (MAX_METERS_PER_DEGREE_LNG * cosLat),
    180,
  );

  return {
    minLng: minLng - lngPadding,
    minLat: minLat - latPadding,
    maxLng: maxLng + lngPadding,
    maxLat: maxLat + latPadding,
  };
}

export function isPointInBoundingBox(
  lng: number,
  lat: number,
  bbox: BoundingBox,
): boolean {
  // The map reports longitudes beyond ±180 when it shows the antimeridian.
  const centerLng = (bbox.minLng + bbox.maxLng) / 2;
  const wrappedLng = lng + 360 * Math.round((centerLng - lng) / 360);
  return (
    wrappedLng >= bbox.minLng &&
    wrappedLng <= bbox.maxLng &&
    lat >= bbox.minLat &&
    lat <= bbox.maxLat
  );
}

/**
 * Returns the largest index i in [0, points.length - 1] such that
 * points[i].x <= distance (or 0 if distance < points[0].x).
 */
export function findSegmentIndex(
  points: readonly { x: number }[],
  distance: number,
): number {
  if (points.length <= 1 || distance < points[0].x) {
    return 0;
  }

  let low = 0;
  let high = points.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >>> 1;
    if (points[mid].x <= distance) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }

  return low;
}

/**
 * Resamples elevation points at a uniform distance resolution using a single
 * O(M + N) two-pointer sweep over sorted cumulative geometryPoints.
 */
export function resampleElevationPoints(
  geometryPoints: readonly DistanceElevationPoint[],
  resolution: number,
): DistanceElevationPoint[] {
  if (geometryPoints.length === 0) {
    return [];
  }

  const lastSrcIndex = geometryPoints.length - 1;
  const totalDistance = geometryPoints[lastSrcIndex].x;
  const numPoints = Math.round(totalDistance / resolution);
  if (numPoints <= 1) {
    return geometryPoints.slice();
  }

  const resampled: DistanceElevationPoint[] = new Array(numPoints + 1);
  let srcIndex = 0;

  for (let i = 0; i <= numPoints; i++) {
    const distance = (i / numPoints) * totalDistance;

    while (
      srcIndex < lastSrcIndex &&
      geometryPoints[srcIndex + 1].x <= distance
    ) {
      srcIndex++;
    }

    if (srcIndex === lastSrcIndex) {
      resampled[i] = { x: distance, y: geometryPoints[lastSrcIndex].y };
    } else {
      const before = geometryPoints[srcIndex];
      const after = geometryPoints[srcIndex + 1];
      const dx = after.x - before.x;
      const y =
        dx === 0
          ? before.y
          : before.y + ((distance - before.x) / dx) * (after.y - before.y);
      resampled[i] = { x: distance, y };
    }
  }

  return resampled;
}

/**
 * Gets the interpolated slope at a given distance along the line.
 */
export function getInterpolatedSlope(
  elevationsAndDistance: readonly DistanceElevationPoint[],
  distance: number,
): { degrees: number; percent: number } {
  if (elevationsAndDistance.length < 2) {
    return { degrees: 0, percent: 0 };
  }

  let beforeIndex = findSegmentIndex(elevationsAndDistance, distance);

  // Clamp to valid segment
  if (beforeIndex >= elevationsAndDistance.length - 1) {
    beforeIndex = elevationsAndDistance.length - 2;
  }

  const before = elevationsAndDistance[beforeIndex];
  const after = elevationsAndDistance[beforeIndex + 1];
  const horizontalDistance = after.x - before.x;

  if (horizontalDistance === 0) {
    return { degrees: 0, percent: 0 };
  }

  // Positive steepness = downhill
  const steepness = (before.y - after.y) / horizontalDistance;
  const degrees = Math.atan(Math.abs(steepness)) * (180 / Math.PI);
  const percent = Math.abs(steepness) * 100;

  return { degrees, percent };
}

/**
 * Gets the interpolated elevation value for a given distance along the line.
 */
export function getInterpolatedElevation(
  elevationsAndDistance: readonly DistanceElevationPoint[],
  distance: number,
): number {
  if (elevationsAndDistance.length === 0) {
    return 0;
  }

  const beforeIndex = findSegmentIndex(elevationsAndDistance, distance);

  // If the distance is at or past the end of the line, return the last elevation
  if (beforeIndex === elevationsAndDistance.length - 1) {
    return elevationsAndDistance[beforeIndex].y;
  }

  const before = elevationsAndDistance[beforeIndex];
  const after = elevationsAndDistance[beforeIndex + 1];
  const dx = after.x - before.x;

  if (dx === 0) {
    return before.y;
  }

  const ratio = (distance - before.x) / dx;
  return before.y + ratio * (after.y - before.y);
}

/**
 * Finds the interpolated [lng, lat] coordinate at a given distance along a
 * LineString using precomputed cumulative geometryPoints.
 */
export function interpolateLngLatAtDistance(
  coordinates: readonly GeoJSON.Position[],
  geometryPoints: readonly DistanceElevationPoint[],
  distance: number,
): [number, number] | null {
  if (coordinates.length === 0 || geometryPoints.length === 0) {
    return null;
  }

  if (coordinates.length === 1 || distance <= geometryPoints[0].x) {
    return [coordinates[0][0], coordinates[0][1]];
  }

  const beforeIndex = findSegmentIndex(geometryPoints, distance);
  if (beforeIndex >= coordinates.length - 1) {
    const last = coordinates[coordinates.length - 1];
    return [last[0], last[1]];
  }

  const beforeDist = geometryPoints[beforeIndex].x;
  const afterDist = geometryPoints[beforeIndex + 1].x;
  const segmentDist = afterDist - beforeDist;
  const ratio = segmentDist === 0 ? 0 : (distance - beforeDist) / segmentDist;

  const beforeCoord = coordinates[beforeIndex];
  const afterCoord = coordinates[beforeIndex + 1];
  return [
    beforeCoord[0] + ratio * (afterCoord[0] - beforeCoord[0]),
    beforeCoord[1] + ratio * (afterCoord[1] - beforeCoord[1]),
  ];
}
