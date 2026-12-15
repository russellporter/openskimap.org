import CloseIcon from "@mui/icons-material/Close";
import SearchIcon from "@mui/icons-material/Search";
import ShowChartIcon from "@mui/icons-material/ShowChart";
import { Button, IconButton, Paper, Typography } from "@mui/material";
import { LngLatBounds, type Map } from "maplibre-gl";
import { FeatureType } from "openskidata-format";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import ComparisonLines from "./ComparisonLines";
import { loadGeoJSON } from "./GeoJSONLoader";
import { RunSelection, type ComparedRun, maxRuns } from "./RunSelection";
import type { MapFeature, SelectedObject } from "./SelectedObject";
import type StateReducer from "./StateReducer";
import { terrainSamples, type LoadTile } from "./TerrainProfile";
import { distanceText, heightText, type UnitSystem } from "./utils/UnitHelpers";
import "./RunComparison.css";

const ComparisonCharts = lazy(() => import("./ComparisonCharts"));
interface Props {
  map: Map;
  loadDemTile: LoadTile;
  store: StateReducer;
  unitSystem: UnitSystem;
  hidden: boolean;
}

interface Selection {
  runs: ComparedRun[];
  message?: string;
}

function focusRun(
  map: Map,
  geometry: GeoJSON.LineString,
  panel: HTMLElement | null,
) {
  const bounds = new LngLatBounds();
  for (const [lng, lat] of geometry.coordinates) bounds.extend([lng, lat]);
  const compact = window.matchMedia("(max-width: 900px)").matches;
  // Search may focus a run before the new charts render. Reserve the panel's
  // full CSS height so the run stays in view when those charts arrive.
  let top = 65;
  if (compact && panel) {
    const rect = panel.getBoundingClientRect();
    const mapRect = map.getContainer().getBoundingClientRect();
    const height = parseFloat(getComputedStyle(panel).maxHeight) || rect.height;
    top = Math.min(
      Math.ceil(rect.top - mapRect.top + height + 8),
      mapRect.height - 60,
    );
  }
  map.fitBounds(bounds, {
    padding: {
      top,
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
  loadDemTile,
  store,
  unitSystem,
  hidden,
}: Props) {
  const [open, setOpen] = useState(false);
  const [{ runs, message }, setSelection] = useState<Selection>({ runs: [] });
  const [positions, setPositions] = useState<(number | null)[] | null>(null);
  const panel = useRef<HTMLElement>(null);
  const [selection] = useState(
    () =>
      new RunSelection(
        (runs, message) => setSelection({ runs, message }),
        (target) => {
          if (Array.isArray(target))
            map.flyTo({ center: target, zoom: 13, duration: 700 });
          else focusRun(map, target, panel.current);
        },
        (run, signal) =>
          terrainSamples(run.geometry.coordinates, loadDemTile, signal),
      ),
  );
  const initialSelection = useRef<SelectedObject | null>(null);
  const active = open && !hidden;

  useEffect(() => {
    if (!active) return;
    store.comparisonHandler = (id, pan, idType) =>
      selection.select(id, Boolean(pan), () =>
        loadGeoJSON<MapFeature>(id, idType),
      );
    const selected = initialSelection.current;
    initialSelection.current = null;
    if (selected?.showInfo) {
      if (selected.feature?.properties.type === FeatureType.Run)
        selection.select(selected.feature.properties.id, true, () =>
          Promise.resolve(selected.feature!),
        );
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
      selection.cancelPending();
      store.comparisonHandler = null;
      document.removeEventListener("keydown", close);
    };
  }, [active, selection, store]);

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
      ref={panel}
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
          {runs.length} / {maxRuns}
        </Typography>
        <div style={{ flex: 1 }} />
        {!!runs.length && (
          <Button size="small" onClick={() => selection.clear()}>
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
              onClick={() => selection.focus(run)}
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
              onClick={() => selection.remove(run.id)}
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
