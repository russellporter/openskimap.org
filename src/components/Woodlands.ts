import { MercatorCoordinate, type Map as SkiMap } from "maplibre-gl";
import type { WoodlandInput } from "./utils/WoodlandSamples";
import { WoodlandLayer, woodlandMinZoom } from "./WoodlandLayer";

// Use the same loaded vector tiles as the terrain style's landcover-wood fill.
// A missing layer (e.g. satellite) must never cause a new tile request.
function visibleWoodland(map: SkiMap): WoodlandInput | undefined {
  const runs = map.querySourceFeatures("openskimap", {
    sourceLayer: "runs",
    filter: ["has", "downhill"],
  });
  const lifts = map.querySourceFeatures("openskimap", { sourceLayer: "lifts" });
  if (!runs.length && !lifts.length) return;
  const woods = map.querySourceFeatures("openmaptiles", {
    sourceLayer: "landcover",
    filter: ["==", ["get", "class"], "wood"],
  });
  if (!woods.length) return;
  const clearings = [
    ...runs.filter(
      ({ geometry, properties }) =>
        !properties.gladed || geometry.type.endsWith("LineString"),
    ),
    ...lifts,
    ...map.querySourceFeatures("openmaptiles", { sourceLayer: "water" }),
    ...map.querySourceFeatures("openmaptiles", { sourceLayer: "building" }),
  ];
  const center = map.getCenter();
  const metersPerPixel =
    1 /
    (512 *
      2 ** map.getZoom() *
      MercatorCoordinate.fromLngLat(center).meterInMercatorCoordinateUnits());
  // Bound sampling even on a wide screen with a long view to the horizon.
  const radius = Math.min(
    1700,
    Math.max(
      350,
      Math.ceil(
        metersPerPixel *
          Math.max(map.getCanvas().clientWidth, map.getCanvas().clientHeight) *
          1.6,
      ),
    ),
  );
  return {
    center: center.toArray(),
    radius,
    woods: woods.map((f) => f.geometry),
    clearings: clearings.map((f) => f.geometry),
  };
}

export function attachWoodlands(map: SkiMap) {
  const layer = new WoodlandLayer();
  let worker: Worker | undefined;
  let dirty = true;
  let failed = false;

  function stop() {
    worker?.terminate();
    worker = undefined;
    if (map.getLayer(layer.id)) map.removeLayer(layer.id);
  }
  function enabled() {
    return (
      !failed &&
      map.getZoom() >= woodlandMinZoom &&
      map.getPitch() > 0 &&
      map.getTerrain() &&
      map.getLayer("landcover-wood") &&
      map.getSource("openmaptiles") &&
      map.getSource("openskimap")
    );
  }

  function disable() {
    failed = true;
    stop();
  }
  function invalidate() {
    dirty = true;
    if (!enabled()) stop();
  }

  // Query after the visible tiles settle. Ignore completions from an old
  // viewport and keep the last set visible while panning short distances.
  map.on("moveend", invalidate);
  map.on("style.load", invalidate);
  map.on("terrain", invalidate);
  map.on("sourcedata", ({ sourceId, tile }) => {
    if (tile && (sourceId === "openmaptiles" || sourceId === "openskimap"))
      dirty = true;
  });
  map.on("remove", () => {
    worker?.terminate();
    worker = undefined;
  });
  map.on("idle", () => {
    if (!enabled()) {
      stop();
      return;
    }
    if (!dirty) return;
    dirty = false;
    const input = visibleWoodland(map);
    if (!input) {
      stop();
      return;
    }
    if (!map.getLayer(layer.id)) {
      const before = map.getStyle().layers.find((l) => l.type === "symbol");
      map.addLayer(layer, before?.id);
      if (!layer.supported) {
        disable();
        return;
      }
    }
    worker?.terminate();
    const { center, radius } = input;
    let request: Worker;
    try {
      request = new Worker(new URL("./WoodlandWorker.ts", import.meta.url), {
        type: "module",
      });
    } catch {
      // A content security policy may prohibit workers in embedded maps.
      disable();
      return;
    }
    worker = request;
    request.onmessage = ({ data }: MessageEvent<Float32Array>) => {
      if (request !== worker) return;
      request.terminate();
      worker = undefined;
      if (!dirty && enabled()) layer.setTrees(center, radius, data);
    };
    request.onerror = () => {
      if (request !== worker) return;
      disable();
    };
    request.postMessage(input);
  });
}
