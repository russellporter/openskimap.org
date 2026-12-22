import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { lazy } from "react";
import * as ReactDOM from "react-dom/client";
import { editMap } from "./components/ExternalURLOpener";
import { LayersControl } from "./components/LayersControl";
import { LazyOverlay } from "./components/LazyOverlay";
import { Map } from "./components/Map";
import State, { getInitialState, StateChanges } from "./components/State";
import StateReducer from "./components/StateReducer";
import { Themed } from "./components/Themed";
import type { TrackDrawingManager } from "./components/TrackDrawingManager";
import { setUnitSystem } from "./components/UnitSystemManager";
import { getURLState, updateURL } from "./components/URLHistory";
import { updatePageMetadata } from "./components/utils/PageMetadata";
import "./index.css";
import { CameraPositionManager } from "./utils/CameraPositionManager";
import { preloadFeatures } from "./preloadFeatures";
import "./registerServiceWorker";

const AboutModal = lazy(() =>
  import("./components/AboutModal").then((m) => ({ default: m.AboutModal })),
);
const GpxDropZone = lazy(() =>
  import("./components/GpxDropZone").then((m) => ({ default: m.GpxDropZone })),
);
const LayersModal = lazy(() =>
  import("./components/LayersModal").then((m) => ({ default: m.LayersModal })),
);
const LegalModal = lazy(() =>
  import("./components/LegalModal").then((m) => ({ default: m.LegalModal })),
);
const LegendModal = lazy(() =>
  import("./components/LegendModal").then((m) => ({ default: m.LegendModal })),
);
const SettingsModal = lazy(() =>
  import("./components/SettingsModal").then((m) => ({
    default: m.SettingsModal,
  })),
);
const Sidebar = lazy(() => import("./components/Sidebar"));
const Snowcast = lazy(() => import("./weather/Snowcast"));
const TrackDrawingControls = lazy(() =>
  import("./components/TrackDrawingControls").then((m) => ({
    default: m.TrackDrawingControls,
  })),
);

