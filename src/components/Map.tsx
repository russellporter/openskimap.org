import mlcontour from "maplibre-contour";
import * as maplibregl from "maplibre-gl";
import { FeatureType, ViewportHint } from "openskidata-format";
import { throttle } from "throttle-debounce";
import MapFilters, { defaultMapFilters } from "../MapFilters";
import { MapMarker } from "../MapMarker";
import {
  MAP_STYLE_URLS,
  MapStyle,
  MapStyleOverlay,
  isSlopeOverlay,
} from "../MapStyle";
import {
  CameraPosition,
  CameraPositionManager,
} from "../utils/CameraPositionManager";
import type { Track } from "../utils/TrackParser";
import { computeCameraPositionFromHint } from "./CameraPosition";
import { EsriAttribution } from "./EsriAttribution";
import EventBus from "./EventBus";
import type { InfoControl } from "./InfoControl";
import { LogoControl } from "./LogoControl";
import { panToZoomLevel } from "./MapConstants";
import { getFilterRules } from "./MapFilterRules";
import { MapInteractionManager } from "./MapInteractionManager";
import {
  BaseLayerMetadata,
  computeLayerFilterUpdate,
  createTrackGeoJSON,
  createTrackLineLayer,
  createTrackOutlineLayer,
  diffTracks,
  extractBaseLayerMetadata,
  getBaseLayerVisibility,
  getContourBeforeId,
  getHillshadeVisibility,
  getSlopeOverlayBeforeId,
  getSlopeOverlaySourceId,
  getSlopeOverlayTileUrl,
  isFilterableLayer,
} from "./MapStyleHelpers";
import { getVisibleSkiAreasCount } from "./MapVisibilityUtils";
import { registerSatelliteTileProtocol } from "./SatelliteTileProtocol";
import { SearchBarControl } from "./SearchBarControl";
import { SelectedObject } from "./SelectedObject";
import type { SlopeTerrainRenderer } from "./SlopeTerrainRenderer";
import type { TerrainInspectorControl } from "./TerrainInspectorControl";
import { CameraTarget } from "./URLHistory";
import {
  addUnitSystemChangeListener_NonReactive,
  getUnitSystem_NonReactive,
} from "./UnitSystemManager";
import { UnitSystem } from "./utils/UnitHelpers";

export class Map {
  private map: maplibregl.Map;

  private eventBus: EventBus;
  private infoControl: InfoControl | null = null;
  private infoControlRequestId = 0;
  private searchBarControl: SearchBarControl;
  private markers: maplibregl.Marker[];
  private tracks: Track[] = [];
  private loaded = false;
  private layersOpen = false;
  private mapScaleControl: maplibregl.ScaleControl;

  private interactionManager: MapInteractionManager;
  private demSource: InstanceType<typeof mlcontour.DemSource>;
  private esriAttribution: EsriAttribution | null = null;
  private attributionControl: maplibregl.AttributionControl;
  private geolocateControl: maplibregl.GeolocateControl;
  private currentStyle: MapStyle | null = null;
  private currentFilters: MapFilters = defaultMapFilters;
  private currentUnitSystem: UnitSystem = getUnitSystem_NonReactive();
  private baseLayerMetadata: BaseLayerMetadata[] = [];
  private activeTrackIds: Set<string> = new Set();
  private terrainEnabled = false;
  private terrainInspectorEnabled = false;
  private terrainExaggeration = 1;
  private baseHillshadeExaggeration: Record<string, number> = {};
  private terrainInspectorControl: TerrainInspectorControl | null = null;
  private terrainInspectorRequestId = 0;
  private currentSlopeOverlay: MapStyleOverlay | null = null;

  private slopeRenderer: SlopeTerrainRenderer | null = null;
  private slopeRendererPromise: Promise<SlopeTerrainRenderer> | null = null;
  private slopeOverlayRequestId = 0;
  private sunExposureDate: Date = new Date(new Date().getFullYear(), 0, 15);
  private cameraPositionManager: CameraPositionManager;

