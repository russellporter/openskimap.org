import type { GeoJSONSource, Map } from "maplibre-gl";
import type { ComparedRun } from "./RunSelection";

const SOURCE_ID = "run-comparison-source";
const HALO_LAYER_ID = "run-comparison-halo";
export const COMPARISON_LINE_LAYER_ID = "run-comparison-line-tappable";
const lineLayout = { "line-join": "round", "line-cap": "round" } as const;

export function removeComparisonLines(map: Map) {
  for (const layerId of [COMPARISON_LINE_LAYER_ID, HALO_LAYER_ID]) {
    if (map.getLayer(layerId)) map.removeLayer(layerId);
  }
  if (map.getSource(SOURCE_ID)) map.removeSource(SOURCE_ID);
}

export function watchComparisonLines(map: Map, runs: ComparedRun[]) {
  if (runs.length === 0) {
    removeComparisonLines(map);
    return;
  }

  const data: GeoJSON.FeatureCollection<GeoJSON.LineString> = {
    type: "FeatureCollection",
    features: runs.map(({ id, color, geometry }) => ({
      type: "Feature",
      id,
      properties: { id, color },
      geometry,
    })),
  };

  const updateLines = () => {
    const source = map.getSource<GeoJSONSource>(SOURCE_ID);
    if (source) {
      source.setData(data);
    } else {
      map.addSource(SOURCE_ID, { type: "geojson", data });
    }

    const line = map.getLayer(COMPARISON_LINE_LAYER_ID);
    if (!map.getLayer(HALO_LAYER_ID)) {
      map.addLayer(
        {
          id: HALO_LAYER_ID,
          type: "line",
          source: SOURCE_ID,
          layout: lineLayout,
          paint: { "line-color": "#fff", "line-width": 7 },
        },
        line?.id,
      );
    }
    if (!line) {
      map.addLayer({
        id: COMPARISON_LINE_LAYER_ID,
        type: "line",
        source: SOURCE_ID,
        layout: lineLayout,
        paint: { "line-color": ["get", "color"], "line-width": 4 },
      });
    }
  };

  // A style diff can remove the overlay. Restore it once the map settles.
  const restoreMissingLines = () => {
    if (
      !map.getSource(SOURCE_ID) ||
      !map.getLayer(HALO_LAYER_ID) ||
      !map.getLayer(COMPARISON_LINE_LAYER_ID)
    ) {
      updateLines();
    }
  };

  map.on("style.load", updateLines);
  map.on("idle", restoreMissingLines);
  if (map.getStyle()) updateLines();
  return () => {
    map.off("style.load", updateLines);
    map.off("idle", restoreMissingLines);
  };
}
