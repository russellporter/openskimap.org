import turfLineSliceAlong from "@turf/line-slice-along";
import * as maplibregl from "maplibre-gl";
import { useEffect, useRef } from "react";
import {
  removeComparisonLines,
  watchComparisonLines,
} from "./ComparisonMapLayers";
import type { ComparedRun } from "./RunSelection";

interface ComparisonLinesProps {
  map: maplibregl.Map;
  runs: ComparedRun[];
  positions: (number | null)[] | null;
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
      removeComparisonLines(map);
      for (const marker of runMarkers.values()) marker.remove();
      runMarkers.clear();
    };
  }, [map]);

  useEffect(() => watchComparisonLines(map, runs), [map, runs]);

  useEffect(() => {
    const visible = new Set<string>();
    runs.forEach((run, index) => {
      const position = positions?.[index];
      if (position == null) return;

      const coordinates = run.geometry.coordinates;
      let coordinate = coordinates[0];
      if (position >= run.distance) {
        coordinate = coordinates[coordinates.length - 1];
      } else if (position > 0) {
        const slicedCoordinates = turfLineSliceAlong(
          run.geometry,
          0,
          position,
          {
            units: "meters",
          },
        ).geometry.coordinates;
        coordinate = slicedCoordinates[slicedCoordinates.length - 1];
      }
      const [lng, lat] = coordinate;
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
