import turfLineSliceAlong from "@turf/line-slice-along";
import * as maplibregl from "maplibre-gl";
import { useEffect, useRef } from "react";
import type { ComparedRun } from "./RunComparison";

const SOURCE_ID = "run-comparison-source";
const HALO_LAYER_ID = "run-comparison-halo";
const LINE_LAYER_ID = "run-comparison-line";
const lineLayout = { "line-join": "round", "line-cap": "round" } as const;

interface ComparisonLinesProps {
  map: maplibregl.Map;
  runs: ComparedRun[];
  positions: (number | null)[] | null;
}

function removeLines(map: maplibregl.Map) {
  for (const layerId of [LINE_LAYER_ID, HALO_LAYER_ID]) {
    if (map.getLayer(layerId)) map.removeLayer(layerId);
  }
  if (map.getSource(SOURCE_ID)) map.removeSource(SOURCE_ID);
}

export default function ComparisonLines({
  map,
  runs,
  positions,
}: ComparisonLinesProps) {
  const markers = useRef(new Map<string, maplibregl.Marker>());

  useEffect(() => {
    const runMarkers = markers.current;
    return () => {
      removeLines(map);
      for (const marker of runMarkers.values()) marker.remove();
      runMarkers.clear();
    };
  }, [map]);

  useEffect(() => {
    const data: GeoJSON.FeatureCollection<GeoJSON.LineString> = {
      type: "FeatureCollection",
      features: runs.map(({ id, color, geometry }) => ({
        type: "Feature",
        id,
        properties: { color },
        geometry,
      })),
    };

    const updateLines = () => {
      if (runs.length === 0) {
        removeLines(map);
        return;
      }

      const source = map.getSource<maplibregl.GeoJSONSource>(SOURCE_ID);
      if (source) {
        source.setData(data);
      } else {
        map.addSource(SOURCE_ID, { type: "geojson", data });
      }

      if (!map.getLayer(HALO_LAYER_ID)) {
        map.addLayer({
          id: HALO_LAYER_ID,
          type: "line",
          source: SOURCE_ID,
          layout: lineLayout,
          paint: { "line-color": "#fff", "line-width": 7 },
        });
      }
      if (!map.getLayer(LINE_LAYER_ID)) {
        map.addLayer({
          id: LINE_LAYER_ID,
          type: "line",
          source: SOURCE_ID,
          layout: lineLayout,
          paint: { "line-color": ["get", "color"], "line-width": 4 },
        });
      }
    };

    map.on("style.load", updateLines);
    if (map.getStyle()) updateLines();
    return () => {
      map.off("style.load", updateLines);
    };
  }, [map, runs]);

  useEffect(() => {
    const visible = new Set<string>();
    runs.forEach((run, index) => {
      const position = positions?.[index];
      if (position == null) return;

      const coordinates =
        position <= 0
          ? run.geometry.coordinates
          : turfLineSliceAlong(run.geometry, 0, position, { units: "meters" })
              .geometry.coordinates;
      const [lng, lat] =
        coordinates[position <= 0 ? 0 : coordinates.length - 1];
      visible.add(run.id);

      let marker = markers.current.get(run.id);
      if (marker) {
        marker.setLngLat([lng, lat]);
      } else {
        const element = document.createElement("div");
        element.setAttribute("aria-hidden", "true");
        Object.assign(element.style, {
          width: "12px",
          height: "12px",
          border: "2px solid white",
          borderRadius: "50%",
          pointerEvents: "none",
        });
        marker = new maplibregl.Marker({ element })
          .setLngLat([lng, lat])
          .addTo(map);
        markers.current.set(run.id, marker);
      }
      marker.getElement().style.backgroundColor = run.color;
    });

    for (const [id, marker] of markers.current) {
      if (!visible.has(id)) {
        marker.remove();
        markers.current.delete(id);
      }
    }
  }, [map, positions, runs]);

  return null;
}