  constructor(
    cameraPosition: CameraPosition,
    containerID: string | HTMLElement,
    eventBus: EventBus,
    cameraPositionManager: CameraPositionManager,
  ) {
    this.cameraPositionManager = cameraPositionManager;
    this.eventBus = eventBus;
    const isEmbedded = window.self !== window.top;
    this.map = new maplibregl.Map({
      container: containerID,
      center: cameraPosition.center,
      zoom: cameraPosition.zoom,
      bearing: cameraPosition.bearing,
      pitch: cameraPosition.pitch,
      hash: false, // Custom hash management
      attributionControl: false,
      cooperativeGestures: isEmbedded,
    });
    this.markers = [];
    this.searchBarControl = new SearchBarControl(eventBus, isEmbedded);

    this.interactionManager = new MapInteractionManager(this.map, eventBus);

    this.mapScaleControl = new maplibregl.ScaleControl({
      maxWidth: 80,
    });

    this.map.addControl(this.searchBarControl);
    this.map.addControl(this.mapScaleControl, "bottom-left");

    this.attributionControl = new maplibregl.AttributionControl({
      customAttribution: [
        '<a href="?legal" id="legal-attribution-link">Legal</a>',
      ],
    });
    this.map.addControl(this.attributionControl, "bottom-right");

    if (isEmbedded) {
      this.map.addControl(new LogoControl(), "bottom-right");
    }

    this.geolocateControl = new maplibregl.GeolocateControl({
      positionOptions: {
        enableHighAccuracy: true,
      },
      trackUserLocation: true,
    });
    this.map.addControl(this.geolocateControl, "bottom-right");

    navigator.permissions?.query({ name: "geolocation" }).then((result) => {
      if (result.state === "denied") {
        this.map.removeControl(this.geolocateControl);
      }
    });

    this.map.addControl(
      new maplibregl.NavigationControl({
        showCompass: true,
        showZoom: false,
      }),
      "bottom-right",
    );

    this.demSource = new mlcontour.DemSource({
      url: "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp",
      encoding: "terrarium",
      maxzoom: 16,
      worker: true,
      cacheSize: 100,
      timeoutMs: 10000,
    });

    this.demSource.setupMaplibre(maplibregl);

    // Register satellite tile protocol to filter empty tiles
    registerSatelliteTileProtocol();

    // Check if map starts with tilt and enable terrain if so
    const initialPitch = this.map.getPitch();
    if (initialPitch > 0) {
      this.terrainEnabled = true;
    }

    this.map.once("load", () => {
      this.loaded = true;

      // Initialize Esri attribution for satellite imagery
      this.esriAttribution = new EsriAttribution(
        this.map,
        "https://static.arcgis.com/attribution/World_Imagery",
        this.attributionControl,
      );
      this.esriAttribution.autoManage();

      // Add click handler for Legal attribution link
      const legalLink = document.getElementById("legal-attribution-link");
      if (legalLink) {
        legalLink.addEventListener("click", (e) => {
          e.preventDefault();
          this.eventBus.openLegal();
        });
      }
    });

    // Enable/disable terrain based on pitch
    this.map.on("pitchend", () => {
      const pitch = this.map.getPitch();
      const shouldEnableTerrain = pitch > 0 || this.terrainInspectorEnabled;

      if (shouldEnableTerrain !== this.terrainEnabled) {
        this.terrainEnabled = shouldEnableTerrain;

        // Update terrain directly without reloading style
        if (shouldEnableTerrain) {
          // Enable 3D terrain
          const terrainSource = this.map.getSource("terrain");
          if (terrainSource) {
            this.map.setTerrain({
              source: "terrain",
              exaggeration: this.terrainExaggeration,
            });
          }
        } else {
          // Disable 3D terrain
          this.map.setTerrain(null);
        }

        // Update building layer visibility directly
        if (this.map.getLayer("building-3d")) {
          this.map.setLayoutProperty(
            "building-3d",
            "visibility",
            shouldEnableTerrain ? "visible" : "none",
          );
        }
        if (this.map.getLayer("building-top")) {
          this.map.setLayoutProperty(
            "building-top",
            "visibility",
            shouldEnableTerrain ? "none" : "visible",
          );
        }
      }
    });

    this.updateScaleControlUnits(this.currentUnitSystem);
    addUnitSystemChangeListener_NonReactive({
      onUnitSystemChange: (unitSystem) => {
        this.updateScaleControlUnits(unitSystem);
        if (unitSystem === this.currentUnitSystem) {
          return;
        }
        this.currentUnitSystem = unitSystem;
        if (this.currentStyle !== null) {
          this.waitForMapLoaded(() => {
            this.applyUnitSystemToMap(unitSystem);
          });
        }
      },
      triggerWhenInitialized: false,
    });

    // Update camera position on map movement
    this.map.on("moveend", () => {
      this.cameraPositionManager.savePosition(
        this.map.getCenter(),
        this.map.getZoom(),
        this.map.getBearing(),
        this.map.getPitch(),
      );
    });
  }

