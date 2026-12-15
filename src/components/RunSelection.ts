import { distance } from "@turf/distance";
import { FeatureType } from "openskidata-format";
import type { MapFeature } from "./SelectedObject";

const colors = ["#1463df", "#d7520b", "#008472", "#9237c6", "#ce225b"];

export interface ComparedRun {
  id: string;
  name: string;
  resort: string;
  geometry: GeoJSON.LineString;
  distance: number;
  drop: number;
  detail: "profile" | "terrain";
  samples: { distance: number; elevation: number; pitch: number }[];
  color: string;
}

export function profile({
  properties,
  geometry,
}: MapFeature): Omit<ComparedRun, "color"> | null {
  if (
    properties.type !== FeatureType.Run ||
    geometry.type !== "LineString" ||
    geometry.coordinates.length < 2 ||
    !properties.elevationProfile
  )
    return null;
  const { heights, resolution } = properties.elevationProfile;
  if (
    !Number.isFinite(resolution) ||
    resolution <= 0 ||
    heights.length < 2 ||
    !heights.every(Number.isFinite)
  )
    return null;
  // The last height belongs to the endpoint, even if the final interval is shorter.
  const coordinates = geometry.coordinates;
  let length = 0;
  for (let i = 1; i < coordinates.length; i++) {
    length += distance(coordinates[i - 1], coordinates[i], { units: "meters" });
  }
  const last = heights.length - 1;
  const finalInterval = length - resolution * (last - 1);
  if (!Number.isFinite(finalInterval) || finalInterval <= 0) return null;
  return {
    id: properties.id,
    name: properties.name || properties.ref || "Unnamed run",
    resort: properties.skiAreas
      .map((a) => a.properties.name)
      .filter(Boolean)
      .join(", "),
    geometry,
    distance: length,
    drop: heights[0] - heights[last],
    detail: "profile",
    samples: heights.map((elevation, i) => {
      // Pitch is the downhill angle over each horizontal profile interval.
      const j = Math.min(i, heights.length - 2);
      return {
        elevation,
        distance: i === last ? length : i * resolution,
        pitch:
          (Math.atan2(
            heights[j] - heights[j + 1],
            j === last - 1 ? finalInterval : resolution,
          ) *
            180) /
          Math.PI,
      };
    }),
  };
}

export const maxRuns = colors.length;
const lookupTimeoutMs = 10_000;
type Request = { result?: MapFeature | null; cancel?: () => void };

export class RunSelection {
  private runs: ComparedRun[] = [];
  private pending = new Map<string, Request>();
  private refinements = new Map<string, AbortController>();
  private focusId: string | null = null;
  private notify: (runs: ComparedRun[], message?: string) => void;
  private message?: string;
  private move: (target: GeoJSON.LineString | [number, number]) => void;
  private refine?: (
    run: ComparedRun,
    signal: AbortSignal,
  ) => Promise<ComparedRun["samples"] | null>;

  constructor(
    notify: RunSelection["notify"],
    move: RunSelection["move"],
    refine?: RunSelection["refine"],
  ) {
    this.notify = notify;
    this.move = move;
    this.refine = refine;
  }

  focus(run: ComparedRun) {
    this.focusId = null;
    this.move(run.geometry);
  }

  cancelPending() {
    for (const request of this.pending.values()) request.cancel?.();
    this.pending.clear();
    this.focusId = null;
  }

  clear() {
    this.cancelPending();
    for (const controller of this.refinements.values()) controller.abort();
    this.refinements.clear();
    this.runs = [];
    this.publish();
  }

  remove(id: string) {
    this.pending.get(id)?.cancel?.();
    this.pending.delete(id);
    this.refinements.get(id)?.abort();
    this.refinements.delete(id);
    const previousRuns = this.runs;
    this.runs = this.runs.filter((run) => run.id !== id);
    this.flush(previousRuns);
  }

  async select(id: string, focus: boolean, load: () => Promise<MapFeature>) {
    const existing = this.runs.find((run) => run.id === id);
    if (!focus && (existing || this.pending.has(id))) {
      this.remove(id);
      return;
    }
    if (existing) {
      this.focus(existing);
      return;
    }
    this.focusId = focus ? id : null;
    if (this.pending.has(id)) return;
    const request: Request = {};
    this.pending.set(id, request);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const deadline = new Promise<null>((resolve) => {
        request.cancel = () => resolve(null);
        timeout = setTimeout(request.cancel, lookupTimeoutMs);
      });
      request.result = await Promise.race([load(), deadline]);
    } catch {
      request.result = null;
    } finally {
      clearTimeout(timeout);
    }
    if (this.pending.get(id) === request) this.flush();
  }

  private async refineRun(run: ComparedRun) {
    if (!this.refine) return;
    const controller = new AbortController();
    this.refinements.set(run.id, controller);
    let samples;
    try {
      samples = await this.refine(run, controller.signal);
    } catch {
      return;
    } finally {
      if (this.refinements.get(run.id) === controller)
        this.refinements.delete(run.id);
    }
    if (!samples || !this.runs.includes(run)) return;
    this.runs = this.runs.map((item) =>
      item === run ? { ...run, samples, detail: "terrain" } : item,
    );
    // Keep the message from the latest selection; a refinement is not news about it.
    this.notify(this.runs, this.message);
  }

  private publish(message?: string) {
    this.message = message;
    this.notify(this.runs, message);
  }

  // Fetch concurrently but allocate colors and slots in click order.
  private flush(previousRuns = this.runs) {
    let message: string | undefined;
    for (const [id, request] of this.pending) {
      const feature = request.result;
      if (feature === undefined) break;
      this.pending.delete(id);
      if (!feature) {
        message = "Could not load this run. Try again.";
        continue;
      }
      const run = profile(feature);
      if (!run) {
        const hint = feature.properties.viewportHint;
        if (this.focusId === id && hint) this.move(hint.center);
        message =
          feature.properties.type === FeatureType.Run
            ? "This run has no line profile."
            : "Select a run to compare its profile.";
        continue;
      }
      if (this.runs.some((item) => item.id === run.id)) continue;
      const color = colors.find((c) => !this.runs.some((r) => r.color === c));
      if (!color) {
        message = "Remove a run to compare another.";
        continue;
      }
      const selected = { ...run, color };
      this.runs = [...this.runs, selected];
      this.refineRun(selected);
      if (this.focusId === id) this.move(run.geometry);
    }
    if (this.runs !== previousRuns || message) this.publish(message);
  }
}
