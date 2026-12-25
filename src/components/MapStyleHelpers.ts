import type * as maplibregl from "maplibre-gl";
import type { MapStyleOverlay } from "../MapStyle";
import type { Track } from "../utils/TrackParser";
import type { MapFilterRules, ObjectFilterRules } from "./MapFilterRules";
import type { UnitSystem } from "./utils/UnitHelpers";

export interface BaseLayerMetadata {
  id: string;
  sourceLayer?: string;
  filter?: maplibregl.FilterSpecification;
  defaultVisibility: "visible" | "none";
}

export interface LayerVisibilityOptions {
  unitSystem: UnitSystem;
  terrainEnabled: boolean;
  slopeOverlay: MapStyleOverlay | null;
}

export interface LayerFilterUpdate {
  filter: maplibregl.FilterSpecification | null;
  visibility: "visible" | "none";
}

export interface TrackDiff {
  removedIds: string[];
  addedOrUpdated: Track[];
}

export function extractBaseLayerMetadata(
  layers: maplibregl.LayerSpecification[],
): BaseLayerMetadata[] {
  return layers.map((layer) => {
    const sourceLayer =
      "source-layer" in layer ? layer["source-layer"] : undefined;
    const filter = "filter" in layer ? layer.filter : undefined;
    const visibility =
      layer.layout &&
      "visibility" in layer.layout &&
      (layer.layout.visibility === "none" ||
        layer.layout.visibility === "visible")
        ? layer.layout.visibility
        : "visible";

    return {
      id: layer.id,
      sourceLayer,
      filter,
      defaultVisibility: visibility,
    };
  });
}

export function getHillshadeVisibility(
  slopeOverlay: MapStyleOverlay | null,
): "visible" | "none" {
  return slopeOverlay !== null && slopeOverlay !== "avalancheSlopeClasses"
    ? "none"
    : "visible";
}

export function getBaseLayerVisibility(
  layerId: string,
  options: LayerVisibilityOptions,
): "visible" | "none" | null {
  if (layerId.endsWith("-metric")) {
    return options.unitSystem === "metric" ? "visible" : "none";
  }
  if (layerId.endsWith("-imperial")) {
    return options.unitSystem === "imperial" ? "visible" : "none";
  }
  if (layerId === "building-3d") {
    return options.terrainEnabled ? "visible" : "none";
  }
  if (layerId === "building-top") {
    return options.terrainEnabled ? "none" : "visible";
  }
  if (layerId === "hillshade") {
    return getHillshadeVisibility(options.slopeOverlay);
  }
  return null;
}

export function isFilterableLayer(meta: BaseLayerMetadata): boolean {
  return (
    meta.id === "selected-run" ||
    meta.id === "selected-lift" ||
    meta.sourceLayer === "skiareas" ||
    meta.sourceLayer === "runs" ||
    meta.sourceLayer === "lifts"
  );
}

export function getLayerFilterRule(
  meta: BaseLayerMetadata,
  filterRules: MapFilterRules,
): { filterRule: ObjectFilterRules; mergeExistingFilter: boolean } {
  if (meta.id === "selected-run" || meta.id === "selected-lift") {
    return {
      filterRule: filterRules.selected,
      mergeExistingFilter: false,
    };
  }
  if (meta.sourceLayer === "skiareas") {
    return {
      filterRule: filterRules.skiAreas,
      mergeExistingFilter: true,
    };
  }
  if (meta.sourceLayer === "runs") {
    return {
      filterRule: filterRules.runs,
      mergeExistingFilter: true,
    };
  }
  if (meta.sourceLayer === "lifts") {
    return {
      filterRule: filterRules.lifts,
      mergeExistingFilter: true,
    };
  }
  return {
    filterRule: null,
    mergeExistingFilter: true,
  };
}