function initialize() {
  const overlaysRoot = ReactDOM.createRoot(
    document.getElementById("overlays")!,
  );

  // Track drawing manager - declared early so it's available in update function closure
  let trackDrawingManager: TrackDrawingManager | null = null;
  let trackDrawingLoadToken = 0;
  // Map reference - will be set after map is created
  let mapInstance: Map | null = null;
  // Track drag state for GPX drop zone
  let isDraggingFile = false;
  let dragCounter = 0;

  const store = new StateReducer(getInitialState(), update);

  window.addEventListener(
    "popstate",
    () => {
      store.urlUpdate(getURLState());
    },
    false,
  );

  // GPX drag-and-drop handlers
  function hasGpxFile(event: DragEvent): boolean {
    if (!event.dataTransfer) return false;
    const items = event.dataTransfer.items;
    for (let i = 0; i < items.length; i++) {
      if (items[i].kind === "file") {
        const type = items[i].type;
        // GPX files may have various MIME types or none at all
        if (
          type === "application/gpx+xml" ||
          type === "application/xml" ||
          type === "text/xml" ||
          type === ""
        ) {
          return true;
        }
      }
    }
    return false;
  }

  // Once opened, dialogs stay mounted so that they can animate when closing.
  const openedOverlays = new Set<string>();
  function hasOpened(name: string, open: boolean): boolean {
    if (open) openedOverlays.add(name);
    return openedOverlays.has(name);
  }

  function renderOverlays(state: State) {
    const showSnowcast = Boolean(state.snowcast || state.snowcastRequest);
    const trackLength = state.isDrawingTrack
      ? calculateDrawingTrackLength(state.drawingTrackCoordinates)
      : 0;

    overlaysRoot.render(
      <Themed>
        {showSnowcast && (
          <LazyOverlay>
            <Snowcast
              elevationAt={map.elevationAt}
              map={map.getMaplibreMap()}
              store={store}
              active={state.snowcast}
              request={state.snowcastRequest}
              drawing={state.isDrawingTrack}
              featureOpen={!!state.selectedObject?.showInfo}
            />
          </LazyOverlay>
        )}
        {hasOpened("sidebar", state.sidebarOpen) && (
          <LazyOverlay>
            <Sidebar eventBus={store} open={state.sidebarOpen} />
          </LazyOverlay>
        )}
        {hasOpened("aboutInfo", state.aboutInfoOpen) && (
          <LazyOverlay>
            <AboutModal eventBus={store} open={state.aboutInfoOpen} />
          </LazyOverlay>
        )}
        {hasOpened("legal", state.legalOpen) && (
          <LazyOverlay>
            <LegalModal eventBus={store} open={state.legalOpen} />
          </LazyOverlay>
        )}
        {hasOpened("legend", state.legendOpen) && (
          <LazyOverlay>
            <LegendModal
              eventBus={store}
              open={state.legendOpen}
              mapCenter={map.getCenter()}
              section={state.legendSection}
            />
          </LazyOverlay>
        )}
        {hasOpened("settings", state.settingsOpen) && (
          <LazyOverlay>
            <SettingsModal
              eventBus={store}
              open={state.settingsOpen}
              unitSystem={state.unitSystem}
              terrainInspectorEnabled={state.terrainInspectorEnabled}
              terrainExaggeration={state.terrainExaggeration}
            />
          </LazyOverlay>
        )}
        {hasOpened("layers", state.layersOpen) && (
          <LazyOverlay>
            <LayersModal
              eventBus={store}
              open={state.layersOpen}
              currentMapStyle={state.mapStyle}
              currentMapStyleOverlay={state.mapStyleOverlay}
              snowcast={state.snowcast}
              tracks={state.tracks}
              sunExposureDate={state.sunExposureDate}
              mapFilters={state.mapFilters}
              visibleSkiAreasCount={state.visibleSkiAreasCount}
            />
          </LazyOverlay>
        )}
        {state.isDrawingTrack && (
          <LazyOverlay>
            <TrackDrawingControls
              eventBus={store}
              isDrawing={state.isDrawingTrack}
              pointCount={state.drawingTrackCoordinates.length}
              trackLength={trackLength}
            />
          </LazyOverlay>
        )}
        {isDraggingFile && (
          <LazyOverlay>
            <GpxDropZone visible={isDraggingFile} />
          </LazyOverlay>
        )}
      </Themed>,
    );
  }

  function handleDragEnter(event: DragEvent) {
    event.preventDefault();
    dragCounter++;
    if (hasGpxFile(event) && dragCounter === 1) {
      isDraggingFile = true;
      renderOverlays(store._state);
    }
  }

  function handleDragLeave(event: DragEvent) {
    event.preventDefault();
    dragCounter--;
    if (dragCounter === 0) {
      isDraggingFile = false;
      renderOverlays(store._state);
    }
  }

  function handleDragOver(event: DragEvent) {
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = "copy";
    }
  }

  async function handleDrop(event: DragEvent) {
    event.preventDefault();
    dragCounter = 0;
    isDraggingFile = false;
    renderOverlays(store._state);

    if (!event.dataTransfer) return;

    const files = event.dataTransfer.files;
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (file.name.toLowerCase().endsWith(".gpx")) {
        try {
          const { readGpxFile } = await import("./utils/TrackParser");
          const tracks = await readGpxFile(file);
          for (const track of tracks) {
            store.addTrack(track);
          }
        } catch (error) {
          console.error("Failed to parse GPX file:", error);
          alert(
            `Failed to load GPX file "${file.name}": ${error instanceof Error ? error.message : "Unknown error"}`,
          );
        }
      }
    }
  }

  document.addEventListener("dragenter", handleDragEnter);
  document.addEventListener("dragleave", handleDragLeave);
  document.addEventListener("dragover", handleDragOver);
  document.addEventListener("drop", handleDrop);

  maplibregl.setWorkerUrl(maplibreWorkerUrl);
  maplibregl.setRTLTextPlugin(
    "https://unpkg.com/@mapbox/mapbox-gl-rtl-text@0.3.0/dist/mapbox-gl-rtl-text.js",
    false,
  );

  const cameraPositionManager = new CameraPositionManager();
  const initialCamera = cameraPositionManager.getInitialPosition();
  const map = new Map(initialCamera, "map", store, cameraPositionManager);

  // Add layers control to map
  const layersControl = new LayersControl(store);
  map.addControl(layersControl);

  store.editMapHandler = () => {
    editMap(map);
  };

  store.openSearchHandler = () => {
    map.expandSearch();
  };

  store.urlUpdate(getURLState());

  update(store._state, store._state);

  // Initialize tracks on the map
  map.setTracks(store._state.tracks);

  // Store map reference for use in update function
  mapInstance = map;

  function update(state: State, changes: StateChanges) {
    updateURL({
      aboutInfoOpen: state.aboutInfoOpen,
      legalOpen: state.legalOpen,
      legendOpen: state.legendOpen,
      selectedObjectID: state.selectedObject?.id ?? null,
      selectedObjectIDType: state.selectedObject?.idType ?? "openskimap",
      showInfo: state.selectedObject?.showInfo ?? true,
      markers: state.markers,
    });

    if (changes.mapStyle !== undefined) {
      map.setStyle(state.mapStyle);
      localStorage.setItem("mapStyle", state.mapStyle);
    }

    if (
      changes.snowcast !== undefined ||
      changes.mapStyleOverlay !== undefined
    ) {
      map.setSlopeOverlay(state.snowcast ? null : state.mapStyleOverlay);
      localStorage.setItem("snowcast", String(state.snowcast));
      if (!state.snowcast) {
        const url = new URL(location.href);
        url.searchParams.delete("snowcast");
        url.searchParams.delete("snowtime");
        if (url.href !== location.href)
          history.replaceState(history.state, "", url);
      }
    }
    if (changes.mapStyleOverlay !== undefined) {
      localStorage.setItem(
        "mapStyleOverlay",
        state.mapStyleOverlay ? state.mapStyleOverlay : "null",
      );
    }

    if (changes.sunExposureDate !== undefined) {
      map.setSunExposureDate(state.sunExposureDate);
      localStorage.setItem(
        "sunExposureDate",
        state.sunExposureDate.toISOString(),
      );
    }

    if (changes.terrainInspectorEnabled !== undefined) {
      localStorage.setItem(
        "terrainInspectorEnabled",
        String(state.terrainInspectorEnabled),
      );
      map.setTerrainInspectorEnabled(state.terrainInspectorEnabled);
    }

    if (changes.terrainExaggeration !== undefined) {
      localStorage.setItem(
        "terrainExaggeration",
        String(state.terrainExaggeration),
      );
      map.setTerrainExaggeration(state.terrainExaggeration);
    }

    if (changes.layersOpen !== undefined) {
      map.setLayersOpen(state.layersOpen);
    }

    if (changes.selectedObject !== undefined) {
      if (changes.selectedObject === null) {
        updatePageMetadata(null);
      }
      map.setSelectedObject(changes.selectedObject);
    }

    if (changes.fallbackCamera) {
      map.jumpToCamera(changes.fallbackCamera);
    }

    if (changes.mapFilters !== undefined) {
      map.setFilters(state.mapFilters);
    }

    if (changes.markers !== undefined) {
      map.setMarkers(changes.markers);
    }

    if (changes.latestMarker !== undefined) {
      const coordinates = changes.latestMarker.coordinates;
      map.flyTo([coordinates[0], coordinates[1]]);
    }

    if (changes.flyToTarget !== undefined) {
      map.flyTo(changes.flyToTarget.center, changes.flyToTarget.zoom);
    }

    if (changes.unitSystem !== undefined) {
      setUnitSystem(changes.unitSystem);
    }

    if (changes.tracks !== undefined) {
      localStorage.setItem("tracks", JSON.stringify(state.tracks));
      map.setTracks(state.tracks);
    }

    // Handle track drawing state
    if (changes.isDrawingTrack !== undefined && mapInstance) {
      // Disable normal map interactions while drawing
      mapInstance.setDrawingMode(state.isDrawingTrack);

      if (state.isDrawingTrack) {
        // Start drawing
        const token = ++trackDrawingLoadToken;
        if (trackDrawingManager) {
          trackDrawingManager.startDrawing();
        } else {
          const activeMap = mapInstance;
          import("./components/TrackDrawingManager")
            .then(({ TrackDrawingManager }) => {
              if (
                token !== trackDrawingLoadToken ||
                !store._state.isDrawingTrack
              ) {
                return;
              }
              if (!trackDrawingManager) {
                trackDrawingManager = new TrackDrawingManager(
                  activeMap.getMaplibreMap(),
                  store,
                );
              }
              trackDrawingManager.startDrawing();
              if (store._state.drawingTrackCoordinates.length > 0) {
                trackDrawingManager.updateCoordinates(
                  store._state.drawingTrackCoordinates,
                );
              }
            })
            .catch((error) => {
              console.error("Failed to load TrackDrawingManager:", error);
            });
        }
      } else {
        // Stop drawing and invalidate any in-flight import
        trackDrawingLoadToken++;
        if (trackDrawingManager) {
          trackDrawingManager.stopDrawing();
        }
      }
    }

    // Update drawing manager when coordinates change (e.g., from Undo button)
    if (changes.drawingTrackCoordinates !== undefined && trackDrawingManager) {
      trackDrawingManager.updateCoordinates(state.drawingTrackCoordinates);
    }

    if (
      changes.snowcast !== undefined ||
      changes.snowcastRequest !== undefined ||
      changes.sidebarOpen !== undefined ||
      changes.aboutInfoOpen !== undefined ||
      changes.legalOpen !== undefined ||
      changes.legendOpen !== undefined ||
      changes.legendSection !== undefined ||
      changes.settingsOpen !== undefined ||
      changes.unitSystem !== undefined ||
      changes.terrainInspectorEnabled !== undefined ||
      changes.terrainExaggeration !== undefined ||
      changes.layersOpen !== undefined ||
      changes.mapStyle !== undefined ||
      changes.mapStyleOverlay !== undefined ||
      changes.tracks !== undefined ||
      changes.sunExposureDate !== undefined ||
      changes.mapFilters !== undefined ||
      changes.visibleSkiAreasCount !== undefined ||
      changes.isDrawingTrack !== undefined ||
      changes.drawingTrackCoordinates !== undefined ||
      changes.selectedObject !== undefined
    ) {
      renderOverlays(state);
    }
  }

  function calculateDrawingTrackLength(
    coordinates: [number, number][],
  ): number {
    if (coordinates.length < 2) return 0;

    let totalDistance = 0;
    for (let i = 1; i < coordinates.length; i++) {
      const [lon1, lat1] = coordinates[i - 1];
      const [lon2, lat2] = coordinates[i];
      // Haversine formula
      const R = 6371; // Earth's radius in km
      const dLat = ((lat2 - lat1) * Math.PI) / 180;
      const dLon = ((lon2 - lon1) * Math.PI) / 180;
      const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos((lat1 * Math.PI) / 180) *
          Math.cos((lat2 * Math.PI) / 180) *
          Math.sin(dLon / 2) *
          Math.sin(dLon / 2);
      const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
      totalDistance += R * c;
    }

    return totalDistance;
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initialize, { once: true });
} else {
  initialize();
}

preloadFeatures();
