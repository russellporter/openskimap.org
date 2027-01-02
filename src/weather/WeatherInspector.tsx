import * as maplibregl from "maplibre-gl";
import * as React from "react";
import {
  byteAt,
  ensureValueCacheBudget,
  Manifest,
  Station,
  LayerClass,
  LayerSpec,
  valueOf,
} from "./data";
import "./WeatherInspector.css";

export interface WeatherInspectorSelection {
  lng: number;
  lat: number;
  station?: Station;
}

export interface WeatherInspectorProps {
  map: maplibregl.Map;
  playing: boolean;
  elevationAt: (lng: number, lat: number) => Promise<number | undefined>;
  run: string;
  manifest: Manifest;
  frame: number;
  layer: string;
  selection: WeatherInspectorSelection | null;
  onClose: () => void;
  onFrame: (index: number) => void;
  onHover: (byte: number | null) => void;
}

interface TooltipState {
  x: number;
  y: number;
  text: string;
  swatch: string | null;
}

interface ChartSpec {
  id: string;
  title: string;
  layers: string[];
  kind: "line" | "bars";
}

const CHART_SPECS: ChartSpec[] = [
  { id: "depth", title: "Snow depth", layers: ["depth_cm"], kind: "line" },
  {
    id: "hn24",
    title: "New snow (24 h)",
    layers: ["hn24_cm"],
    kind: "bars",
  },
  {
    id: "wind",
    title: "Wind (gusts dashed)",
    layers: ["wind_kmh", "gust_kmh"],
    kind: "line",
  },
  {
    id: "freezing",
    title: "Freezing level",
    layers: ["freezing_m"],
    kind: "line",
  },
];

const CHART_W = 264;
const CHART_H = 40;
const CHART_PAD_X = 3;
export const CHART_TILE_CONCURRENCY = 12;

export interface ChartTileTask {
  layer: string;
  frameIndex: number;
}

export function buildChartTileTasks(
  manifest: Manifest,
  activeFrameIndex: number,
): {
  tasks: ChartTileTask[];
  neededLayers: string[];
  chartRequiredLayers: Map<string, string[]>;
} {
  const frames = manifest.frames;
  const chartRequiredLayers = new Map<string, string[]>();
  const neededLayers: string[] = [];
  const seenLayers = new Set<string>();

  for (const chart of CHART_SPECS) {
    const required = chart.layers.filter((k) =>
      Boolean(getLayerSpec(manifest, k)),
    );
    if (required.length === 0) continue;
    chartRequiredLayers.set(chart.id, required);
    for (const k of required) {
      if (!seenLayers.has(k)) {
        seenLayers.add(k);
        neededLayers.push(k);
      }
    }
  }

  const tasks: ChartTileTask[] = [];
  if (frames.length === 0 || neededLayers.length === 0) {
    return { tasks, neededLayers, chartRequiredLayers };
  }

  const clampedActive = Math.min(
    Math.max(activeFrameIndex, 0),
    frames.length - 1,
  );

  // Schedule active frame first across layers in priority order (depth_cm, hn24_cm, then wind/gust/freezing).
  const activeFrame = frames[clampedActive];
  for (const layer of neededLayers) {
    if (!activeFrame.missing?.includes(layer)) {
      tasks.push({ layer, frameIndex: clampedActive });
    }
  }

  // Schedule remaining frames per layer in priority order so primary charts complete and render first.
  for (const layer of neededLayers) {
    for (let i = 0; i < frames.length; i++) {
      if (i === clampedActive) continue;
      if (!frames[i].missing?.includes(layer)) {
        tasks.push({ layer, frameIndex: i });
      }
    }
  }

  return { tasks, neededLayers, chartRequiredLayers };
}

export interface LoadChartSeriesPoolOptions {
  run: string;
  manifest: Manifest;
  lng: number;
  lat: number;
  activeFrameIndex: number;
  concurrency?: number;
  fetchByte?: typeof byteAt;
  isCancelled: () => boolean;
  onChartReady: (
    chartId: string,
    series: Record<string, Array<number | null>>,
  ) => void;
}

