import { Button, Typography } from "@mui/material";
import turfDistance from "@turf/distance";
import turfNearestPointOnLine from "@turf/nearest-point-on-line";
import {
  CategoryScale,
  Chart,
  ChartData,
  ChartEvent,
  ChartOptions,
  Filler,
  LinearScale,
  LineElement,
  Plugin,
  PointElement,
  ScriptableContext,
} from "chart.js";
import * as maplibregl from "maplibre-gl";
import memoize from "memoize-one";
import {
  ElevationData,
  getElevationData,
  getEstimatedRunDifficulty,
  getRunColor,
  getSlopeGradingScale,
  RunDifficulty,
  RunFeature,
  RunProperties,
} from "openskidata-format";
import * as React from "react";
import { Line } from "react-chartjs-2";
import { formattedSlope } from "./utils/formattedSlope";
import {
  computePaddedBoundingBox,
  findSegmentIndex,
  getInterpolatedElevation,
  getInterpolatedSlope,
  interpolateLngLatAtDistance,
  isPointInBoundingBox,
  resampleElevationPoints,
} from "./utils/heightProfileMath";
import * as UnitHelpers from "./utils/UnitHelpers";

Chart.register(LinearScale);
Chart.register(CategoryScale);
Chart.register(PointElement);
Chart.register(LineElement);
Chart.register(Filler);

export interface HeightProfileProps {
  feature: GeoJSON.Feature<GeoJSON.LineString, RunProperties>;
  elevationData: ElevationData;
  unitSystem: UnitHelpers.UnitSystem;
  map?: maplibregl.Map; // Map is optional to allow the component to be used without highlight functionality
}

interface OverlayData {
  distance: number;
  elevation: number;
  slopeDegrees: number;
  slopePercent: number;
  pixelX: number;
  pixelY: number;
}

interface HeightProfileState {
  overlayData: OverlayData | null;
  mapHoverOverlay: OverlayData | null;
  selection: [] | [number] | [number, number];
}

interface ElevationDifficultyAndDistance {
  x: number;
  y: number;
  difficulty: RunDifficulty | null;
}

export class HeightProfile extends React.Component<
  HeightProfileProps,
  HeightProfileState
