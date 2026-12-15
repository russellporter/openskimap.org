import { ToggleButton, ToggleButtonGroup } from "@mui/material";
import {
  Chart,
  LinearScale,
  LineElement,
  PointElement,
  type ChartData,
  type ChartOptions,
  type Plugin,
} from "chart.js";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { Line } from "react-chartjs-2";
import type { ComparedRun } from "./RunComparison";
import {
  closestEquivalent,
  distanceText,
  heightText,
  labelForLengthUnit,
  type UnitSystem,
} from "./utils/UnitHelpers";
import "./ComparisonCharts.css";

Chart.register(LinearScale, LineElement, PointElement);

type AxisMode = "progress" | "distance";
type ElevationReference = "finish" | "sea";
type Measure = "elevation" | "pitch";
type Point = { x: number; y: number };
type LineChart = Chart<"line", Point[]>;

interface ComparisonChartsProps {
  runs: ComparedRun[];
  unitSystem: UnitSystem;
  onCursor: (positions: (number | null)[] | null) => void;
}

interface Cursor {
  x: number;
  readings: ({ elevation: number; pitch: number; color: string } | null)[];
}

const toggleStyles = {
  "& .MuiToggleButton-root": {
    textTransform: "none",
    fontSize: 11,
    fontWeight: 600,
    lineHeight: 1.25,
    px: 1,
    py: 0.625,
  },
};

function elevationOffset(run: ComparedRun, reference: ElevationReference) {
  return reference === "finish"
    ? (run.samples[run.samples.length - 1]?.elevation ?? 0)
    : 0;
}

function readingAt(run: ComparedRun, distance: number) {
  const samples = run.samples;
  let low = 0;
  let high = samples.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (samples[middle].distance <= distance) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }

  const sample = samples[low];
  const next = samples[low + 1];
  const elevation = next
    ? sample.elevation +
      ((distance - sample.distance) / (next.distance - sample.distance)) *
        (next.elevation - sample.elevation)
    : sample.elevation;
  return { elevation, pitch: sample.pitch };
}

function chartData(
  runs: ComparedRun[],
  measure: Measure,
  axisMode: AxisMode,
  elevationReference: ElevationReference,
): ChartData<"line", Point[]> {
  return {
    datasets: runs.map((run) => {
      const offset = elevationOffset(run, elevationReference);
      return {
        id: run.id,
        label: run.name,
        data: run.samples.map((sample) => ({
          x:
            axisMode === "progress" && run.distance > 0
              ? (sample.distance / run.distance) * 100
              : sample.distance,
          y: measure === "elevation" ? sample.elevation - offset : sample.pitch,
        })),
        borderColor: run.color,
        borderWidth: 2,
        pointRadius: 0,
        // Each gradient sample applies from its coordinate to the next one.
        stepped: measure === "pitch" ? ("before" as const) : false,
      };
    }),
  };
}

