import * as maplibregl from "maplibre-gl";
import { debounce } from "throttle-debounce";
import { COMPARISON_LINE_LAYER_ID } from "./ComparisonMapLayers";
import EventBus from "./EventBus";
export class MapInteractionManager {
  private map: maplibregl.Map;
  private eventBus: EventBus;
  private readonly registeredLayers = new Set<string>();
  private interactionsEnabled: boolean = true;

  constructor(map: maplibregl.Map, eventBus: EventBus) {
    this.map = map;
    this.eventBus = eventBus;

    map.on("styledata", () => {
      this.attachListeners();
    });
  }

  setInteractionsEnabled(enabled: boolean): void {
    this.interactionsEnabled = enabled;
  }

  private attachListeners() {
    const skiAreaLayers = new Set([
      "operating-downhill-nordic-ski-area-icons-1",
      "operating-downhill-nordic-ski-area-icons-2",
      "operating-downhill-ski-area-icons",
      "operating-nordic-ski-area-icons",
      "other-operating-ski-area-icons",
      "other-ski-area-icons",
      "ski-area-labels",
    ]);

    const style = this.map.getStyle();

    const tappableLayers = (style.layers || [])
      .filter(
        (layer: any) =>
          layer.id.indexOf("tappable") !== -1 || skiAreaLayers.has(layer.id),
      )
      .map((layer: any) => layer.id)
      // Register tappable layers in a specific order so the top-most layers trigger the click handler first.
      // If there are two objects on top of each other in two layers, the click on the object underneath will be ignored by to the debouncing below.
      .reverse();

    let mouseLayerCount = 0;

    tappableLayers.forEach((layer) => {
      // MapLibre keeps delegated listeners across style and weather frame changes.
      if (this.registeredLayers.has(layer)) return;
      this.registeredLayers.add(layer);
      this.map.on("click", layer, this._onClickItem);
      this.map.on("mouseenter", layer, () => {
        mouseLayerCount += 1;
        this.map.getCanvas().style.cursor = "pointer";
      });
      this.map.on("mouseleave", layer, () => {
        mouseLayerCount -= 1;
        if (mouseLayerCount === 0) {
          this.map.getCanvas().style.cursor = "";
        }
      });
    });
  }

  _onClickItemUnthrottled = (e: maplibregl.MapLayerMouseEvent) => {
    if (!this.interactionsEnabled) return;

    // Base layers may have registered their click listeners before the overlay.
    let feature = e.features?.[0];
    if (
      feature?.layer.id !== COMPARISON_LINE_LAYER_ID &&
      this.map.getLayer(COMPARISON_LINE_LAYER_ID)
    ) {
      const [comparison] = this.map.queryRenderedFeatures(e.point, {
        layers: [COMPARISON_LINE_LAYER_ID],
      });
      feature = comparison ?? feature;
    }
    if (feature) this.eventBus.showInfo(feature.properties.id, undefined);
  };

  _onClickItem = debounce(10, this._onClickItemUnthrottled, { atBegin: true });
}