> {
  private marker: maplibregl.Marker | null = null;
  private chartRef = React.createRef<
    Chart<"line", { x: number; y: number }[]> | undefined
  >();
  private chartWidth = 0;
  private highlightPixelCoords: { x: number; y: number } | null = null;
  private chartHoverPixelCoords: { x: number; y: number } | null = null;
  private mapHighlightDistance: number | null = null;
  private mapHighlightElevation: number | null = null;
  private pendingMapMouseMoveLngLat: maplibregl.LngLat | null = null;
  private mapMouseMoveRafId: number | null = null;
  private gradientCache: {
    left: number;
    right: number;
    feature: RunFeature;
    smoothedDifficulties: ElevationDifficultyAndDistance[];
    gradient: CanvasGradient;
  } | null = null;

  private readonly plugins: Plugin<"line">[] = [
    {
      id: "runSection",
      afterDatasetsDraw: ({ ctx, chartArea, scales }) => {
        const selected = this.state.selection;
        if (!selected.length) return;
        const points = this.geometryPoints(
          this.props.elevationData.profileGeometry,
        );
        const pixels = selected.map((index) =>
          scales.x.getPixelForValue(points[index].x),
        );
        const { top, height } = chartArea;
        ctx.save();
        if (pixels.length === 2) {
          ctx.fillStyle = "rgba(25, 118, 210, 0.15)";
          ctx.fillRect(pixels[0], top, pixels[1] - pixels[0], height);
        }
        ctx.fillStyle = "#1565c0";
        for (const x of pixels) ctx.fillRect(x - 1, top, 2, height);
        ctx.restore();
      },
    },
    {
      id: "customPointStyle",
      afterDraw: (chart) => {
        this.chartWidth = chart.width;
        const ctx = chart.ctx;
        const POINT_RADIUS = 8;

        // Helper function to draw a point marker
        const drawPointMarker = (x: number, y: number) => {
          ctx.save();
          ctx.beginPath();
          ctx.arc(x, y, POINT_RADIUS, 0, Math.PI * 2);
          ctx.strokeStyle = "#000";
          ctx.lineWidth = 2;
          ctx.stroke();
          ctx.restore();
        };

        // Draw hovered point on the chart (continuously positioned)
        if (this.chartHoverPixelCoords) {
          drawPointMarker(
            this.chartHoverPixelCoords.x,
            this.chartHoverPixelCoords.y,
          );
        }

        // Draw highlight from map hovering using instance pixel coordinates
        if (
          this.mapHighlightDistance !== null &&
          this.mapHighlightElevation !== null &&
          chart.scales?.x &&
          chart.scales?.y
        ) {
          const x = chart.scales.x.getPixelForValue(this.mapHighlightDistance);
          const y = chart.scales.y.getPixelForValue(this.mapHighlightElevation);
          this.highlightPixelCoords = { x, y };
          drawPointMarker(x, y);
        } else if (this.highlightPixelCoords) {
          drawPointMarker(
            this.highlightPixelCoords.x,
            this.highlightPixelCoords.y,
          );
        }
      },
    },
  ];

  paddedBoundingBox = memoize((profileGeometry: GeoJSON.LineString) => {
    return computePaddedBoundingBox(profileGeometry, 250);
  });

  // Keep the original samples so section statistics match the full run.
  geometryPoints = memoize((profileGeometry: GeoJSON.LineString) => {
    return profileGeometry.coordinates.reduce(
      (result, coord, index, coords) => {
        if (index === 0) {
          result.push({ x: 0, y: coord[2] });
        } else {
          const prevCoord = coords[index - 1];
          const from = [prevCoord[0], prevCoord[1]];
          const to = [coord[0], coord[1]];
          const segmentDistance = turfDistance(from, to, {
            units: "meters",
          });
          const totalDistance = result[index - 1].x + segmentDistance;
          result.push({ x: totalDistance, y: coord[2] });
        }
        return result;
      },
      [] as { x: number; y: number }[],
    );
  });

  calculateRawElevationsAndDistance = memoize(
    (profileGeometry: GeoJSON.LineString, resolution: number) => {
      const geometryPoints = this.geometryPoints(profileGeometry);
      return resampleElevationPoints(geometryPoints, resolution);
    },
  );

  // Memoized function to calculate difficulty per-segment from raw elevation data
  calculateSegmentDifficulties = memoize(
    (
      rawElevationsAndDistance: { x: number; y: number }[],
      feature: RunFeature,
    ): ElevationDifficultyAndDistance[] => {
      if (rawElevationsAndDistance.length === 0) return [];

      const difficultyScheme = getSlopeGradingScale(feature);
      const result: ElevationDifficultyAndDistance[] = [];

      for (let i = 0; i < rawElevationsAndDistance.length; i++) {
        const current = rawElevationsAndDistance[i];
        let difficulty: RunDifficulty | null = null;

        if (i < rawElevationsAndDistance.length - 1) {
          const next = rawElevationsAndDistance[i + 1];
          const horizontalDistance = next.x - current.x;
          if (horizontalDistance > 0) {
            const steepness = (current.y - next.y) / horizontalDistance;
            difficulty = getEstimatedRunDifficulty(steepness, difficultyScheme);
          }
        } else if (result.length > 0) {
          // Last point inherits difficulty from previous segment
          difficulty = result[result.length - 1].difficulty;
        }

        result.push({ x: current.x, y: current.y, difficulty });
      }

      return result;
    },
  );

  getSmoothedDifficulties = memoize(
    (rawDifficulties: ElevationDifficultyAndDistance[]) => {
      return smoothDifficulties(rawDifficulties);
    },
  );

  getChartData = memoize(
    (
      rawElevationsAndDistance: { x: number; y: number }[],
      feature: RunFeature,
      smoothedDifficulties: ElevationDifficultyAndDistance[],
    ): ChartData<"line", { x: number; y: number }[]> => {
      return {
        datasets: [
          {
            fill: true,
            backgroundColor: (context: ScriptableContext<"line">) =>
              this.getBackgroundGradient(
                context.chart,
                feature,
                smoothedDifficulties,
              ),
            borderWidth: 2,
            borderColor: "rgba(0, 0, 0, 0.15)",
            tension: 0.3, // Add bezier curve tension for smoothing
            // Don't show points on the line, we add our own through a plugin
            pointRadius: 0,
            pointHitRadius: 5,
            pointHoverRadius: 0,
            // Set z-index (higher number = lower in stack)
            order: 10,
            data: rawElevationsAndDistance,
          },
        ],
      };
    },
  );

  getChartOptions = memoize(
    (
      distance: number,
      verticalInMeters: number,
      minElevationInMeters: number,
      unitSystem: UnitHelpers.UnitSystem,
      rawElevationsAndDistance: { x: number; y: number }[],
    ): ChartOptions<"line"> => {
      return {
        animation: {
          duration: 0, // general animation time
        },
        responsive: true,
        maintainAspectRatio: true,
        elements: {
          line: {
            tension: 0.3, // Bezier curve tension factor (0=straight lines, 1=maximum curves)
          },
          point: {
            radius: 0, // Don't show points by default
          },
        },
        plugins: {
          legend: {
            display: false,
          },
          tooltip: {
            enabled: false,
          },
        },
        hover: {
          mode: "index",
          intersect: false,
          includeInvisible: true,
        },
        scales: {
          x: {
            type: "linear",
            min: 0,
            max: distance,
            grid: {
              display: true,
              color: "rgba(0,0,0,0.05)",
            },
            ticks: {
              maxRotation: 0, // Keep labels horizontal
              autoSkipPadding: 20, // Ensure labels don't overlap
              callback: (value: string | number) => {
                return UnitHelpers.distanceText({
                  distanceInMeters: Number(value),
                  unitSystem,
                  forceLongestUnit: true,
                  withSpace: true,
                });
              },
            },
          },
          y: {
            type: "linear",
            suggestedMax:
              Math.max(verticalInMeters, 100) + minElevationInMeters,
            grid: {
              display: true,
              color: "rgba(0,0,0,0.05)",
            },
            ticks: {
              callback: (elevation: string | number) => {
                return UnitHelpers.heightText(Number(elevation), unitSystem);
              },
            },
          },
        },
        onClick: (event, _, chart) => {
          if (event.x === null || distance <= 0) return;
          const position = chart.scales.x.getValueForPixel(event.x);
          if (position !== undefined) this.selectPoint(position);
        },
        onHover: (event, _, chart) => {
          this.onHover(event, chart, distance, rawElevationsAndDistance);
        },
      };
    },
  );

  constructor(props: HeightProfileProps) {
    super(props);

    this.state = {
      selection: [],
      overlayData: null,
      mapHoverOverlay: null,
    };
  }

  componentDidMount() {
    // Set up map event listeners if map is provided
    if (this.props.map) {
      this.props.map.on("mousemove", this._onMapMouseMove);
      this.props.map.on("mouseout", this._onMapMouseOut);
    }
  }

  componentDidUpdate(
    prevProps: HeightProfileProps,
    prevState: HeightProfileState,
  ) {
    // Handle map reference changes
    if (prevProps.map !== this.props.map) {
      this.cancelPendingMapMouseMove();

      if (prevProps.map) {
        prevProps.map.off("mousemove", this._onMapMouseMove);
        prevProps.map.off("mouseout", this._onMapMouseOut);
      }

      if (this.props.map) {
        this.props.map.on("mousemove", this._onMapMouseMove);
        this.props.map.on("mouseout", this._onMapMouseOut);
      }

      this.clearMapHighlight();
    }

    if (
      prevProps.elevationData.profileGeometry !==
      this.props.elevationData.profileGeometry
    ) {
      this.cancelPendingMapMouseMove();
      this.clearMapHighlight();
      this.clearMarker();
    }

    if (prevState.selection !== this.state.selection) {
      this.chartRef.current?.draw();
    }
  }

  componentWillUnmount() {
    this.cancelPendingMapMouseMove();

    if (this.props.map) {
      this.props.map.off("mousemove", this._onMapMouseMove);
      this.props.map.off("mouseout", this._onMapMouseOut);
    }

    // Clean up marker without triggering setState or chart redraws
    this.removeMapMarker();
  }

  private getBackgroundGradient(
    chart: Chart,
    feature: RunFeature,
    smoothedDifficulties: ElevationDifficultyAndDistance[],
  ): CanvasGradient | string {
    const xScale = chart.scales.x;
    if (!xScale) {
      return "transparent";
    }

    const left = xScale.getPixelForValue(xScale.min);
    const right = xScale.getPixelForValue(xScale.max);

    if (Number.isNaN(left) || Number.isNaN(right) || left === right) {
      return "transparent";
    }

    const cached = this.gradientCache;
    if (
      cached &&
      cached.left === left &&
      cached.right === right &&
      cached.feature === feature &&
      cached.smoothedDifficulties === smoothedDifficulties
    ) {
      return cached.gradient;
    }

    const gradientFill = chart.ctx.createLinearGradient(left, 0, right, 0);
    const gradient = configureChartGradient(
      feature,
      smoothedDifficulties,
      gradientFill,
    );

    this.gradientCache = {
      left,
      right,
      feature,
      smoothedDifficulties,
      gradient,
    };

    return gradient;
  }

  private cancelPendingMapMouseMove = () => {
    if (this.mapMouseMoveRafId !== null) {
      cancelAnimationFrame(this.mapMouseMoveRafId);
      this.mapMouseMoveRafId = null;
    }
    this.pendingMapMouseMoveLngLat = null;
  };

  // Map event handlers
  _onMapMouseMove = (e: maplibregl.MapMouseEvent) => {
    this.pendingMapMouseMoveLngLat = e.lngLat;
    if (this.mapMouseMoveRafId === null) {
      this.mapMouseMoveRafId = requestAnimationFrame(this._flushMapMouseMove);
    }
  };

  _flushMapMouseMove = () => {
    this.mapMouseMoveRafId = null;
    const lngLat = this.pendingMapMouseMoveLngLat;
    this.pendingMapMouseMoveLngLat = null;
    this.updateMapHighlight(lngLat);
  };

  _onMapMouseOut = () => {
    this.cancelPendingMapMouseMove();
    this.clearMapHighlight();
  };

  private clearMapHighlight = () => {
    const hadHighlight =
      this.mapHighlightDistance !== null ||
      this.highlightPixelCoords !== null ||
      this.state.mapHoverOverlay !== null;

    if (!hadHighlight) {
      return;
    }

    this.mapHighlightDistance = null;
    this.mapHighlightElevation = null;
    this.highlightPixelCoords = null;
    if (this.chartHoverPixelCoords === null) {
      this.removeMapMarker();
    }
    this.chartRef.current?.draw();
    if (this.state.mapHoverOverlay !== null) {
      this.setState({ mapHoverOverlay: null });
    }
  };

  private updateMapHighlight = (lngLat: maplibregl.LngLat | null) => {
    const elevationData = this.props.elevationData;
    if (!elevationData || lngLat === null) {
      this.clearMapHighlight();
      return;
    }

    const resolved = this.convertChartHighlightPosition(
      lngLat,
      elevationData.profileGeometry,
    );

    if (resolved === null) {
      this.clearMapHighlight();
      return;
    }

    this.markPositionOnMap(
      new maplibregl.LngLat(resolved.coords[0], resolved.coords[1]),
    );

    const distance = resolved.distance;
    if (
      distance === this.mapHighlightDistance &&
      this.highlightPixelCoords !== null
    ) {
      return;
    }

    const rawElevationsAndDistance = this.calculateRawElevationsAndDistance(
      elevationData.profileGeometry,
      this.props.feature.properties.elevationProfile!.resolution,
    );
    const elevation = getInterpolatedElevation(
      rawElevationsAndDistance,
      distance,
    );
    const slope = getInterpolatedSlope(rawElevationsAndDistance, distance);

    this.mapHighlightDistance = distance;
    this.mapHighlightElevation = elevation;

    const chart = this.chartRef.current;
    if (!chart || !chart.scales?.x || !chart.scales?.y) {
      return;
    }

    const pixelX = chart.scales.x.getPixelForValue(distance);
    const pixelY = chart.scales.y.getPixelForValue(elevation);
    this.highlightPixelCoords = { x: pixelX, y: pixelY };
    chart.draw();

    const mapHoverOverlay: OverlayData = {
      distance,
      elevation,
      slopeDegrees: slope.degrees,
      slopePercent: slope.percent,
      pixelX,
      pixelY,
    };

    if (!isSameOverlayData(this.state.mapHoverOverlay, mapHoverOverlay)) {
      this.setState({ mapHoverOverlay });
    }
  };

  onHover(
    event: ChartEvent,
    chart: Chart,
    distance: number,
    rawElevationsAndDistance: { x: number; y: number }[],
  ): void {
    const area = chart.chartArea;
    const x = event.x;
    const y = event.y;

    if (x === null || y === null) {
      this.clearMarker();
      return;
    }

    const left = area.left;
    const right = area.right;
    if (x < left || x > right || right === left) {
      this.clearMarker();
      return;
    }

    if (y > area.bottom || y < area.top) {
      this.clearMarker();
      return;
    }

    const position = ((x - left) / (right - left)) * distance;
    const profileGeometry = this.props.elevationData.profileGeometry;
    const geometryPoints = this.geometryPoints(profileGeometry);
    const hoveredCoord = interpolateLngLatAtDistance(
      profileGeometry.coordinates,
      geometryPoints,
      position,
    );
    if (hoveredCoord === null) {
      this.clearMarker();
      return;
    }

    this.markPositionOnMap(
      new maplibregl.LngLat(hoveredCoord[0], hoveredCoord[1]),
    );

    const elevation = getInterpolatedElevation(
      rawElevationsAndDistance,
      position,
    );
    const slope = getInterpolatedSlope(rawElevationsAndDistance, position);

    // Compute the pixel Y from the interpolated elevation using the chart's Y scale
    const pixelY = chart.scales.y.getPixelForValue(elevation);

    const overlayData: OverlayData = {
      distance: position,
      elevation,
      slopeDegrees: slope.degrees,
      slopePercent: slope.percent,
      pixelX: x,
      pixelY,
    };

    if (!isSameOverlayData(this.state.overlayData, overlayData)) {
      this.chartHoverPixelCoords = { x, y: pixelY };
      chart.draw();
      this.setState({ overlayData });
    }
  }

  sectionData = memoize(
    (
      profile: GeoJSON.LineString,
      selection: HeightProfileState["selection"],
    ) => {
      if (selection.length !== 2) return null;
      return getElevationData({
        type: "LineString",
        coordinates: profile.coordinates.slice(selection[0], selection[1] + 1),
      });
    },
  );

  selectPoint(position: number) {
    const points = this.geometryPoints(
      this.props.elevationData.profileGeometry,
    );
    if (points.length === 0) return;

    const beforeIndex = findSegmentIndex(points, position);
    let index = beforeIndex;
    if (
      beforeIndex + 1 < points.length &&
      Math.abs(points[beforeIndex + 1].x - position) <
        Math.abs(points[beforeIndex].x - position)
    ) {
      index = beforeIndex + 1;
    }

    const { selection } = this.state;
    if (selection.length !== 1) {
      this.setState({ selection: [index] });
    } else if (index !== selection[0]) {
      this.setState({
        selection: [
          Math.min(selection[0], index),
          Math.max(selection[0], index),
        ],
      });
    }
  }

  private removeMapMarker = () => {
    if (this.marker !== null) {
      this.marker.remove();
      this.marker = null;
    }
  };

  // Marker management
  clearMarker = () => {
    if (this.chartHoverPixelCoords !== null) {
      this.chartHoverPixelCoords = null;
      // Drawing can apply a pending chart resize, which replays the last hover
      // event and restores the hover. Draw first so the cleanup below wins.
      this.chartRef.current?.draw();
      this.chartHoverPixelCoords = null;
      this.setState({ overlayData: null });
    } else if (this.state.overlayData !== null) {
      this.setState({ overlayData: null });
    }
    this.removeMapMarker();
  };

  markPositionOnMap = (position: maplibregl.LngLat | null) => {
    if (!this.props.map || position === null) {
      this.clearMarker();
      return;
    }

    if (this.marker === null) {
      // Create a custom ring-style marker
      const el = document.createElement("div");
      el.className = "chart-position-marker";
      el.style.width = "16px";
      el.style.height = "16px";
      el.style.borderRadius = "50%";
      el.style.border = "2px solid #000";
      el.style.backgroundColor = "transparent";

      this.marker = new maplibregl.Marker({
        element: el,
        anchor: "center",
      })
        .setLngLat(position)
        .addTo(this.props.map);
    } else {
      this.marker.setLngLat(position);
    }
  };

  render() {
    const feature = this.props.feature;
    const elevationData = this.props.elevationData;
    const unitSystem = this.props.unitSystem;

    if (elevationData === null) {
      return null;
    }

    // Use memoized functions to calculate elevation data points
    const rawElevationsAndDistance = this.calculateRawElevationsAndDistance(
      elevationData.profileGeometry,
      feature.properties.elevationProfile!.resolution,
    );

    // Calculate difficulty from raw data, then smooth preserving higher difficulty
    const rawDifficulties = this.calculateSegmentDifficulties(
      rawElevationsAndDistance,
      feature as RunFeature,
    );
    const smoothedDifficulties = this.getSmoothedDifficulties(rawDifficulties);

    // Get the total distance for chart configuration
    const totalRawDistance =
      rawElevationsAndDistance.length > 0
        ? rawElevationsAndDistance[rawElevationsAndDistance.length - 1].x
        : 0;

    // Note that this is the un-inclined distance used for the x-axis, unlike what we show in the stats section.
    const distance = totalRawDistance;

    const data = this.getChartData(
      rawElevationsAndDistance,
      feature as RunFeature,
      smoothedDifficulties,
    );
    const options = this.getChartOptions(
      distance,
      elevationData.verticalInMeters,
      elevationData.minElevationInMeters,
      unitSystem,
      rawElevationsAndDistance,
    );

    const { selection } = this.state;
    const section = this.sectionData(elevationData.profileGeometry, selection);

    // Use chart-hover overlay if available, otherwise map-hover overlay
    const overlayData = this.state.overlayData ?? this.state.mapHoverOverlay;
    const showOnLeft =
      overlayData !== null && overlayData.pixelX > this.chartWidth / 2;

    return (
      <div className="height-profile" onMouseLeave={this.clearMarker}>
        <Line
          ref={this.chartRef}
          data={data}
          plugins={this.plugins}
          options={options}
        />
        {overlayData && (
          <div
            className="height-profile-overlay"
            style={{
              left: overlayData.pixelX + (showOnLeft ? -10 : 10),
              top: Math.max(0, overlayData.pixelY - 40),
              transform: showOnLeft ? "translateX(-100%)" : undefined,
            }}
          >
            <div>
              From start:{" "}
              {UnitHelpers.distanceText({
                distanceInMeters: overlayData.distance,
                unitSystem,
                withSpace: true,
              })}
            </div>
            <div>
              Elevation:{" "}
              {UnitHelpers.heightText(overlayData.elevation, unitSystem, true)}
            </div>
            <div>
              {Math.round(overlayData.slopeDegrees)}° (
              {Math.round(overlayData.slopePercent)}%)
            </div>
          </div>
        )}
        {distance > 0 && (
          <Typography variant="body2" component="div" aria-live="polite">
            {section ? (
              <>
                <strong>Selected section</strong>
                <div className="distance-and-elevation-info">
                  <span>
                    Distance:{" "}
                    {UnitHelpers.distanceText({
                      distanceInMeters: section.inclinedLengthInMeters,
                      unitSystem,
                      withSpace: true,
                    })}
                  </span>
                  <span>
                    Descent:{" "}
                    {UnitHelpers.heightText(
                      section.descentInMeters,
                      unitSystem,
                      true,
                    )}
                  </span>
                  {section.ascentInMeters > 1 && (
                    <span>
                      Ascent:{" "}
                      {UnitHelpers.heightText(
                        section.ascentInMeters,
                        unitSystem,
                        true,
                      )}
                    </span>
                  )}
                  {section.averagePitchInPercent !== null && (
                    <span>
                      Average slope:{" "}
                      {formattedSlope(section.averagePitchInPercent)}
                    </span>
                  )}
                  {section.maxPitchInPercent !== null && (
                    <span>
                      Max slope: {formattedSlope(section.maxPitchInPercent)}
                    </span>
                  )}
                </div>
              </>
            ) : selection.length ? (
              "Select the other endpoint."
            ) : (
              "Click two points to measure a section."
            )}
            {selection.length > 0 && (
              <Button
                size="small"
                onClick={() => this.setState({ selection: [] })}
              >
                Clear
              </Button>
            )}
          </Typography>
        )}
      </div>
    );
  }

  convertChartHighlightPosition = (
    chartHighlightPosition: maplibregl.LngLat | null,
    elevationProfileGeometry: GeoJSON.LineString,
  ): { distance: number; coords: GeoJSON.Position } | null => {
    if (chartHighlightPosition === null) {
      return null;
    }

    const bbox = this.paddedBoundingBox(elevationProfileGeometry);
    if (
      bbox === null ||
      !isPointInBoundingBox(
        chartHighlightPosition.lng,
        chartHighlightPosition.lat,
        bbox,
      )
    ) {
      return null;
    }

    const point = turfNearestPointOnLine(
      elevationProfileGeometry,
      [chartHighlightPosition.lng, chartHighlightPosition.lat],
      {
        units: "meters",
      },
    );

    // Only show the highlight if the cursor is within 200 meters of the run
    const distanceToLine = point.properties.dist;
    if (distanceToLine > 200) {
      return null;
    }

    return {
      distance: point.properties.location,
      coords: point.geometry.coordinates,
    };
  };
}