function cursorPlugin(
  measure: Measure,
  readCursor: () => Cursor | null,
): Plugin<"line"> {
  return {
    id: `comparison-${measure}-cursor`,
    afterDatasetsDraw(chart) {
      const cursor = readCursor();
      if (cursor === null) return;

      const { ctx, chartArea, scales } = chart;
      const x = scales.x.getPixelForValue(cursor.x);
      ctx.save();
      ctx.strokeStyle = "#56697f";
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(x, chartArea.top);
      ctx.lineTo(x, chartArea.bottom);
      ctx.stroke();

      ctx.setLineDash([]);
      ctx.lineWidth = 2;
      ctx.fillStyle = "#fff";
      for (const reading of cursor.readings) {
        if (reading === null) continue;
        ctx.strokeStyle = reading.color;
        ctx.beginPath();
        ctx.arc(
          x,
          scales.y.getPixelForValue(reading[measure]),
          3,
          0,
          2 * Math.PI,
        );
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    },
  };
}

function chartOptions(
  measure: Measure,
  axisMode: AxisMode,
  elevationReference: ElevationReference,
  unitSystem: UnitSystem,
  xMax: number,
): ChartOptions<"line"> {
  const tickStyle = { color: "#526174", font: { size: 10 } };
  const grid = { color: "#e3eaf1", tickLength: 3 };
  const border = { color: "#c9d5e1" };

  return {
    animation: false,
    maintainAspectRatio: false,
    parsing: false,
    events: [],
    layout: { padding: { top: 4, right: 23, bottom: 5 } },
    plugins: { legend: { display: false }, tooltip: { enabled: false } },
    scales: {
      x: {
        type: "linear",
        min: 0,
        max: xMax,
        grid,
        border,
        ticks: {
          ...tickStyle,
          display: measure === "pitch",
          maxRotation: 0,
          maxTicksLimit: 5,
          stepSize: axisMode === "progress" ? 25 : undefined,
          callback: (value) =>
            axisMode === "progress"
              ? `${value}%`
              : distanceText({ distanceInMeters: Number(value), unitSystem }),
        },
      },
      y: {
        type: "linear",
        suggestedMin:
          measure === "pitch" || elevationReference === "finish"
            ? 0
            : undefined,
        grid,
        border,
        // Keep the plot areas the same width even when the tick labels differ.
        afterFit: (scale) => {
          scale.width = 44;
        },
        ticks: {
          ...tickStyle,
          maxTicksLimit: 4,
          callback: (value) =>
            measure === "elevation"
              ? heightText(Number(value), unitSystem)
              : `${value}°`,
        },
      },
    },
  };
}

export default function ComparisonCharts({
  runs,
  unitSystem,
  onCursor,
}: ComparisonChartsProps) {
  const [axisMode, setAxisMode] = useState<AxisMode>("progress");
  const [elevationReference, setElevationReference] =
    useState<ElevationReference>("finish");
  const [position, setPosition] = useState<number | null>(null);
  const elevationChart = useRef<LineChart | undefined | null>(null);
  const pitchChart = useRef<LineChart | undefined | null>(null);
  const cursorRef = useRef<Cursor | null>(null);
  const onCursorRef = useRef(onCursor);
  const xMax =
    axisMode === "progress"
      ? 100
      : Math.max(1, ...runs.map((run) => run.distance));
  const x = position === null ? null : Math.min(position, xMax);

  const positions = useMemo(
    () =>
      x === null
        ? null
        : runs.map((run) => {
            const distance =
              axisMode === "progress" ? (x / 100) * run.distance : x;
            return run.samples.length > 0 && distance <= run.distance
              ? distance
              : null;
          }),
    [x, axisMode, runs],
  );
  const cursor = useMemo<Cursor | null>(
    () =>
      x === null || positions === null
        ? null
        : {
            x,
            readings: runs.map((run, index) => {
              const distance = positions[index];
              if (distance === null) return null;
              const reading = readingAt(run, distance);
              return {
                elevation:
                  reading.elevation - elevationOffset(run, elevationReference),
                pitch: reading.pitch,
                color: run.color,
              };
            }),
          },
    [x, positions, runs, elevationReference],
  );

  const charts = useMemo(
    () =>
      (["elevation", "pitch"] as const).map((measure) => ({
        measure,
        data: chartData(runs, measure, axisMode, elevationReference),
        options: chartOptions(
          measure,
          axisMode,
          elevationReference,
          unitSystem,
          xMax,
        ),
        ref: measure === "elevation" ? elevationChart : pitchChart,
      })),
    [runs, axisMode, elevationReference, unitSystem, xMax],
  );
  const plugins = useMemo(
    () => ({
      elevation: [cursorPlugin("elevation", () => cursorRef.current)],
      pitch: [cursorPlugin("pitch", () => cursorRef.current)],
    }),
    [],
  );

  useLayoutEffect(() => {
    cursorRef.current = cursor;
    elevationChart.current?.draw();
    pitchChart.current?.draw();
  }, [cursor]);

  useLayoutEffect(() => {
    onCursorRef.current = onCursor;
  }, [onCursor]);
  useEffect(() => onCursorRef.current(positions), [positions]);
  useEffect(() => () => onCursorRef.current(null), []);

  const formatX = (value: number) =>
    axisMode === "progress"
      ? `${Math.round(value)}%`
      : distanceText({ distanceInMeters: value, unitSystem, withSpace: true });
  const movePointer = (
    event: PointerEvent<HTMLDivElement>,
    chart: LineChart | null | undefined,
  ) => {
    if (!chart?.scales.x) return;
    const bounds = chart.canvas.getBoundingClientRect();
    if (bounds.width === 0) return;
    const pixel = ((event.clientX - bounds.left) / bounds.width) * chart.width;
    setPosition(
      Math.max(0, Math.min(xMax, chart.scales.x.getValueForPixel(pixel) ?? 0)),
    );
  };

  const moveKeyboard = (event: KeyboardEvent<HTMLDivElement>) => {
    const current = x ?? 0;
    const step = xMax * (event.shiftKey ? 0.01 : 0.05);
    let next: number;
    switch (event.key) {
      case "ArrowLeft":
      case "ArrowDown":
        next = current - step;
        break;
      case "ArrowRight":
      case "ArrowUp":
        next = current + step;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = xMax;
        break;
      case "Escape":
        if (x !== null) {
          event.stopPropagation();
          setPosition(null);
        }
        return;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    setPosition(Math.max(0, Math.min(xMax, next)));
  };

  const elevationUnit = labelForLengthUnit(
    closestEquivalent("meters", unitSystem),
  );
  return (
    <section className="comparison-charts" aria-label="Run profiles">
      <div className="comparison-chart-heading">
        <ToggleButtonGroup
          aria-label="Horizontal axis"
          exclusive
          value={axisMode}
          size="small"
          color="primary"
          sx={toggleStyles}
          onChange={(_, value: AxisMode | null) => {
            if (value === null) return;
            setPosition(null);
            setAxisMode(value);
          }}
        >
          <ToggleButton value="progress">Progress %</ToggleButton>
          <ToggleButton value="distance" aria-label="Horizontal distance">
            Distance
          </ToggleButton>
        </ToggleButtonGroup>
        <span className="comparison-chart-position" aria-hidden="true">
          {x === null ? "" : formatX(x)}
        </span>
      </div>

      {charts.map(({ measure, data, options, ref }) => {
        const isElevation = measure === "elevation";
        const title = isElevation
          ? `Elevation (${elevationUnit})`
          : "Gradient (°)";
        const readings =
          cursor?.readings.map((reading, index) => ({
            run: runs[index],
            value:
              reading === null
                ? null
                : isElevation
                  ? heightText(reading.elevation, unitSystem, true)
                  : `${Math.round(reading.pitch)}°`,
          })) ?? [];
        const cursorDescription =
          x === null
            ? "Cursor inactive"
            : [
                formatX(x),
                ...readings.map(
                  ({ run, value }) => `${run.name} ${value ?? "finished"}`,
                ),
              ].join(", ");
        return (
          <div key={measure}>
            <div className="comparison-chart-heading">
              <span className="comparison-chart-label">{title}</span>
              {isElevation && (
                <ToggleButtonGroup
                  aria-label="Elevation reference"
                  exclusive
                  value={elevationReference}
                  size="small"
                  color="primary"
                  sx={toggleStyles}
                  onChange={(_, value: ElevationReference | null) => {
                    if (value !== null) setElevationReference(value);
                  }}
                >
                  <ToggleButton value="finish">Finish level</ToggleButton>
                  <ToggleButton value="sea">Sea level</ToggleButton>
                </ToggleButtonGroup>
              )}
            </div>

            <div
              className={`comparison-chart-plot${isElevation ? "" : " comparison-chart-plot-gradient"}`}
              role="slider"
              tabIndex={0}
              aria-label={`${title} profile cursor`}
              aria-valuemin={0}
              aria-valuemax={xMax}
              aria-valuenow={x ?? 0}
              aria-valuetext={cursorDescription}
              onKeyDown={moveKeyboard}
              onBlur={() => setPosition(null)}
              onPointerDown={(event) => {
                if (!event.isPrimary) return;
                event.currentTarget.focus({ preventScroll: true });
                if (event.pointerType !== "mouse") {
                  event.currentTarget.setPointerCapture(event.pointerId);
                }
                movePointer(event, ref.current);
              }}
              onPointerMove={(event) => {
                if (event.isPrimary) movePointer(event, ref.current);
              }}
              onPointerLeave={(event) => {
                if (event.pointerType === "mouse") setPosition(null);
              }}
              onPointerCancel={() => setPosition(null)}
            >
              <Line
                aria-hidden="true"
                datasetIdKey="id"
                data={data}
                options={options}
                plugins={plugins[measure]}
                ref={ref}
              />
            </div>

            <div className="comparison-chart-readings">
              {readings.map(({ run, value }) => (
                <span
                  key={run.id}
                  title={`${run.name} · ${value ?? "Finished"}`}
                >
                  <i
                    aria-hidden="true"
                    style={{ backgroundColor: run.color }}
                  />
                  <span className="comparison-chart-accessible-name">
                    {run.name}{" "}
                  </span>
                  {value ?? "—"}
                </span>
              ))}
            </div>
          </div>
        );
      })}
    </section>
  );
}