export function computeLayerFilterUpdate(
  meta: BaseLayerMetadata,
  filterRules: MapFilterRules,
  visibilityOptions: LayerVisibilityOptions,
): LayerFilterUpdate {
  const { filterRule, mergeExistingFilter } = getLayerFilterRule(
    meta,
    filterRules,
  );
  const baseVisibility =
    getBaseLayerVisibility(meta.id, visibilityOptions) ??
    meta.defaultVisibility;

  if (filterRule === "hidden") {
    return {
      filter: meta.filter ?? null,
      visibility: "none",
    };
  }

  if (filterRule && Array.isArray(filterRule)) {
    const mergedFilter: maplibregl.FilterSpecification =
      meta.filter && mergeExistingFilter
        ? (["all", meta.filter, filterRule] as maplibregl.FilterSpecification)
        : filterRule;
    return {
      filter: mergedFilter,
      visibility: baseVisibility,
    };
  }

  return {
    filter: meta.filter ?? null,
    visibility: baseVisibility,
  };
}

export function diffTracks(
  activeTrackIds: ReadonlySet<string>,
  nextTracks: readonly Track[],
): TrackDiff {
  const nextIds = new Set(nextTracks.map((track) => track.id));
  const removedIds: string[] = [];
  for (const id of activeTrackIds) {
    if (!nextIds.has(id)) {
      removedIds.push(id);
    }
  }
  return {
    removedIds,
    addedOrUpdated: [...nextTracks],
  };
}

export function createTrackGeoJSON(track: Track): GeoJSON.Feature {
  return {
    type: "Feature",
    properties: {
      name: track.name,
      color: track.color,
    },
    geometry: {
      type: "LineString",
      coordinates: track.coordinates,
    },
  };
}

export function createTrackOutlineLayer(
  trackId: string,
  sourceId: string,
): maplibregl.LineLayerSpecification {
  return {
    id: `track-line-outline-${trackId}`,
    type: "line",
    source: sourceId,
    paint: {
      "line-color": "#ffffff",
      "line-width": 6,
      "line-opacity": 0.9,
    },
    layout: {
      "line-join": "round",
      "line-cap": "round",
    },
  };
}

export function createTrackLineLayer(
  trackId: string,
  sourceId: string,
  color: string,
): maplibregl.LineLayerSpecification {
  return {
    id: `track-line-${trackId}`,
    type: "line",
    source: sourceId,
    paint: {
      "line-color": color,
      "line-width": 3,
      "line-opacity": 1,
    },
    layout: {
      "line-join": "round",
      "line-cap": "round",
    },
  };
}

export function getSlopeOverlaySourceId(overlay: MapStyleOverlay): string {
  return `slope-terrain-${overlay}`;
}

export function getSlopeOverlayTileUrl(
  overlay: MapStyleOverlay,
  sharedDemProtocolUrl: string,
  sunExposureDate?: Date,
): string {
  let tileUrl = `slope-terrain://${overlay}`;
  if (overlay === "sunExposure" && sunExposureDate) {
    const dayOfYear =
      Math.floor(
        (sunExposureDate.getTime() -
          new Date(sunExposureDate.getFullYear(), 0, 1).getTime()) /
          (1000 * 60 * 60 * 24),
      ) + 1;
    tileUrl += `/${dayOfYear}`;
  }
  tileUrl += `/${sharedDemProtocolUrl}`;
  return tileUrl;
}

export function getSlopeOverlayBeforeId(
  layers: ReadonlyArray<{ id: string }>,
): string | undefined {
  const baseIndex = layers.findIndex(
    (layer) => layer.id === "park" || layer.id === "satellite",
  );
  return baseIndex >= 0 && baseIndex + 1 < layers.length
    ? layers[baseIndex + 1].id
    : undefined;
}

export function getContourBeforeId(
  layers: ReadonlyArray<{ id: string }>,
): string | undefined {
  const labelsIndex = layers.findIndex(
    (layer) => layer.id === "contour-labels",
  );
  if (labelsIndex >= 0) {
    return labelsIndex + 1 < layers.length
      ? layers[labelsIndex + 1].id
      : undefined;
  }
  const linesIndex = layers.findIndex((layer) => layer.id === "contour-lines");
  if (linesIndex >= 0) {
    return linesIndex + 1 < layers.length
      ? layers[linesIndex + 1].id
      : undefined;
  }
  return undefined;
}