function isSameOverlayData(a: OverlayData | null, b: OverlayData): boolean {
  return (
    a !== null &&
    a.distance === b.distance &&
    a.elevation === b.elevation &&
    a.slopeDegrees === b.slopeDegrees &&
    a.slopePercent === b.slopePercent &&
    a.pixelX === b.pixelX &&
    a.pixelY === b.pixelY
  );
}

function difficultyRank(difficulty: RunDifficulty | null): number {
  if (difficulty === null) return 0;
  switch (difficulty) {
    case RunDifficulty.NOVICE:
      return 1;
    case RunDifficulty.EASY:
      return 2;
    case RunDifficulty.INTERMEDIATE:
      return 3;
    case RunDifficulty.ADVANCED:
      return 4;
    case RunDifficulty.EXPERT:
      return 5;
    case RunDifficulty.FREERIDE:
      return 6;
    case RunDifficulty.EXTREME:
      return 7;
  }
}

function smoothDifficulties(
  points: ElevationDifficultyAndDistance[],
  maxPoints: number = 50,
): ElevationDifficultyAndDistance[] {
  let result = points;
  while (result.length > maxPoints) {
    result = halveDifficultyPoints(result);
  }
  return result;
}

function halveDifficultyPoints(
  points: ElevationDifficultyAndDistance[],
): ElevationDifficultyAndDistance[] {
  const result: ElevationDifficultyAndDistance[] = [];

  for (let i = 0; i < points.length - 1; i += 2) {
    const a = points[i];
    const b = points[i + 1];
    const difficulty =
      difficultyRank(a.difficulty) >= difficultyRank(b.difficulty)
        ? a.difficulty
        : b.difficulty;
    result.push({ x: a.x, y: a.y, difficulty });
  }

  // Always preserve the last point for full distance range
  // (if odd, the last point wasn't paired; if even, the last pair
  // only kept the first element, so we still need the final point)
  if (
    result.length === 0 ||
    result[result.length - 1] !== points[points.length - 1]
  ) {
    result.push(points[points.length - 1]);
  }

  return result;
}