  private updateScaleControlUnits(unitSystem: UnitSystem) {
    this.mapScaleControl.setUnit(unitSystem);
  }

  private getContourMultiplier(unitSystem: UnitSystem): number {
    return unitSystem === "imperial" ? 3.28084 : 1;
  }

  private getContourTextFieldExpression(
    unitSystem: UnitSystem,
  ): maplibregl.ExpressionSpecification {
    const unit = unitSystem === "imperial" ? " ft" : " m";
    return ["concat", ["get", "ele"], unit];
  }

  private getContourTiles(unitSystem: UnitSystem): string[] {
    return [
      this.demSource.contourProtocolUrl({
        multiplier: this.getContourMultiplier(unitSystem),
        thresholds: {
          11: [200, 1000],
          12: [100, 500],
          // ideally this would be a higher zoom like 14-15 but the terrain tiles are only available globally up to zoom 13
          13: [10, 100],
        },
        // Reduces the amount of tiles that need to be loaded and rendered.
        overzoom: 1,
        contourLayer: "contours",
        elevationKey: "ele",
        levelKey: "level",
      }),
    ];
  }

  private getContourLinesLayer(): maplibregl.LineLayerSpecification {
    return {
      id: "contour-lines",
      type: "line",
      source: "contours",
      "source-layer": "contours",
      paint: {
        "line-color": "rgba(0,0,0, 10%)",
        "line-width": [
          "match",
          ["get", "level"],
          1,
          1,
          0.5,
        ] as maplibregl.ExpressionSpecification,
      },
    };
  }

  private getContourLabelsLayer(
    unitSystem: UnitSystem,
  ): maplibregl.SymbolLayerSpecification {
    return {
      id: "contour-labels",
      type: "symbol",
      source: "contours",
      "source-layer": "contours",
      filter: [">", ["get", "level"], 0] as maplibregl.ExpressionSpecification,
      paint: {
        "text-halo-color": "white",
        "text-halo-width": 1,
      },
      layout: {
        "symbol-spacing": 200,
        "symbol-placement": "line",
        "text-anchor": "center",
        "text-size": 10,
        "text-field": this.getContourTextFieldExpression(unitSystem),
        "text-font": ["Noto Sans Regular"],
      },
    };
  }

  private getVisibilityOptions(
    unitSystem: UnitSystem = this.currentUnitSystem,
  ) {
    return {
      unitSystem,
      terrainEnabled: this.terrainEnabled,
      slopeOverlay: isSlopeOverlay(this.currentSlopeOverlay)
        ? this.currentSlopeOverlay
        : null,
    };
  }

  private applyFiltersToMap = () => {
    const filterRules = getFilterRules(this.currentFilters);
    const visibilityOptions = this.getVisibilityOptions();

    for (const meta of this.baseLayerMetadata) {
      if (!isFilterableLayer(meta) || !this.map.getLayer(meta.id)) {
        continue;
      }

      const { filter, visibility } = computeLayerFilterUpdate(
        meta,
        filterRules,
        visibilityOptions,
      );
      this.map.setLayoutProperty(meta.id, "visibility", visibility);
      this.map.setFilter(meta.id, filter);
    }
  };

  private applyUnitSystemToMap = (unitSystem: UnitSystem) => {
    const filterRules = getFilterRules(this.currentFilters);
    const visibilityOptions = this.getVisibilityOptions(unitSystem);

    for (const meta of this.baseLayerMetadata) {
      if (!meta.id.endsWith("-metric") && !meta.id.endsWith("-imperial")) {
        continue;
      }
      if (!this.map.getLayer(meta.id)) {
        continue;
      }

      const { visibility } = computeLayerFilterUpdate(
        meta,
        filterRules,
        visibilityOptions,
      );
      this.map.setLayoutProperty(meta.id, "visibility", visibility);
    }

    if (this.currentStyle === MapStyle.Terrain) {
      const style = this.map.getStyle();
      const beforeId = style ? getContourBeforeId(style.layers) : undefined;

      if (this.map.getLayer("contour-labels")) {
        this.map.removeLayer("contour-labels");
      }
      if (this.map.getLayer("contour-lines")) {
        this.map.removeLayer("contour-lines");
      }
      if (this.map.getSource("contours")) {
        this.map.removeSource("contours");
      }

      this.map.addSource("contours", {
        type: "vector",
        tiles: this.getContourTiles(unitSystem),
        maxzoom: 16,
      });
      this.map.addLayer(this.getContourLinesLayer(), beforeId);
      this.map.addLayer(this.getContourLabelsLayer(unitSystem), beforeId);
    }
  };

