import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  Alert,
} from "@mui/material";
import type { Map, MapMouseEvent } from "maplibre-gl";
import { useEffect, useState, useRef } from "react";
import type { SnowcastRequest } from "../components/State";
import type StateReducer from "../components/StateReducer";
import {
  REGIONS,
  inArea,
  regionAt,
  regionInView,
  loadManifest,
  type Manifest,
} from "./data";
import { createWeatherHoverStore } from "./hoverStore";
import { WeatherHoverTooltip } from "./WeatherHoverTooltip";
import {
  WeatherInspector,
  type WeatherInspectorSelection,
} from "./WeatherInspector";
import { WeatherMap } from "./WeatherMap";
import { WeatherPanel } from "./WeatherPanel";

interface Props {
  map: Map;
  elevationAt: (lng: number, lat: number) => Promise<number | undefined>;
  store: StateReducer;
  active: boolean;
  request: SnowcastRequest | null;
  drawing: boolean;
  featureOpen: boolean;
}

function closestFrame(manifest: Manifest, key: string | null) {
  const exact = manifest.frames.findIndex((f) => f.key === key);
  if (exact !== -1) return exact;
  const timestamp = key?.split("_")[0];
  if (!timestamp || !/^\d{8}T\d{2}$/.test(timestamp)) return manifest.now;
  const requested = Date.parse(
    timestamp.replace(/^(....)(..)(..)T(..)$/, "$1-$2-$3T$4:00Z"),
  );
  const distance = (i: number) =>
    Math.abs(Date.parse(manifest.frames[i].time) - requested);
  // Adjacent regions may publish at different intervals. Expired links open at Now.
  if (
    requested < Date.parse(manifest.frames[0].time) ||
    requested > Date.parse(manifest.frames[manifest.frames.length - 1].time)
  )
    return manifest.now;
  return manifest.frames.reduce(
    (best, _, i) => (distance(i) < distance(best) ? i : best),
    manifest.now,
  );
}