function configureChartGradient(
  feature: RunFeature,
  difficulties: ElevationDifficultyAndDistance[],
  gradient: CanvasGradient,
): CanvasGradient {
  if (!difficulties || difficulties.length < 2) {
    const color = hsla(
      getRunColor(feature.properties.difficultyConvention, null),
      0.7,
    );
    gradient.addColorStop(0, color);
    gradient.addColorStop(1, color);
    return gradient;
  }

  const totalDistance = difficulties[difficulties.length - 1].x;
  if (totalDistance === 0) {
    const color = hsla(
      getRunColor(feature.properties.difficultyConvention, null),
      0.7,
    );
    gradient.addColorStop(0, color);
    gradient.addColorStop(1, color);
    return gradient;
  }

  let currentDifficulty = difficulties[0].difficulty;

  gradient.addColorStop(
    0,
    hsla(
      getRunColor(feature.properties.difficultyConvention, currentDifficulty),
      0.7,
    ),
  );

  for (let i = 1; i < difficulties.length; i++) {
    if (difficulties[i].difficulty !== currentDifficulty) {
      const distanceRatio = difficulties[i].x / totalDistance;

      gradient.addColorStop(
        distanceRatio - 0.001,
        hsla(
          getRunColor(
            feature.properties.difficultyConvention,
            currentDifficulty,
          ),
          0.7,
        ),
      );

      currentDifficulty = difficulties[i].difficulty;

      gradient.addColorStop(
        distanceRatio,
        hsla(
          getRunColor(
            feature.properties.difficultyConvention,
            currentDifficulty,
          ),
          0.7,
        ),
      );
    }
  }

  gradient.addColorStop(
    1,
    hsla(
      getRunColor(feature.properties.difficultyConvention, currentDifficulty),
      0.7,
    ),
  );

  return gradient;
}

function hsla(hsl: string, amount: number) {
  const result = /hsl\((\d+),\s*([\d.]+)%,\s*([\d.]+)%\)/g.exec(hsl);
  if (result === null) {
    throw "Unsupported HSL input: " + hsl;
  }

  return `hsl(${result[1]}, ${result[2]}%, ${result[3]}%, ${amount})`;
}
