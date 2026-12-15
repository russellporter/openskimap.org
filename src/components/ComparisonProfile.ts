import type { ChartData } from "chart.js";
import type { ComparedRun } from "./RunSelection";

export type AxisMode = "progress" | "distance";
export type ElevationReference = "finish" | "sea";
export type Measure = "elevation" | "pitch";
export type Point = { x: number; y: number };

export function elevationOffset(
  run: ComparedRun,
  reference: ElevationReference,
) {
  return reference === "finish"
    ? (run.samples[run.samples.length - 1]?.elevation ?? 0)
    : 0;
}

export function readingAt(run: ComparedRun, distance: number) {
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
  if (!next) return { elevation: sample.elevation, pitch: sample.pitch };
  const fraction =
    (distance - sample.distance) / (next.distance - sample.distance);
  return {
    elevation:
      sample.elevation + fraction * (next.elevation - sample.elevation),
    pitch:
      run.detail === "terrain"
        ? sample.pitch + fraction * (next.pitch - sample.pitch)
        : sample.pitch,
  };
}

export function chartData(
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
        stepped:
          measure === "pitch" && run.detail !== "terrain"
            ? ("before" as const)
            : false,
      };
    }),
  };
}