export async function loadChartSeriesPool({
  run,
  manifest,
  lng,
  lat,
  activeFrameIndex,
  concurrency = CHART_TILE_CONCURRENCY,
  fetchByte = byteAt,
  isCancelled,
  onChartReady,
}: LoadChartSeriesPoolOptions): Promise<void> {
  const frames = manifest.frames;
  const { tasks, neededLayers, chartRequiredLayers } = buildChartTileTasks(
    manifest,
    activeFrameIndex,
  );
  if (neededLayers.length === 0) return;

  ensureValueCacheBudget(manifest, neededLayers.length);

  const seriesByLayer = new Map<string, Array<number | null>>();
  const remainingByLayer = new Map<string, number>();
  for (const layer of neededLayers) {
    seriesByLayer.set(
      layer,
      new Array<number | null>(frames.length).fill(null),
    );
    remainingByLayer.set(layer, 0);
  }
  for (const task of tasks) {
    remainingByLayer.set(
      task.layer,
      (remainingByLayer.get(task.layer) ?? 0) + 1,
    );
  }

  const emittedCharts = new Set<string>();
  const flushReadyCharts = () => {
    if (isCancelled()) return;
    for (const [chartId, required] of chartRequiredLayers) {
      if (emittedCharts.has(chartId)) continue;
      if (required.every((k) => (remainingByLayer.get(k) ?? 0) === 0)) {
        emittedCharts.add(chartId);
        const readySeries: Record<string, Array<number | null>> = {};
        for (const k of required) {
          readySeries[k] = seriesByLayer.get(k) ?? [];
        }
        onChartReady(chartId, readySeries);
      }
    }
  };

  // Emit any chart whose frames are all marked missing right away.
  flushReadyCharts();
  if (tasks.length === 0 || isCancelled()) return;

  let cursor = 0;
  const workerCount = Math.min(Math.max(1, concurrency), tasks.length);

  const worker = async () => {
    while (!isCancelled() && cursor < tasks.length) {
      const task = tasks[cursor++];
      const frame = frames[task.frameIndex];
      let b: number | null = null;
      try {
        b = await fetchByte(run, manifest, frame.key, task.layer, lng, lat);
      } catch {
        b = null;
      }
      if (isCancelled()) return;
      const values = seriesByLayer.get(task.layer);
      if (values) {
        values[task.frameIndex] = b ? valueOf(manifest, task.layer, b) : null;
      }
      const nextRemaining = (remainingByLayer.get(task.layer) ?? 1) - 1;
      remainingByLayer.set(task.layer, nextRemaining);
      if (nextRemaining === 0) {
        flushReadyCharts();
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
}

function getNowFrame(manifest: Manifest): number {
  const maxIdx = Math.max(manifest.frames.length - 1, 0);
  const raw = manifest.now ?? maxIdx;
  return Math.min(Math.max(raw, 0), maxIdx);
}

function formatTime(
  time: string,
  manifest: Manifest,
  fields: Intl.DateTimeFormatOptions,
): string {
  const date = new Date(time);
  try {
    return date.toLocaleString(navigator.language, {
      timeZone: manifest.timezone || undefined,
      ...fields,
    });
  } catch {
    return date.toLocaleString(undefined, fields);
  }
}

function formatSpan(hours: number): string {
  const abs = Math.abs(hours);
  return abs < 96 ? `${abs} h` : `${Math.round(abs / 24)} d`;
}

function getFrameBadge(
  manifest: Manifest,
  frameIndex: number,
): { kind: "now" | "fc" | "ol" | "past"; text: string } {
  const frames = manifest.frames;
  const f = frames[frameIndex];
  const nowIdx = getNowFrame(manifest);
  const nowFrame = frames[nowIdx];
  if (!f || !nowFrame) {
    return { kind: "past", text: "" };
  }
  const h = Math.round(
    (Date.parse(f.time) - Date.parse(nowFrame.time)) / 3.6e6,
  );
  if (f.outlook) {
    return { kind: "ol", text: `Outlook +${Math.round(h / 24)} d` };
  }
  if (f.forecast) {
    return { kind: "fc", text: `Forecast +${formatSpan(h)}` };
  }
  if (frameIndex === nowIdx) {
    const isFresh = Date.now() - Date.parse(f.time) < 12 * 3.6e6;
    return { kind: "now", text: isFresh ? "Now" : "Latest" };
  }
  return { kind: "past", text: `${h < 0 ? "−" : "+"}${formatSpan(h)}` };
}

function getLayerSpec(
  manifest: Manifest,
  layerKey: string,
): LayerSpec | undefined {
  return manifest.layers[layerKey];
}

function getLayerClasses(
  manifest: Manifest,
  spec: LayerSpec | undefined,
): Record<string, LayerClass> {
  return spec?.classes ?? manifest.classes ?? {};
}

function isTransparentHex(colour: string): boolean {
  return /^#[0-9a-f]{6}00$/i.test(colour) || colour === "transparent";
}

function swatchColorForByte(
  manifest: Manifest,
  layerKey: string,
  byte: number | null,
): string | null {
  if (byte == null || byte === 0) return null;
  const spec = getLayerSpec(manifest, layerKey);
  if (!spec) return null;
  if (spec.kind === "classes") {
    const cls = getLayerClasses(manifest, spec)[String(byte)];
    if (!cls || isTransparentHex(cls.colour)) return null;
    return cls.colour;
  }
  if (spec.top && byte === 255) {
    return spec.top.colour;
  }
  return null;
}

function describeByte(
  manifest: Manifest,
  layerKey: string,
  byte: number | null,
): string {
  const spec = getLayerSpec(manifest, layerKey);
  if (!spec) return "–";
  if (byte == null || byte === 0) {
    return spec.only_snow ? "No snow" : "–";
  }
  if (spec.kind === "classes") {
    const cls = getLayerClasses(manifest, spec)[String(byte)];
    return cls ? cls.name : "–";
  }
  if (spec.top && byte === 255) {
    return spec.top.name;
  }
  const val = valueOf(manifest, layerKey, byte);
  if (!Number.isFinite(val)) return "–";
  const decimals = spec.unit === "°C" ? 1 : 0;
  const formatted = val.toFixed(decimals).replace("-", "−");
  const prefix = byte === 255 && spec.unit !== "°C" ? "≥ " : "";
  const unit = spec.unit ? ` ${spec.unit}` : "";
  return `${prefix}${formatted}${unit}`;
}

function formatCoords(lat: number, lng: number): string {
  return `${Math.abs(lat).toFixed(4)}° ${lat < 0 ? "S" : "N"}, ${Math.abs(
    lng,
  ).toFixed(4)}° ${lng < 0 ? "W" : "E"}`;
}

function formatCm(v: number | null | undefined): string {
  return v == null ? "–" : `${v.toFixed(1)} cm`;
}

function stationKey(s: Station): string {
  return String(s.id ?? s.name);
}

function chartX(frameIndex: number, frameCount: number): number {
  if (frameCount <= 1) return CHART_W / 2;
  return (
    CHART_PAD_X + (frameIndex * (CHART_W - 2 * CHART_PAD_X)) / (frameCount - 1)
  );
}

export function WeatherInspector({
  map,
  playing,
  elevationAt,
  run,
  manifest,
  frame,
  layer,
  selection,
  onClose,
  onFrame,
  onHover,
}: WeatherInspectorProps) {
  const frames = manifest.frames;
  const safeFrame = Math.min(
    Math.max(frame, 0),
    Math.max(frames.length - 1, 0),
  );
  const safeFrameRef = React.useRef(safeFrame);
  safeFrameRef.current = safeFrame;
  const currentFrame = frames[safeFrame];

  // Keep latest callbacks in refs to avoid re-binding map listeners on prop identity changes.
  const onHoverRef = React.useRef(onHover);
  onHoverRef.current = onHover;
  const onCloseRef = React.useRef(onClose);
  onCloseRef.current = onClose;

  // Hover tooltip state
  const [tooltip, setTooltip] = React.useState<TooltipState | null>(null);
  const tooltipRef = React.useRef<HTMLDivElement | null>(null);
  const hoverTokenRef = React.useRef(0);

  const [elevation, setElevation] = React.useState<number>();
  React.useEffect(() => {
    let stale = false;
    setElevation(undefined);
    if (selection && !selection.station) {
      elevationAt(selection.lng, selection.lat)
        .then((h) => {
          if (!stale) setElevation(h);
        })
        .catch(() => {
          /* The weather values are usable without a DEM tile. */
        });
    }
    return () => {
      stale = true;
    };
  }, [selection, elevationAt]);

  // Selected point layer values
  const [layerBytes, setLayerBytes] = React.useState<
    Record<string, number | null>
  >({});
  const [loadingValues, setLoadingValues] = React.useState(false);

  // Over-time charts state
  const [chartsOpen, setChartsOpen] = React.useState(false);
  const [chartLoading, setChartLoading] = React.useState(false);
  const [chartSeries, setChartSeries] = React.useState<
    Record<string, Array<number | null>>
  >({});

  // Reset charts collapsed when user selects a different point/run
  const selectionId = selection
    ? `${run}:${selection.lng.toFixed(5)},${selection.lat.toFixed(5)}:${
        selection.station ? stationKey(selection.station) : ""
      }`
    : null;

  React.useEffect(() => {
    setChartsOpen(false);
    setChartSeries({});
    setLayerBytes({});
  }, [selectionId]);

  // Escape key closes inspector
  React.useEffect(() => {
    if (!selection) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [selection]);

  // MapLibre marker synced with selection
  React.useEffect(() => {
    if (!selection) return;
    const el = document.createElement("div");
    el.className = selection.station
      ? "weather-inspector-pin weather-inspector-pin--station"
      : "weather-inspector-pin";
    const marker = new maplibregl.Marker({ element: el })
      .setLngLat([selection.lng, selection.lat])
      .addTo(map);
    return () => {
      marker.remove();
    };
  }, [map, selection?.lng, selection?.lat, Boolean(selection?.station)]);

  // Desktop hover tooltip + onHover callback
  React.useEffect(() => {
    const canHover =
      typeof window !== "undefined" &&
      window.matchMedia("(hover: hover) and (pointer: fine)").matches;
    if (!canHover || !currentFrame) {
      setTooltip(null);
      onHoverRef.current(null);
      return;
    }

    const clearHover = () => {
      hoverTokenRef.current += 1;
      setTooltip(null);
      onHoverRef.current(null);
    };

    const handleMove = (e: maplibregl.MapMouseEvent) => {
      if (currentFrame.missing?.includes(layer)) {
        clearHover();
        return;
      }
      const token = ++hoverTokenRef.current;
      const clientX =
        e.originalEvent?.clientX ??
        map.getCanvas().getBoundingClientRect().left + e.point.x;
      const clientY =
        e.originalEvent?.clientY ??
        map.getCanvas().getBoundingClientRect().top + e.point.y;

      byteAt(
        run,
        manifest,
        currentFrame.key,
        layer,
        e.lngLat.lng,
        e.lngLat.lat,
      ).then(
        (byte) => {
          if (token !== hoverTokenRef.current) return;
          if (byte === null) {
            setTooltip(null);
            onHoverRef.current(null);
            return;
          }
          onHoverRef.current(byte > 0 ? byte : null);
          setTooltip({
            x: clientX,
            y: clientY,
            text: describeByte(manifest, layer, byte),
            swatch: swatchColorForByte(manifest, layer, byte),
          });
        },
        () => {
          if (token === hoverTokenRef.current) {
            setTooltip(null);
            onHoverRef.current(null);
          }
        },
      );
    };

    map.on("mousemove", handleMove);
    map.on("mouseout", clearHover);
    map.on("dragstart", clearHover);

    return () => {
      map.off("mousemove", handleMove);
      map.off("mouseout", clearHover);
      map.off("dragstart", clearHover);
      clearHover();
    };
  }, [map, run, manifest, currentFrame?.key, layer]);

  // Load all layer values at the selected point for the current frame
  React.useEffect(() => {
    if (!selection || !currentFrame) {
      setLoadingValues(false);
      return;
    }
    let cancelled = false;
    setLoadingValues(true);

    const layerKeys = playing ? [layer] : Object.keys(manifest.layers);
    const missingSet = new Set(currentFrame.missing ?? []);

    Promise.all(
      layerKeys.map(async (k): Promise<[string, number | null]> => {
        if (missingSet.has(k)) return [k, null];
        try {
          const b = await byteAt(
            run,
            manifest,
            currentFrame.key,
            k,
            selection.lng,
            selection.lat,
          );
          return [k, b];
        } catch {
          return [k, null];
        }
      }),
    ).then((entries) => {
      if (cancelled) return;
      const next: Record<string, number | null> = {};
      for (const [k, b] of entries) {
        next[k] = b;
      }
      setLayerBytes(next);
      setLoadingValues(false);
    });

    return () => {
      cancelled = true;
    };
  }, [
    run,
    manifest,
    currentFrame?.key,
    selection?.lng,
    selection?.lat,
    playing,
    layer,
  ]);

  // Load over-time series across all frames using a bounded concurrent pool when expanded
  React.useEffect(() => {
    if (!chartsOpen || !selection) {
      setChartLoading(false);
      return;
    }
    let cancelled = false;
    setChartLoading(true);
    setChartSeries({});

    loadChartSeriesPool({
      run,
      manifest,
      lng: selection.lng,
      lat: selection.lat,
      activeFrameIndex: safeFrameRef.current,
      isCancelled: () => cancelled,
      onChartReady: (_chartId, readySeries) => {
        if (cancelled) return;
        setChartSeries((prev) => ({ ...prev, ...readySeries }));
      },
    }).then(() => {
      if (!cancelled) {
        setChartLoading(false);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [chartsOpen, run, manifest, selection?.lng, selection?.lat]);

  // Compute current station data for the active frame
  const activeStationMatch = React.useMemo(() => {
    if (!selection?.station) return null;
    const targetKey = stationKey(selection.station);
    const frameStation = (currentFrame?.stations ?? []).find(
      (s) => stationKey(s) === targetKey,
    );
    return {
      station: frameStation ?? selection.station,
      hasFrameData: frameStation != null,
    };
  }, [selection?.station, currentFrame]);

  // Measured snow depth series for station over-time overlay
  const stationMeasuredSeries = React.useMemo(() => {
    if (!selection?.station) return null;
    const targetKey = stationKey(selection.station);
    const series = frames.map((f) => {
      const match = (f.stations ?? []).find((s) => stationKey(s) === targetKey);
      return match?.measured_cm ?? null;
    });
    return series.some((v) => v != null) ? series : null;
  }, [selection?.station, frames]);

  // Scrubbing handler for over-time charts
  const scrubFromClientX = React.useCallback(
    (svgEl: SVGSVGElement, clientX: number) => {
      if (frames.length <= 1) return;
      const rect = svgEl.getBoundingClientRect();
      if (rect.width <= 0) return;
      const relX = ((clientX - rect.left) / rect.width) * CHART_W;
      const frac = (relX - CHART_PAD_X) / (CHART_W - 2 * CHART_PAD_X);
      const idx = Math.round(frac * (frames.length - 1));
      const clamped = Math.min(Math.max(idx, 0), frames.length - 1);
      onFrame(clamped);
    },
    [frames.length, onFrame],
  );

  const handleChartPointerDown = React.useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      const svg = e.currentTarget;
      svg.setPointerCapture(e.pointerId);
      scrubFromClientX(svg, e.clientX);
    },
    [scrubFromClientX],
  );

  const handleChartPointerMove = React.useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      if (
        !e.currentTarget.hasPointerCapture(e.pointerId) &&
        (e.buttons & 1) === 0
      )
        return;
      scrubFromClientX(e.currentTarget, e.clientX);
    },
    [scrubFromClientX],
  );

  // Tooltip clamped screen transform
  const tooltipStyle = React.useMemo<React.CSSProperties | undefined>(() => {
    if (!tooltip) return undefined;
    const estWidth = tooltipRef.current?.offsetWidth ?? 150;
    const estHeight = tooltipRef.current?.offsetHeight ?? 30;
    const x =
      tooltip.x + 16 + estWidth > window.innerWidth - 8
        ? Math.max(8, tooltip.x - 12 - estWidth)
        : tooltip.x + 16;
    const y =
      tooltip.y + 18 + estHeight > window.innerHeight - 8
        ? Math.max(8, tooltip.y - 12 - estHeight)
        : tooltip.y + 18;
    return {
      transform: `translate(${Math.round(x)}px, ${Math.round(y)}px)`,
    };
  }, [tooltip]);

  const badge = currentFrame ? getFrameBadge(manifest, safeFrame) : null;
  const formattedFrameTime = currentFrame
    ? formatTime(currentFrame.time, manifest, {
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "";

  const nowIdx = getNowFrame(manifest);
  const outlookIdx = frames.findIndex((f) => Boolean(f.outlook));
  const cursorX = chartX(safeFrame, frames.length);
  const availableCharts = CHART_SPECS.filter((c) =>
    Boolean(getLayerSpec(manifest, c.layers[0])),
  );

  return (
    <>
      {selection && currentFrame && (
        <aside
          className="weather-inspector"
          aria-label={
            activeStationMatch
              ? `Weather station ${activeStationMatch.station.name}`
              : "Snow conditions inspector"
          }
        >
          <div className="weather-inspector-header">
            <div className="weather-inspector-heading">
              <h3 className="weather-inspector-title">
                {activeStationMatch
                  ? activeStationMatch.station.name
                  : "Model estimate"}
              </h3>
              <div className="weather-inspector-meta">
                {activeStationMatch && (
                  <span>
                    {Math.round(activeStationMatch.station.elevation_m)} m ·
                  </span>
                )}
                {elevation !== undefined && (
                  <span>{elevation.toLocaleString()} m · </span>
                )}
                <span>{formattedFrameTime}</span>
                {badge && badge.text && (
                  <span
                    className={`weather-inspector-badge weather-inspector-badge--${badge.kind}`}
                  >
                    {badge.text}
                  </span>
                )}
              </div>
            </div>
            <button
              type="button"
              className="weather-inspector-close"
              onClick={onClose}
              aria-label="Close inspector"
              title="Close (Esc)"
            >
              ×
            </button>
          </div>

          <div className="weather-inspector-body">
            {activeStationMatch && (
              <div className="weather-inspector-station">
                <div className="weather-inspector-section-label">
                  Station snow depth
                </div>
                {activeStationMatch.hasFrameData ? (
                  (() => {
                    const st = activeStationMatch.station;
                    const measured = st.measured_cm;
                    const model = st.model_cm;
                    const diff =
                      measured != null && model != null
                        ? Math.round((model - measured) * 10) / 10
                        : null;
                    const barMax = Math.max(measured ?? 0, model ?? 0, 1);

                    return (
                      <>
                        <div className="weather-inspector-compare-bars">
                          <div className="weather-inspector-bar-row">
                            <span className="weather-inspector-bar-label">
                              Measured
                            </span>
                            <div className="weather-inspector-bar-track">
                              {measured != null && (
                                <div
                                  className="weather-inspector-bar-fill weather-inspector-bar-fill--measured"
                                  style={{
                                    width: `${Math.min(
                                      100,
                                      (measured / barMax) * 100,
                                    ).toFixed(1)}%`,
                                  }}
                                />
                              )}
                            </div>
                            <span className="weather-inspector-bar-val">
                              {formatCm(measured)}
                            </span>
                          </div>
                          <div className="weather-inspector-bar-row">
                            <span
                              className="weather-inspector-bar-label"
                              title={`Model cell at ${st.cell_elevation_m} m`}
                            >
                              Model
                            </span>
                            <div className="weather-inspector-bar-track">
                              {model != null && (
                                <div
                                  className="weather-inspector-bar-fill weather-inspector-bar-fill--model"
                                  style={{
                                    width: `${Math.min(
                                      100,
                                      (model / barMax) * 100,
                                    ).toFixed(1)}%`,
                                  }}
                                />
                              )}
                            </div>
                            <span className="weather-inspector-bar-val">
                              {formatCm(model)}
                            </span>
                          </div>
                        </div>

                        <div className="weather-inspector-diff">
                          <span className="weather-inspector-diff-label">
                            {diff != null
                              ? `Model − measured (cell ${st.cell_elevation_m} m)`
                              : `Model cell at ${st.cell_elevation_m} m`}
                          </span>
                          {diff != null && (
                            <span
                              className={`weather-inspector-diff-value ${
                                diff > 0
                                  ? "weather-inspector-diff-value--pos"
                                  : diff < 0
                                    ? "weather-inspector-diff-value--neg"
                                    : ""
                              }`}
                            >
                              {diff > 0 ? "+" : diff < 0 ? "−" : ""}
                              {Math.abs(diff)} cm
                            </span>
                          )}
                        </div>
                      </>
                    );
                  })()
                ) : (
                  <p className="weather-inspector-station-note">
                    No station observation for this time step. Model conditions
                    at this location are shown below.
                  </p>
                )}
                {activeStationMatch.station.credit && (
                  <p className="weather-inspector-credit">
                    {activeStationMatch.station.credit}
                  </p>
                )}
              </div>
            )}

            <dl className="weather-inspector-list">
              {Object.entries(manifest.layers).map(([k, spec]) => {
                const isMissing = currentFrame.missing?.includes(k) ?? false;
                const byte = k in layerBytes ? layerBytes[k] : undefined;
                const isActive = k === layer;
                const swatch =
                  byte !== undefined
                    ? swatchColorForByte(manifest, k, byte)
                    : null;
                const text = isMissing
                  ? "N/A"
                  : byte === undefined
                    ? "…"
                    : describeByte(manifest, k, byte);

                return (
                  <div
                    key={k}
                    className={`weather-inspector-row${
                      isActive ? " weather-inspector-row--active" : ""
                    }`}
                  >
                    <dt>{spec.title}</dt>
                    <dd className={loadingValues ? "is-stale" : undefined}>
                      {swatch && (
                        <span
                          className="weather-inspector-swatch"
                          style={{ backgroundColor: swatch }}
                          aria-hidden="true"
                        />
                      )}
                      <span>{text}</span>
                    </dd>
                  </div>
                );
              })}
            </dl>

            {availableCharts.length > 0 && frames.length > 1 && (
              <div className="weather-inspector-over">
                <button
                  type="button"
                  className="weather-inspector-over-btn"
                  aria-expanded={chartsOpen}
                  onClick={() => setChartsOpen((open) => !open)}
                >
                  {chartsOpen ? "Hide over time" : "Show over time"}
                </button>

                {chartsOpen && (
                  <div className="weather-inspector-charts">
                    {availableCharts.map((chart) => {
                      const primaryKey = chart.layers[0];
                      const secondaryKey = chart.layers[1];
                      const spec = getLayerSpec(manifest, primaryKey);
                      if (!spec) return null;

                      const requiredLayers = chart.layers.filter((k) =>
                        Boolean(getLayerSpec(manifest, k)),
                      );
                      const isChartReady = requiredLayers.every((k) =>
                        Object.prototype.hasOwnProperty.call(chartSeries, k),
                      );

                      if (!isChartReady) {
                        return (
                          <div
                            key={chart.id}
                            className="weather-inspector-chart"
                          >
                            <div className="weather-inspector-chart-head">
                              <span>{chart.title}</span>
                              <b>{chartLoading ? "…" : "–"}</b>
                            </div>
                            {chartLoading && (
                              <div className="weather-inspector-chart-loading">
                                Loading {frames.length} time steps…
                              </div>
                            )}
                          </div>
                        );
                      }

                      const primaryVals = chartSeries[primaryKey] ?? [];
                      const secondaryVals = secondaryKey
                        ? (chartSeries[secondaryKey] ?? [])
                        : [];
                      const extraMeasured =
                        chart.id === "depth" ? stationMeasuredSeries : null;

                      const allNums = [
                        ...primaryVals,
                        ...secondaryVals,
                        ...(extraMeasured ?? []),
                      ].filter((v): v is number => v != null);

                      if (allNums.length === 0) {
                        return (
                          <div
                            key={chart.id}
                            className="weather-inspector-chart"
                          >
                            <div className="weather-inspector-chart-head">
                              <span>{chart.title}</span>
                              <b>–</b>
                            </div>
                          </div>
                        );
                      }

                      const minFloor =
                        spec.unit === "cm" ? 10 : spec.unit === "km/h" ? 20 : 1;
                      const hi = Math.max(...allNums, minFloor);
                      const lo = Math.min(0, ...allNums);
                      const span = hi - lo || 1;
                      const yOf = (v: number) =>
                        CHART_H - 3 - ((v - lo) / span) * (CHART_H - 6);

                      const buildPath = (vals: Array<number | null>) => {
                        let d = "";
                        let pen = false;
                        vals.forEach((v, i) => {
                          if (v == null) {
                            pen = false;
                            return;
                          }
                          const x = chartX(i, frames.length).toFixed(1);
                          const y = yOf(v).toFixed(1);
                          d += `${pen ? "L" : "M"}${x},${y}`;
                          pen = true;
                        });
                        return d;
                      };

                      const unit = spec.unit ?? "";
                      const fmtNum = (v: number) =>
                        `${Math.round(v)}${unit ? ` ${unit}` : ""}`;

                      const curVal = primaryVals[safeFrame];
                      const nowX = chartX(nowIdx, frames.length);
                      const olX =
                        outlookIdx > 0
                          ? chartX(outlookIdx - 1, frames.length)
                          : null;

                      return (
                        <div key={chart.id} className="weather-inspector-chart">
                          <div className="weather-inspector-chart-head">
                            <span>{chart.title}</span>
                            <b>
                              {curVal != null ? `${fmtNum(curVal)} · ` : ""}
                              {fmtNum(Math.min(...allNums))}–
                              {fmtNum(Math.max(...allNums))}
                            </b>
                          </div>
                          <svg
                            className="weather-inspector-chart-svg"
                            viewBox={`0 0 ${CHART_W} ${CHART_H}`}
                            role="img"
                            aria-label={`${chart.title} over time, click or drag to change time`}
                            onPointerDown={handleChartPointerDown}
                            onPointerMove={handleChartPointerMove}
                          >
                            {nowIdx < frames.length - 1 && (
                              <rect
                                x={nowX}
                                y={0}
                                width={Math.max(
                                  0,
                                  CHART_W - CHART_PAD_X - nowX,
                                )}
                                height={CHART_H}
                                fill="var(--wi-fc-soft)"
                                opacity={0.75}
                              />
                            )}
                            {olX != null && (
                              <rect
                                x={olX}
                                y={0}
                                width={Math.max(0, CHART_W - CHART_PAD_X - olX)}
                                height={CHART_H}
                                fill="var(--wi-ol-soft)"
                              />
                            )}
                            <line
                              x1={0}
                              x2={CHART_W}
                              y1={CHART_H - 0.5}
                              y2={CHART_H - 0.5}
                              stroke="var(--wi-line)"
                            />

                            {chart.kind === "bars" ? (
                              primaryVals.map((v, i) => {
                                if (!v) return null;
                                const x = chartX(i, frames.length) - 1.75;
                                const y = yOf(v);
                                const h = Math.max(1, yOf(lo) - y);
                                return (
                                  <rect
                                    key={i}
                                    x={x}
                                    y={y}
                                    width={3.5}
                                    height={h}
                                    rx={1}
                                    fill="var(--wi-accent)"
                                  />
                                );
                              })
                            ) : (
                              <>
                                {(() => {
                                  const d = buildPath(primaryVals);
                                  return d ? (
                                    <path
                                      d={d}
                                      fill="none"
                                      stroke="var(--wi-accent)"
                                      strokeWidth={1.7}
                                      strokeLinejoin="round"
                                      strokeLinecap="round"
                                    />
                                  ) : null;
                                })()}
                                {secondaryKey &&
                                  (() => {
                                    const d = buildPath(secondaryVals);
                                    return d ? (
                                      <path
                                        d={d}
                                        fill="none"
                                        stroke="var(--wi-accent)"
                                        strokeWidth={1.4}
                                        strokeDasharray="3 2"
                                        opacity={0.7}
                                      />
                                    ) : null;
                                  })()}
                                {extraMeasured &&
                                  (() => {
                                    const d = buildPath(extraMeasured);
                                    return d ? (
                                      <path
                                        d={d}
                                        fill="none"
                                        stroke="var(--wi-measured)"
                                        strokeWidth={1.6}
                                        strokeDasharray="2.5 2"
                                      />
                                    ) : null;
                                  })()}
                              </>
                            )}

                            <line
                              x1={cursorX}
                              x2={cursorX}
                              y1={0}
                              y2={CHART_H}
                              stroke="var(--wi-ink)"
                              strokeWidth={1.25}
                            />
                            {curVal != null && (
                              <circle
                                cx={cursorX}
                                cy={yOf(curVal)}
                                r={2.8}
                                fill="var(--wi-ink)"
                                stroke="#fff"
                                strokeWidth={1.2}
                              />
                            )}
                          </svg>
                        </div>
                      );
                    })}

                    {Object.keys(chartSeries).length > 0 && (
                      <div className="weather-inspector-chart-axis">
                        <span>
                          {formatTime(frames[0].time, manifest, {
                            weekday: "short",
                            day: "numeric",
                          })}
                        </span>
                        <span className="weather-inspector-chart-legend">
                          {nowIdx < frames.length - 1 && (
                            <span>
                              <i
                                className="weather-inspector-chart-legend-dot"
                                style={{ background: "var(--wi-fc-soft)" }}
                              />
                              forecast
                            </span>
                          )}
                          {stationMeasuredSeries && (
                            <span>
                              <i
                                className="weather-inspector-chart-legend-dot"
                                style={{ background: "var(--wi-measured)" }}
                              />
                              measured
                            </span>
                          )}
                        </span>
                        <span>
                          {formatTime(
                            frames[frames.length - 1].time,
                            manifest,
                            {
                              weekday: "short",
                              day: "numeric",
                            },
                          )}
                        </span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="weather-inspector-footer">
              <span>{formatCoords(selection.lat, selection.lng)}</span>
              <span>Model estimate</span>
            </div>
          </div>
        </aside>
      )}

      {tooltip && (
        <div
          ref={tooltipRef}
          className="weather-inspector-tooltip"
          style={tooltipStyle}
          role="status"
          aria-live="off"
        >
          {tooltip.swatch && (
            <span
              className="weather-inspector-swatch"
              style={{ backgroundColor: tooltip.swatch }}
              aria-hidden="true"
            />
          )}
          <span>{tooltip.text}</span>
        </div>
      )}
    </>
  );
}
