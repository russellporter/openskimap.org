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
type Request = { result?: MapFeature | null };

export class RunSelection {
  private runs: ComparedRun[] = [];
  private pending = new Map<string, Request>();
  private focusId: string | null = null;
  private notify: (runs: ComparedRun[], message?: string) => void;
  private move: (target: GeoJSON.LineString | [number, number]) => void;

  constructor(notify: RunSelection["notify"], move: RunSelection["move"]) {
    this.notify = notify;
    this.move = move;
  }

  focus(run: ComparedRun) {
    this.focusId = null;
    this.move(run.geometry);
  }

  cancelPending() {
    this.pending.clear();
    this.focusId = null;
  }

  clear() {
    this.cancelPending();
    this.runs = [];
    this.notify(this.runs);
  }

  remove(id: string) {
    this.pending.delete(id);
    this.runs = this.runs.filter((run) => run.id !== id);
    this.notify(this.runs);
    this.flush();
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
    try {
      request.result = await load();
    } catch {
      request.result = null;
    }
    if (this.pending.get(id) === request) this.flush();
  }

  // Fetch concurrently but allocate colors and slots in click order.
  private flush() {
    for (const [id, request] of this.pending) {
      const feature = request.result;
      if (feature === undefined) return;
      this.pending.delete(id);
      if (!feature) {
        this.notify(this.runs, "Could not load this run. Try again.");
        continue;
      }
      const run = profile(feature);
      if (!run) {
        const hint = feature.properties.viewportHint;
        if (this.focusId === id && hint) this.move(hint.center);
        this.notify(
          this.runs,
          feature.properties.type === FeatureType.Run
            ? "This run has no line profile."
            : "Select a run to compare its profile.",
        );
        continue;
      }
      if (this.runs.some((item) => item.id === run.id)) continue;
      const color = colors.find((c) => !this.runs.some((r) => r.color === c));
      if (!color) {
        this.notify(this.runs, "Remove a run to compare another.");
        continue;
      }
      this.runs = [...this.runs, { ...run, color }];
      this.notify(this.runs);
      if (this.focusId === id) this.move(run.geometry);
    }
  }
}