  private syncSlopeOverlayToMap = () => {
    if (this.map.getLayer("slope-terrain-overlay")) {
      this.map.removeLayer("slope-terrain-overlay");
    }

    const style = this.map.getStyle();
    if (style) {
      for (const sourceId of Object.keys(style.sources)) {
        if (
          sourceId.startsWith("slope-terrain-") &&
          this.map.getSource(sourceId)
        ) {
          this.map.removeSource(sourceId);
        }
      }
    }

    const activeOverlay = isSlopeOverlay(this.currentSlopeOverlay)
      ? this.currentSlopeOverlay
      : null;

    if (activeOverlay && this.slopeRenderer?.checkSupport()) {
      this.slopeRenderer.registerSlopeProtocol();
      const sourceName = getSlopeOverlaySourceId(activeOverlay);
      const tileUrl = getSlopeOverlayTileUrl(
        activeOverlay,
        this.demSource.sharedDemProtocolUrl,
        this.slopeRenderer.sunExposureDate,
      );

      this.map.addSource(sourceName, {
        type: "raster",
        tiles: [tileUrl],
        tileSize: 512,
        minzoom: 5,
        maxzoom: 16,
      });

      const updatedStyle = this.map.getStyle();
      const beforeId = updatedStyle
        ? getSlopeOverlayBeforeId(updatedStyle.layers)
        : undefined;

      this.map.addLayer(
        {
          id: "slope-terrain-overlay",
          type: "raster",
          source: sourceName,
          paint: {
            "raster-opacity": 0.3,
          },
        },
        beforeId,
      );
    }

    if (this.map.getLayer("hillshade")) {
      this.map.setLayoutProperty(
        "hillshade",
        "visibility",
        getHillshadeVisibility(activeOverlay),
      );
    }
  };

  private syncTracksToMap = () => {
    const { removedIds, addedOrUpdated } = diffTracks(
      this.activeTrackIds,
      this.tracks,
    );

    for (const trackId of removedIds) {
      const layerId = `track-line-${trackId}`;
      const outlineLayerId = `track-line-outline-${trackId}`;
      const sourceId = `track-${trackId}`;
      if (this.map.getLayer(layerId)) {
        this.map.removeLayer(layerId);
      }
      if (this.map.getLayer(outlineLayerId)) {
        this.map.removeLayer(outlineLayerId);
      }
      if (this.map.getSource(sourceId)) {
        this.map.removeSource(sourceId);
      }
    }

    const beforeId = this.map.getLayer("other-ski-area-icons")
      ? "other-ski-area-icons"
      : undefined;

    for (const track of addedOrUpdated) {
      const sourceId = `track-${track.id}`;
      const outlineLayerId = `track-line-outline-${track.id}`;
      const layerId = `track-line-${track.id}`;
      const featureData = createTrackGeoJSON(track);
      const existingSource = this.map.getSource(sourceId) as
        maplibregl.GeoJSONSource | undefined;

      if (existingSource) {
        existingSource.setData(featureData);
        if (this.map.getLayer(layerId)) {
          this.map.setPaintProperty(layerId, "line-color", track.color);
        }
      } else {
        this.map.addSource(sourceId, {
          type: "geojson",
          data: featureData,
        });
      }

      if (!this.map.getLayer(outlineLayerId)) {
        this.map.addLayer(
          createTrackOutlineLayer(track.id, sourceId),
          beforeId,
        );
      }
      if (!this.map.getLayer(layerId)) {
        this.map.addLayer(
          createTrackLineLayer(track.id, sourceId, track.color),
          beforeId,
        );
      }
    }

    this.activeTrackIds = new Set(this.tracks.map((track) => track.id));
  };

  private waitForMapLoaded = (closure: () => void) => {
    if (this.loaded) {
      closure();
    } else {
      this.map.once("load", closure);
    }
  };

