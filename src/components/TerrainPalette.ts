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

// Ski tour and other runs are dashed lines with no casing, unlike downhill and
// nordic runs. Their blue, black and grey dashes disappear into a dark basemap,
// so the dark appearance draws a white outline under each dash.
const uncasedRuns = new Set(["skitour-runs", "other-runs"]);
const outlineScale = 2;

function scaled(value: unknown, factor: number): unknown {
  if (typeof value === "number") return value * factor;
  if (!Array.isArray(value) || value[0] !== "interpolate") return null;
  const stops = value.slice(3);
  if (stops.some((stop) => typeof stop !== "number")) return null;
  return [
    ...value.slice(0, 3),
    ...stops.map((stop, index) => (index % 2 ? stop * factor : stop)),
  ];
}

// Dash lengths are multiples of the line width, so a line twice as wide needs
// half the multiples to keep its dashes under the ones it outlines.
function runOutline(layer: LayerSpecification): LayerSpecification | null {
  if (layer.type !== "line" || !uncasedRuns.has(layer.id)) return null;
  const width = scaled(layer.paint?.["line-width"], outlineScale);
  const dashes = layer.paint?.["line-dasharray"];
  if (width === null || !Array.isArray(dashes)) return null;
  if (dashes.some((dash) => typeof dash !== "number")) return null;
  return {
    ...layer,
    id: layer.id + "-outline",
    paint: {
      ...layer.paint,
      "line-color": "hsl(0, 0%, 100%)",
      "line-opacity": 0.85,
      "line-width": width,
      "line-dasharray": dashes.map((dash) => (dash as number) / outlineScale),
    },
  } as LayerSpecification;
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
  private outlines: { layer: LayerSpecification; before: string }[] = [];

  prepare(layers: LayerSpecification[], dark: boolean) {
    this.changes = [];
    this.outlines = [];
    return layers.flatMap((layer) => {
      const outline = runOutline(layer);
      if (outline) {
        this.outlines.push({ layer: outline, before: layer.id });
        return dark ? [outline, layer] : layer;
      }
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
    map: Pick<
      MapLibreMap,
      "getLayer" | "setPaintProperty" | "addLayer" | "removeLayer"
    >,
    dark: boolean,
  ) {
    for (const { layer, before } of this.outlines) {
      const shown = Boolean(map.getLayer(layer.id));
      if (dark && !shown && map.getLayer(before)) map.addLayer(layer, before);
      if (!dark && shown) map.removeLayer(layer.id);
    }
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
