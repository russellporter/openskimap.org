import MapFilters, { defaultMapFilters } from "../MapFilters";
import { MapMarker } from "../MapMarker";
import { MapStyle, type MapOverlay, MapStyleOverlay } from "../MapStyle";
import { Track } from "../utils/TrackParser";
import { SelectedObject } from "./SelectedObject";
import { getUnitSystem_NonReactive } from "./UnitSystemManager";
import * as UnitHelpers from "./utils/UnitHelpers";
import { CameraTarget } from "./URLHistory";

export interface SnowcastRequest {
  point?: [number, number];
}

export default interface State {
  sidebarOpen: boolean;
  aboutInfoOpen: boolean;
  legalOpen: boolean;
  settingsOpen: boolean;
  legendOpen: boolean;
  legendSection: string | null;
  layersOpen: boolean;
  mapStyle: MapStyle;
  mapStyleOverlay: MapOverlay;
  snowcast: boolean;
  snowcastRequest: SnowcastRequest | null;
  mapFilters: MapFilters;
  selectedObject: SelectedObject | null;
  markers: MapMarker[];
  tracks: Track[];
  visibleSkiAreasCount: number;
  unitSystem: UnitHelpers.UnitSystem;
  sunExposureDate: Date;
  isDrawingTrack: boolean;
  drawingTrackCoordinates: [number, number][];
  terrainInspectorEnabled: boolean;
  terrainExaggeration: number;
}

export interface StateChanges {
  sidebarOpen?: boolean;
  aboutInfoOpen?: boolean;
  legalOpen?: boolean;
  settingsOpen?: boolean;
  legendOpen?: boolean;
  legendSection?: string | null;
  layersOpen?: boolean;
  mapStyle?: MapStyle;
  mapStyleOverlay?: MapOverlay;
  snowcast?: boolean;
  snowcastRequest?: SnowcastRequest | null;
  mapFilters?: MapFilters;
  selectedObject?: SelectedObject | null;
  markers?: MapMarker[];
  latestMarker?: MapMarker;
  tracks?: Track[];
  visibleSkiAreasCount?: number;
  unitSystem?: UnitHelpers.UnitSystem;
  sunExposureDate?: Date;
  isDrawingTrack?: boolean;
  drawingTrackCoordinates?: [number, number][];
  terrainInspectorEnabled?: boolean;
  terrainExaggeration?: number;
  fallbackCamera?: CameraTarget | null;
}

export function getInitialState(): State {
  // Load saved map style from localStorage, default to Terrain
  const savedMapStyle = localStorage.getItem("mapStyle") as MapStyle;
  const mapStyle =
    savedMapStyle && Object.values(MapStyle).includes(savedMapStyle)
      ? savedMapStyle
      : MapStyle.Terrain;

  // Load saved overlay from localStorage, default to Slope
  const savedOverlay = localStorage.getItem("mapStyleOverlay");
  let mapStyleOverlay: MapOverlay = MapStyleOverlay.Slope;

  if (savedOverlay === "sunlight") {
    mapStyleOverlay = "sunlight";
  } else if (savedOverlay === "null" || savedOverlay === null) {
    mapStyleOverlay = null;
  } else if (
    savedOverlay &&
    Object.values(MapStyleOverlay).includes(savedOverlay as MapStyleOverlay)
  ) {
    mapStyleOverlay = savedOverlay as MapStyleOverlay;
  }

  // Load saved tracks from localStorage
  const savedTracks = localStorage.getItem("tracks");
  let tracks: Track[] = [];
  if (savedTracks) {
    try {
      tracks = JSON.parse(savedTracks);
    } catch (e) {
      // If parsing fails, start with empty array
      tracks = [];
    }
  }

  // Load saved sun exposure date from localStorage, default to January 15th for winter skiing
  const savedSunExposureDate = localStorage.getItem("sunExposureDate");
  const parsedDate = new Date(savedSunExposureDate ?? "");
  const sunExposureDate = Number.isNaN(parsedDate.getTime())
    ? new Date(Date.UTC(new Date().getUTCFullYear(), 0, 15))
    : parsedDate;

  return {
    sidebarOpen: false,
    aboutInfoOpen: false,
    legalOpen: false,
    settingsOpen: false,
    legendOpen: false,
    legendSection: null,
    layersOpen: false,
    mapStyle,
    mapStyleOverlay,
    snowcast:
      new URLSearchParams(location.search).has("snowcast") ||
      localStorage.getItem("snowcast") === "true",
    snowcastRequest: null,
    mapFilters: { ...defaultMapFilters },
    selectedObject: null,
    markers: [],
    tracks,
    visibleSkiAreasCount: 0,
    unitSystem: getUnitSystem_NonReactive(),
    sunExposureDate,
    isDrawingTrack: false,
    drawingTrackCoordinates: [],
    terrainInspectorEnabled:
      localStorage.getItem("terrainInspectorEnabled") === "true",
    terrainExaggeration:
      parseFloat(localStorage.getItem("terrainExaggeration") || "1") || 1,
  };
}