  setSelectedObject = (selectedObject: SelectedObject | null) => {
    const requestId = ++this.infoControlRequestId;
    const viewportHint = selectedObject?.feature?.properties.viewportHint;
    if (
      selectedObject?.pan !== undefined &&
      viewportHint &&
      selectedObject.feature
    ) {
      this.goToViewport(
        viewportHint,
        selectedObject.pan?.animate !== false,
        selectedObject.showInfo,
        selectedObject.feature.properties.type,
      );
    }

    if (
      this.infoControl !== null &&
      selectedObject &&
      this.infoControl._info.id === selectedObject.id &&
      selectedObject.showInfo
    ) {
      this.infoControl.updateInfo(selectedObject);
      return;
    }

    if (this.infoControl !== null) {
      this.map.removeControl(this.infoControl);
      this.infoControl = null;
    }

    if (
      selectedObject !== null &&
      selectedObject.feature &&
      selectedObject.showInfo
    ) {
      import("./InfoControl")
        .then(({ InfoControl }) => {
          if (requestId !== this.infoControlRequestId) {
            return;
          }
          this.infoControl = new InfoControl(selectedObject, this.eventBus);
          this.map.addControl(this.infoControl);
        })
        .catch((error) => {
          console.error("Failed to load InfoControl:", error);
        });
    }
  };

  jumpTo = (center: maplibregl.LngLatLike) => {
    this.map.jumpTo({ center: center, zoom: panToZoomLevel });
  };

  flyTo = (center: maplibregl.LngLatLike, zoom: number = panToZoomLevel) => {
    this.map.flyTo({ center: center, zoom: zoom });
  };

  jumpToCamera = (camera: CameraTarget) => {
    this.waitForMapLoaded(() => {
      this.map.jumpTo({
        center: [camera.longitude, camera.latitude],
        zoom: camera.zoom,
        ...(camera.bearing !== undefined ? { bearing: camera.bearing } : {}),
        ...(camera.pitch !== undefined ? { pitch: camera.pitch } : {}),
      });
    });
  };

  goToViewport = (
    hint: ViewportHint,
    animate: boolean,
    isInfoCardShown: boolean,
    featureType: FeatureType,
  ) => {
    const position = computeCameraPositionFromHint(
      hint,
      this.map,
      isInfoCardShown,
      featureType,
    );
    if (animate) {
      this.map.flyTo({
        center: position.center,
        zoom: position.zoom,
        bearing: position.bearing,
        pitch: position.pitch,
        duration: 2000,
      });
    } else {
      this.map.jumpTo({
        center: position.center,
        zoom: position.zoom,
        bearing: position.bearing,
        pitch: position.pitch,
      });
    }
  };

