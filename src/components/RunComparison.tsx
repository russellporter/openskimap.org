import CloseIcon from "@mui/icons-material/Close";
import SearchIcon from "@mui/icons-material/Search";
import ShowChartIcon from "@mui/icons-material/ShowChart";
import { Button, IconButton, Paper, Typography } from "@mui/material";
import { LngLatBounds, type Map } from "maplibre-gl";
import { FeatureType } from "openskidata-format";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import ComparisonLines from "./ComparisonLines";
import { loadGeoJSON } from "./GeoJSONLoader";
import type { MapFeature, SelectedObject } from "./SelectedObject";
import type StateReducer from "./StateReducer";
import { distanceText, heightText, type UnitSystem } from "./utils/UnitHelpers";
import "./RunComparison.css";

const ComparisonCharts = lazy(() => import("./ComparisonCharts"));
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

function profile({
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
  return {
    id: properties.id,
    name: properties.name || properties.ref || "Unnamed run",
    resort: properties.skiAreas
      .map((a) => a.properties.name)
      .filter(Boolean)
      .join(", "),
    geometry,
    distance: resolution * (heights.length - 1),
    samples: heights.map((elevation, i) => {
      // Pitch is the downhill angle over each horizontal profile interval.
      const j = Math.min(i, heights.length - 2);
      return {
        elevation,
        distance: i * resolution,
        pitch:
          (Math.atan2(heights[j] - heights[j + 1], resolution) * 180) / Math.PI,
      };
    }),
  };
}

interface Props {
  map: Map;
  store: StateReducer;
  unitSystem: UnitSystem;
  hidden: boolean;
}

interface Selection {
  runs: ComparedRun[];
  message?: string;
}

function focusRun(map: Map, geometry: GeoJSON.LineString) {
  const bounds = new LngLatBounds();
  for (const [lng, lat] of geometry.coordinates) bounds.extend([lng, lat]);
  const compact = window.matchMedia("(max-width: 900px)").matches;
  map.fitBounds(bounds, {
    padding: {
      top: compact ? Math.round(window.innerHeight * 0.59) : 65,
      right: compact ? 62 : 450,
      bottom: 45,
      left: compact ? 62 : 65,
    },
    maxZoom: 16,
    duration: 700,
  });
}

export default function RunComparison({
  map,
  store,
  unitSystem,
  hidden,
}: Props) {
  const [open, setOpen] = useState(false);
  const [{ runs, message }, setSelection] = useState<Selection>({ runs: [] });
  const [positions, setPositions] = useState<(number | null)[] | null>(null);
  const generation = useRef(0);
  const initialSelection = useRef<SelectedObject | null>(null);
  const active = open && !hidden;

  useEffect(() => {
    if (!active) return;
    function choose(feature: MapFeature, toggle: boolean) {
      const run = profile(feature);
      if (!run) {
        const hint = feature.properties.viewportHint;
        if (!toggle && hint)
          map.flyTo({ center: hint.center, zoom: 13, duration: 700 });
        setSelection(({ runs }) => ({
          runs,
          message:
            feature.properties.type === FeatureType.Run
              ? "This run has no line profile."
              : "Select a run to compare its profile.",
        }));
        return;
      }
      if (!toggle) focusRun(map, run.geometry);
      setPositions(null);
      setSelection(({ runs }) => {
        if (runs.some((r) => r.id === run.id)) {
          return { runs: toggle ? runs.filter((r) => r.id !== run.id) : runs };
        }
        const color = colors.find((c) => !runs.some((r) => r.color === c));
        if (!color)
          return { runs, message: "Remove a run to compare another." };
        return { runs: [...runs, { ...run, color }] };
      });
    }
    store.comparisonHandler = async (id, pan, idType) => {
      const token = generation.current;
      try {
        const feature = await loadGeoJSON<MapFeature>(id, idType);
        if (generation.current === token) choose(feature, !pan);
      } catch {
        if (generation.current === token)
          setSelection(({ runs }) => ({
            runs,
            message: "Could not load this run. Try again.",
          }));
      }
    };
    const selected = initialSelection.current;
    initialSelection.current = null;
    if (selected?.showInfo) {
      if (selected.feature?.properties.type === FeatureType.Run)
        choose(selected.feature, false);
      else if (!selected.feature)
        store.comparisonHandler(
          selected.id,
          { animate: true },
          selected.idType,
        );
    }
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape" && event.target === document.body)
        setOpen(false);
    };
    document.addEventListener("keydown", close);
    return () => {
      generation.current++;
      store.comparisonHandler = null;
      document.removeEventListener("keydown", close);
    };
  }, [active, map, store]);

  if (hidden) return null;
  if (!open)
    return (
      <Paper className="run-comparison" elevation={2}>
        <Button
          startIcon={<ShowChartIcon />}
          onClick={() => {
            initialSelection.current = store._state.selectedObject;
            if (initialSelection.current?.showInfo) store.hideInfo();
            setOpen(true);
          }}
          sx={{ textTransform: "none", px: 1.75, minHeight: 48 }}
        >
          Compare{runs.length ? " (" + runs.length + ")" : ""}
        </Button>
      </Paper>
    );
  return (
    <Paper
      component="section"
      aria-label="Compare runs"
      sx={{ typography: "body2" }}
      className="run-comparison run-comparison-panel"
      elevation={4}
      onKeyDown={(event) => {
        if (event.key === "Escape") setOpen(false);
      }}
    >
      <ComparisonLines runs={runs} map={map} positions={positions} />
      <header>
        <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
          Compare
        </Typography>
        <Typography variant="caption" color="text.secondary">
          {runs.length} / {colors.length}
        </Typography>
        <div style={{ flex: 1 }} />
        {!!runs.length && (
          <Button
            size="small"
            onClick={() => {
              generation.current++;
              setPositions(null);
              setSelection({ runs: [] });
            }}
          >
            Clear
          </Button>
        )}
        <IconButton
          size="small"
          aria-label="Search for a run"
          onClick={store.openSearch}
        >
          <SearchIcon fontSize="small" />
        </IconButton>
        <IconButton
          size="small"
          aria-label="Close comparison"
          onClick={() => setOpen(false)}
        >
          <CloseIcon fontSize="small" />
        </IconButton>
      </header>
      <div className="comparison-content">
        {(!runs.length || message) && (
          <Typography
            role="status"
            variant="body2"
            color="text.secondary"
            sx={{ py: 1 }}
          >
            {message || "Select up to five runs on the map or search by name."}
          </Typography>
        )}
        {runs.map((run) => (
          <div className="comparison-run" key={run.id}>
            <button
              type="button"
              onClick={() => focusRun(map, run.geometry)}
              title={"Show " + run.name + " on the map"}
            >
              <i style={{ background: run.color }} />
              <span>
                <strong>{run.name}</strong>
                <small>{run.resort}</small>
              </span>
              <span>
                {distanceText({
                  distanceInMeters: run.distance,
                  unitSystem,
                  withSpace: true,
                })}{" "}
                horizontal
                <small>
                  {heightText(
                    run.samples[0].elevation -
                      run.samples[run.samples.length - 1].elevation,
                    unitSystem,
                    true,
                  )}{" "}
                  drop
                </small>
              </span>
            </button>
            <IconButton
              size="small"
              aria-label={"Remove " + run.name}
              onClick={() => {
                setPositions(null);
                setSelection(({ runs }) => ({
                  runs: runs.filter((r) => r.id !== run.id),
                }));
              }}
            >
              <CloseIcon fontSize="small" />
            </IconButton>
          </div>
        ))}
        {!!runs.length && (
          <Suspense
            fallback={<Typography variant="body2">Loading charts…</Typography>}
          >
            <ComparisonCharts
              runs={runs}
              unitSystem={unitSystem}
              onCursor={setPositions}
            />
          </Suspense>
        )}
      </div>
    </Paper>
  );
}
