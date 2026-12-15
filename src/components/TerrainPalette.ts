import type { LayerSpecification, Map as MapLibreMap } from "maplibre-gl";

// Ski geometry, labels and icons carry their own color semantics.
const skiSourceLayers = new Set(["runs", "lifts", "spots", "skiareas"]);

function darkTerrain(layer: LayerSpecification): LayerSpecification {
  if (
    "source-layer" in layer &&
    skiSourceLayers.has(layer["source-layer"] ?? "")
  ) {
    return layer;
  }

  const { id } = layer;
  switch (layer.type) {
    case "background":
      return {
        ...layer,
        paint: { ...layer.paint, "background-color": "#304660" },
      };
    case "raster":
      if (id === "earth_background")
        return {
          ...layer,
          paint: {
            ...layer.paint,
            "raster-brightness-max": 0.45,
            "raster-saturation": -0.35,
          },
        };
      break;
    case "hillshade":
      if (id === "hillshade")
        return {
          ...layer,
          paint: {
            ...layer.paint,
            "hillshade-shadow-color": "#061325",
            "hillshade-accent-color": "#101f35",
            "hillshade-highlight-color": "#8ba9c4",
          },
        };
      break;
    case "fill": {
      let color;
      if (id.startsWith("water")) color = "#10365a";
      else if (id.includes("glacier") || id.includes("ice-shelf"))
        color = "#55718d";
      else if (id === "landcover-wood") color = "#193e44";
      else if (id === "park" || id.startsWith("landcover-grass"))
        color = "#2a4c51";
      else if (id.startsWith("building")) color = "#556881";
      else if (/^(landuse|landcover|aeroway|road|highway|outside)/.test(id))
        color = "#253850";
      if (color) {
        const paint = { ...layer.paint, "fill-color": color };
        if (id === "building-top") paint["fill-outline-color"] = "#637890";
        if (id === "highway-area") paint["fill-outline-color"] = "#3d536e";
        return { ...layer, paint };
      }
      break;
    }
    case "fill-extrusion":
      if (id === "building-3d")
        return {
          ...layer,
          paint: { ...layer.paint, "fill-extrusion-color": "#536783" },
        };
      break;
    case "line": {
      let color;
      if (id === "contour-lines") color = "rgba(198,224,255,0.21)";
      else if (id.startsWith("waterway") || id === "ferry") color = "#427fab";
      else if (id === "cablecar" || id === "cablecar-dash") color = "#637890";
      else if (
        /^(highway|road|bridge|tunnel|aeroway|railway|boundary|terrain-cliff)/.test(
          id,
        )
      )
        color = id.endsWith("-casing") ? "#213045" : "#637890";
      if (color)
        return { ...layer, paint: { ...layer.paint, "line-color": color } };
      break;
    }
    case "symbol":
      if (layer.layout?.["text-field"] && !id.includes("shield")) {
        const color = id === "contour-labels" ? "#b2cbe0" : "#f0f6ff";
        return {
          ...layer,
          paint: {
            ...layer.paint,
            "text-color": color,
            "text-halo-color": "#0f223b",
          },
        };
      }
  }
  return layer;
}

type PaintArgs = Parameters<MapLibreMap["setPaintProperty"]>;

// Capture the original values, including expressions and omitted defaults,
// on every style change. Appearance switches need no style or tile requests.
export class TerrainPalette {
  private changes: {
    id: string;
    property: PaintArgs[1];
    day: PaintArgs[2];
    night: PaintArgs[2];
  }[] = [];

  prepare(layers: LayerSpecification[], dark: boolean) {
    this.changes = [];
    return layers.map((layer) => {
      const night = darkTerrain(layer);
      if (night === layer) return layer;

      // MapLibre caches draped tiles on the first frame of a paint change.
      // Finish palette transitions in that frame, even with a stationary camera.
      const instant: Record<string, { duration: number; delay: number }> = {};
      const dayPaint: Record<string, unknown> = layer.paint ?? {};
      for (const [property, value] of Object.entries(night.paint ?? {})) {
        if (dayPaint[property] !== value) {
          instant[property + "-transition"] = { duration: 0, delay: 0 };
          this.changes.push({
            id: layer.id,
            property: property as PaintArgs[1],
            day: (dayPaint[property] ?? null) as PaintArgs[2],
            night: value as PaintArgs[2],
          });
        }
      }
      return {
        ...layer,
        paint: { ...(dark ? night : layer).paint, ...instant },
      } as LayerSpecification;
    });
  }

  update(
    map: Pick<MapLibreMap, "getLayer" | "setPaintProperty">,
    dark: boolean,
  ) {
    for (const change of this.changes) {
      if (map.getLayer(change.id))
        map.setPaintProperty(
          change.id,
          change.property,
          dark ? change.night : change.day,
        );
    }
  }
}