  setStyle = (style: MapStyle) => {
    this.currentStyle = style;
    this.map.setStyle(MAP_STYLE_URLS[style], {
      transformStyle: (_, newStyle) => {
        const unitSystem = getUnitSystem_NonReactive();
        this.currentUnitSystem = unitSystem;
        this.baseLayerMetadata = extractBaseLayerMetadata(newStyle.layers);
        this.baseHillshadeExaggeration = {};

        const visibilityOptions = this.getVisibilityOptions(unitSystem);
        const filterRules = getFilterRules(this.currentFilters);

        // Apply visibility and filter rules to layers
        const updatedLayers = newStyle.layers.map((layer, index) => {
          const meta = this.baseLayerMetadata[index];
          const baseVisibility = getBaseLayerVisibility(
            layer.id,
            visibilityOptions,
          );
          let updatedLayer: any = layer;

          if (baseVisibility !== null) {
            updatedLayer = {
              ...layer,
              layout: {
                ...layer.layout,
                visibility: baseVisibility,
              },
            };
          }

          if (isFilterableLayer(meta)) {
            const { filter, visibility } = computeLayerFilterUpdate(
              meta,
              filterRules,
              visibilityOptions,
            );
            if (visibility === "none") {
              updatedLayer = {
                ...updatedLayer,
                layout: {
                  ...updatedLayer.layout,
                  visibility: "none",
                },
              };
            }
            if (filter !== null && filter !== meta.filter) {
              updatedLayer = {
                ...updatedLayer,
                filter,
              };
            }
          }

          // Apply hillshade exaggeration multiplier
          if (updatedLayer.type === "hillshade") {
            const baseExaggeration =
              updatedLayer.paint?.["hillshade-exaggeration"] ?? 0.5;
            this.baseHillshadeExaggeration[updatedLayer.id] = baseExaggeration;
            updatedLayer = {
              ...updatedLayer,
              paint: {
                ...updatedLayer.paint,
                "hillshade-exaggeration": Math.min(
                  0.7,
                  baseExaggeration * Math.sqrt(this.terrainExaggeration),
                ),
              },
            };
          }

          return updatedLayer;
        });

        // Handle 3D terrain for all styles
        let baseStyle = {
          ...newStyle,
          layers: updatedLayers,
          terrain:
            this.terrainEnabled || this.terrainInspectorEnabled
              ? {
                  source: "terrain",
                  ...newStyle.terrain,
                  exaggeration: this.terrainExaggeration,
                }
              : undefined,
        };

        // Modify terrain source if it exists to use the same demSource to avoid double loading
        if (
          baseStyle.sources.terrain &&
          baseStyle.sources.terrain.type === "raster-dem"
        ) {
          baseStyle.sources.terrain = {
            ...baseStyle.sources.terrain,
            tiles: [this.demSource.sharedDemProtocolUrl],
          };
        }

        // Modify satellite source to use custom protocol that filters empty tiles
        if (
          baseStyle.sources.satellite &&
          baseStyle.sources.satellite.type === "raster"
        ) {
          baseStyle.sources.satellite = {
            ...baseStyle.sources.satellite,
            tiles: ["satellite-filtered://{z}/{y}/{x}"],
          };
        }

        if (style == MapStyle.Terrain) {
          // Hillshade is defined as a separate source than the 3d terrain (see https://github.com/maplibre/maplibre-gl-js/issues/2035 for details)
          if (
            baseStyle.sources.hillshade &&
            baseStyle.sources.hillshade.type === "raster-dem"
          ) {
            baseStyle.sources.hillshade = {
              ...baseStyle.sources.hillshade,
              tiles: [this.demSource.sharedDemProtocolUrl],
            };
          }

          // Add contour layers to the terrain style
          baseStyle = {
            ...baseStyle,
            sources: {
              ...baseStyle.sources,
              contours: {
                type: "vector" as const,
                tiles: this.getContourTiles(unitSystem),
                maxzoom: 16,
              },
            },
            layers: [
              ...baseStyle.layers,
              this.getContourLinesLayer(),
              this.getContourLabelsLayer(unitSystem),
            ],
          };
        }

        // Add slope terrain overlay if enabled
        const activeOverlay = isSlopeOverlay(this.currentSlopeOverlay)
          ? this.currentSlopeOverlay
          : null;
        if (activeOverlay && this.slopeRenderer?.checkSupport()) {
          this.slopeRenderer.registerSlopeProtocol();
          // Add slope terrain source with style parameter
          const sourceName = getSlopeOverlaySourceId(activeOverlay);
          if (!baseStyle.sources[sourceName]) {
            const tileUrl = getSlopeOverlayTileUrl(
              activeOverlay,
              this.demSource.sharedDemProtocolUrl,
              this.slopeRenderer.sunExposureDate,
            );

            baseStyle.sources[sourceName] = {
              type: "raster",
              tiles: [tileUrl],
              tileSize: 512,
              minzoom: 5,
              maxzoom: 16,
            };
          }

          // Add slope terrain layer after the park or satellite layer
          const baseIndex = baseStyle.layers.findIndex(
            (layer) => layer.id === "park" || layer.id === "satellite",
          );
          const insertIndex =
            baseIndex >= 0 ? baseIndex + 1 : baseStyle.layers.length;
          baseStyle.layers.splice(insertIndex, 0, {
            id: "slope-terrain-overlay",
            type: "raster",
            source: sourceName,
            paint: {
              "raster-opacity": 0.3,
            },
          });
        }

        // Add track layers
        this.tracks.forEach((track) => {
          const sourceId = `track-${track.id}`;

          // Add track source
          baseStyle.sources[sourceId] = {
            type: "geojson",
            data: createTrackGeoJSON(track),
          };

          // Add track layers before other-ski-area-icons
          const baseIndex = baseStyle.layers.findIndex(
            (layer) => layer.id === "other-ski-area-icons",
          );
          const insertIndex =
            baseIndex >= 0 ? baseIndex : baseStyle.layers.length;

          // Add white outline layer (wider, underneath)
          baseStyle.layers.splice(
            insertIndex,
            0,
            createTrackOutlineLayer(track.id, sourceId),
          );

          // Add colored line layer (on top)
          baseStyle.layers.splice(
            insertIndex + 1,
            0,
            createTrackLineLayer(track.id, sourceId, track.color),
          );
        });
        this.activeTrackIds = new Set(this.tracks.map((track) => track.id));

        return baseStyle;
      },
    });
  };