export default function Snowcast({
  map,
  elevationAt,
  store,
  active,
  request,
  drawing,
  featureOpen,
}: Props) {
  const [region, setRegion] = useState(() => regionInView(map));
  const [run, setRun] = useState(() => region?.run ?? REGIONS[0].run);
  const [manifest, setManifest] = useState<Manifest>();
  const [error, setError] = useState(false);
  const [attempt, retry] = useState(0);
  const [layer, setLayer] = useState(
    () =>
      new URLSearchParams(location.search).get("snowcast") ||
      localStorage.getItem("snowcastLayer") ||
      "class",
  );
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [stations, setStations] = useState(
    () => localStorage.getItem("snowcastStations") !== "false",
  );
  const [selection, select] = useState<WeatherInspectorSelection | null>(null);
  const [hoverStore] = useState(createWeatherHoverStore);
  const renderer = useRef<WeatherMap | null>(null);
  const point = request?.point;
  const target = point ? regionAt(point[0], point[1]) : region;
  const close = () => store.setSnowcast(false);
  const cancel = () => store.setSnowcast(active);

  function visit(id: string) {
    const r = REGIONS.find((r) => r.run === id)!;
    select(null);
    store.setSnowcast(true);
    if (store._state.selectedObject) store.hideInfo();
    map.fitBounds(r.bounds, { padding: 45, duration: 850 });
  }

  useEffect(() => {
    if (!request || !target) return;
    if (featureOpen) store.hideInfo();
    if (point) {
      select({ lng: point[0], lat: point[1] });
      map.easeTo({ center: point, zoom: Math.max(map.getZoom(), 11) });
    }
    store.setSnowcast(true);
  }, [request, target, store, map, point, featureOpen]);

  useEffect(() => {
    const follow = () => setRegion(regionInView(map));
    map.on("moveend", follow);
    return () => {
      map.off("moveend", follow);
    };
  }, [map]);

  useEffect(() => {
    if (region && region.run !== run) {
      setRun(region.run);
      setManifest(undefined);
      setPlaying(false);
      select((previous) =>
        previous && inArea(region, previous.lng, previous.lat)
          ? previous
          : null,
      );
    }
  }, [region, run]);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    setError(false);
    loadManifest(run)
      .then((m) => {
        if (cancelled) return;
        if (
          !m.frames?.[m.now] ||
          !m.layers ||
          !Object.keys(m.layers).length ||
          !m.map_tiles
        )
          throw Error("Incomplete Snowcast data");
        setFrame(
          closestFrame(m, new URLSearchParams(location.search).get("snowtime")),
        );
        setLayer((current) =>
          Object.prototype.hasOwnProperty.call(m.layers, current)
            ? current
            : Object.keys(m.layers)[0],
        );
        setManifest(m);
      })
      .catch(() => {
        if (!cancelled) setError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [active, run, attempt]);

  useEffect(() => {
    if (!active) return;
    const weather = new WeatherMap(map);
    renderer.current = weather;
    return () => {
      weather.destroy();
      renderer.current = null;
    };
  }, [active, map]);

  useEffect(() => {
    if (!manifest) return;
    renderer.current?.update(run, manifest, frame, layer, stations);
    localStorage.setItem("snowcastLayer", layer);
    localStorage.setItem("snowcastStations", String(stations));
    const url = new URL(location.href);
    url.searchParams.set("snowcast", layer);
    if (frame === manifest.now) url.searchParams.delete("snowtime");
    else url.searchParams.set("snowtime", manifest.frames[frame].key);
    if (location.href !== url.href)
      history.replaceState(history.state, "", url);
  }, [run, manifest, frame, layer, stations]);

  useEffect(() => {
    if (!playing || !manifest) return;
    const pause = () => {
      if (document.hidden) setPlaying(false);
    };
    document.addEventListener("visibilitychange", pause);
    const next = (frame + 1) % manifest.frames.length;
    const delay = frame === manifest.now || next === 0 ? 1500 : 800;
    const started = performance.now();
    // Give each frame time to load before advancing the timestamp.
    const timer = setInterval(() => {
      const ready = renderer.current?.prepareFrame(next);
      const elapsed = performance.now() - started;
      if (elapsed >= delay && (ready || elapsed > 5000)) setFrame(next);
    }, 100);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", pause);
    };
  }, [playing, manifest, frame, layer]);

  useEffect(() => {
    if (!active || drawing || featureOpen) return;
    const click = (event: MapMouseEvent) => {
      const { lng, lat } = event.lngLat.wrap();
      const hit = regionAt(lng, lat);
      if (!hit) {
        select(null);
        return;
      }
      if (map.getZoom() < 6) {
        visit(hit.run);
        return;
      }
      const station = renderer.current?.stationAt(event.point);
      select(
        station
          ? { lng: station.lon, lat: station.lat, station }
          : { lng, lat },
      );
    };
    map.on("click", click);
    return () => {
      map.off("click", click);
    };
  }, [map, active, drawing, store, featureOpen]);

  useEffect(() => {
    if ((featureOpen && !request) || drawing) {
      select(null);
      setPlaying(false);
    }
  }, [featureOpen, drawing, request]);
  function seek(i: number) {
    setPlaying(false);
    setFrame(i);
  }
  if (request && !target)
    return (
      <Dialog
        open
        onClose={cancel}
        aria-labelledby="snowcast-coverage"
        maxWidth="xs"
        sx={{
          "& .MuiDialog-paper": { borderRadius: 4 },
          "& .MuiButton-root": { textTransform: "none", borderRadius: 2 },
          "& .MuiDialogActions-root": { px: 3, pb: 2 },
        }}
      >
        <DialogTitle id="snowcast-coverage">
          Snowcast isn’t available here yet
        </DialogTitle>
        <DialogContent>
          Explore a covered region, or enable Snowcast and stay on this map.
          <Stack spacing={1} sx={{ mt: 2 }}>
            {REGIONS.map((r) => (
              <Button
                key={r.run}
                variant="outlined"
                onClick={() => visit(r.run)}
              >
                Go to {r.name}
              </Button>
            ))}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={cancel}>Cancel</Button>
          <Button
            variant="contained"
            onClick={() => {
              if (featureOpen) store.hideInfo();
              store.setSnowcast(true);
            }}
          >
            Enable anyway
          </Button>
        </DialogActions>
      </Dialog>
    );
  if (!active || drawing || featureOpen) return null;
  if (!manifest)
    return (
      <Alert
        severity={error ? "warning" : "info"}
        onClose={close}
        sx={{
          position: "fixed",
          bottom: 50,
          left: "50%",
          transform: "translateX(-50%)",
          maxWidth: "calc(100vw - 24px)",
          zIndex: 10,
        }}
      >
        {error ? (
          <>
            Snowcast data couldn’t load.{" "}
            <Button onClick={() => retry((i) => i + 1)}>Retry</Button>
          </>
        ) : (
          "Loading Snowcast…"
        )}
      </Alert>
    );
  return (
    <>
      <WeatherPanel
        {...{ manifest, run, frame, layer, playing, stations, hoverStore }}
        covered={!!region}
        onFrame={seek}
        onLayer={setLayer}
        onPlaying={setPlaying}
        onStations={(enabled) => {
          setStations(enabled);
          if (!enabled && selection?.station) select(null);
        }}
        onClose={close}
        onRegion={visit}
      />
      <WeatherInspector
        {...{
          map,
          run,
          manifest,
          frame,
          layer,
          selection,
          playing,
          elevationAt,
        }}
        onFrame={seek}
        onClose={() => select(null)}
      />
      <WeatherHoverTooltip
        {...{ map, run, manifest, frame, layer, hoverStore }}
      />
    </>
  );
}