  private setFiltersUnthrottled = (filters: MapFilters) => {
    this.currentFilters = filters;
    if (this.currentStyle === null) {
      return;
    }
    this.waitForMapLoaded(() => {
      this.applyFiltersToMap();
      this.updateVisibleSkiAreasCountUnthrottled();
    });
  };

  setFilters = throttle(100, this.setFiltersUnthrottled);

  setLayersOpen = (open: boolean) => {
    this.waitForMapLoaded(() => {
      this.layersOpen = open;
      if (open) {
        this.map.on("render", this.updateVisibleSkiAreasCount);
      } else {
        this.map.off("render", this.updateVisibleSkiAreasCount);
      }

      this.updateVisibleSkiAreasCountUnthrottled();
    });
  };

  // Read the unexaggerated DEM, including when the map is in 2D.
  elevationAt = async (lng: number, lat: number) => {
    const zoom = 12;
    const point = maplibregl.MercatorCoordinate.fromLngLat([lng, lat]);
    const x = point.x * 2 ** zoom,
      y = point.y * 2 ** zoom;
    const tile = await this.demSource.getDemTile(
      zoom,
      Math.floor(x),
      Math.floor(y),
    );
    const height =
      tile.data[
        Math.floor((y % 1) * tile.height) * tile.width +
          Math.floor((x % 1) * tile.width)
      ];
    return Number.isFinite(height) && height > -10000
      ? Math.round(height)
      : undefined;
  };

  getCenter = () => {
    return this.map.getCenter();
  };

  getZoom = () => {
    return this.map.getZoom();
  };

  setMarkers = (markers: MapMarker[]) => {
    for (const marker of this.markers) {
      marker.remove();
    }
    this.markers = [];
    for (const marker of markers) {
      const maplibreMarker = new maplibregl.Marker()
        .setLngLat([marker.coordinates[0], marker.coordinates[1]])
        .addTo(this.map);
      this.markers.push(maplibreMarker);
    }
  };

  private updateVisibleSkiAreasCountUnthrottled = () => {
    if (!this.layersOpen) {
      return;
    }

    this.eventBus.setVisibleSkiAreasCount(
      getVisibleSkiAreasCount(this.map, this.currentFilters),
    );
  };

  private updateVisibleSkiAreasCount = throttle(
    1000,
    this.updateVisibleSkiAreasCountUnthrottled,
  );

  private loadSlopeRenderer = (): Promise<SlopeTerrainRenderer> => {
    if (this.slopeRenderer) {
      return Promise.resolve(this.slopeRenderer);
    }

    if (!this.slopeRendererPromise) {
      this.slopeRendererPromise = import("./SlopeTerrainRenderer")
        .then(({ SlopeTerrainRenderer }) => {
          const renderer = new SlopeTerrainRenderer(this.demSource);
          renderer.sunExposureDate = this.sunExposureDate;
          this.slopeRenderer = renderer;
          return renderer;
        })
        .catch((error) => {
          this.slopeRendererPromise = null;
          throw error;
        });
    }

    return this.slopeRendererPromise;
  };

  setSlopeOverlay = (overlay: MapStyleOverlay | null) => {
    const requestId = ++this.slopeOverlayRequestId;

    if (isSlopeOverlay(overlay)) {
      this.loadSlopeRenderer()
        .then((renderer) => {
          this.waitForMapLoaded(() => {
            if (
              requestId !== this.slopeOverlayRequestId ||
              overlay === this.currentSlopeOverlay
            ) {
              return;
            }

            if (!renderer.checkSupport()) {
              console.error("Slope terrain rendering requires WebGL 2 support");
              return;
            }

            renderer.registerSlopeProtocol();
            this.currentSlopeOverlay = overlay;

            if (this.currentStyle !== null) {
              this.syncSlopeOverlayToMap();
            }
          });
        })
        .catch((error) => {
          console.error("Failed to load SlopeTerrainRenderer:", error);
        });
      return;
    }

    this.waitForMapLoaded(() => {
      if (
        requestId !== this.slopeOverlayRequestId ||
        overlay === this.currentSlopeOverlay
      ) {
        return; // No change needed
      }

      this.currentSlopeOverlay = overlay;

      if (this.currentStyle !== null) {
        this.syncSlopeOverlayToMap();
      }
    });
  };

  getSlopeOverlayEnabled = (): boolean => {
    return isSlopeOverlay(this.currentSlopeOverlay);
  };

  getCurrentSlopeOverlay = (): MapStyleOverlay | null => {
    return this.currentSlopeOverlay;
  };

  setSunExposureDate = (date: Date) => {
    this.sunExposureDate = date;
    if (this.slopeRenderer) {
      this.slopeRenderer.sunExposureDate = date;
      if (
        this.currentSlopeOverlay === MapStyleOverlay.SunExposure &&
        this.currentStyle !== null
      ) {
        this.waitForMapLoaded(() => {
          if (this.currentSlopeOverlay === MapStyleOverlay.SunExposure) {
            this.syncSlopeOverlayToMap();
          }
        });
      }
    }
  };

  setTracks = (tracks: Track[]) => {
    this.tracks = tracks;
    if (this.currentStyle === null) {
      return;
    }
    this.waitForMapLoaded(() => {
      this.syncTracksToMap();
    });
  };

  setTerrainExaggeration = (exaggeration: number) => {
    this.terrainExaggeration = exaggeration;
    this.waitForMapLoaded(() => {
      if (this.terrainEnabled || this.terrainInspectorEnabled) {
        this.map.setTerrain({ source: "terrain", exaggeration });
      }
      this.updateHillshadeExaggeration();
      if (this.terrainInspectorControl) {
        this.terrainInspectorControl.terrainExaggeration = exaggeration;
      }
    });
  };

  private updateHillshadeExaggeration = () => {
    const style = this.map.getStyle();
    if (!style) return;
    for (const layer of style.layers) {
      if (layer.type === "hillshade") {
        const baseExaggeration =
          this.baseHillshadeExaggeration[layer.id] ?? 0.5;
        this.map.setPaintProperty(
          layer.id,
          "hillshade-exaggeration",
          Math.min(0.7, baseExaggeration * Math.sqrt(this.terrainExaggeration)),
        );
      }
    }
  };

  setTerrainInspectorEnabled = (enabled: boolean) => {
    this.terrainInspectorEnabled = enabled;
    const requestId = ++this.terrainInspectorRequestId;
    this.waitForMapLoaded(() => {
      if (requestId !== this.terrainInspectorRequestId) {
        return;
      }

      if (enabled) {
        if (!this.terrainEnabled) {
          const terrainSource = this.map.getSource("terrain");
          if (terrainSource) {
            this.map.setTerrain({
              source: "terrain",
              exaggeration: this.terrainExaggeration,
            });
          }
        }
        if (!this.terrainInspectorControl) {
          import("./TerrainInspectorControl")
            .then(({ TerrainInspectorControl }) => {
              if (
                requestId !== this.terrainInspectorRequestId ||
                !this.terrainInspectorEnabled ||
                this.terrainInspectorControl
              ) {
                return;
              }
              this.terrainInspectorControl = new TerrainInspectorControl(
                this.map,
                this.geolocateControl,
              );
              this.terrainInspectorControl.terrainExaggeration =
                this.terrainExaggeration;
              this.map.addControl(this.terrainInspectorControl, "bottom-left");
            })
            .catch((error) => {
              console.error("Failed to load TerrainInspectorControl:", error);
            });
        }
      } else {
        if (this.terrainInspectorControl) {
          this.map.removeControl(this.terrainInspectorControl);
          this.terrainInspectorControl = null;
        }
        if (this.map.getPitch() === 0 && !this.terrainEnabled) {
          this.map.setTerrain(null);
        }
      }
    });
  };

  expandSearch = () => {
    this.searchBarControl.expandSearch();
  };

  addControl = (control: maplibregl.IControl, position?: string) => {
    this.map.addControl(control, position as maplibregl.ControlPosition);
  };

  getMaplibreMap = (): maplibregl.Map => {
    return this.map;
  };

  setDrawingMode = (enabled: boolean): void => {
    this.interactionManager.setInteractionsEnabled(!enabled);
  };
}
