/**
 * Loads the lazy features in the background once the page has loaded. The files
 * of this build disappear when a new version is deployed, so a page that stays
 * open can't rely on fetching them when they are first needed.
 */
export function preloadFeatures() {
  const preload = () => {
    Promise.all([
      import("./components/AboutModal"),
      import("./components/GpxDropZone"),
      import("./components/InfoControl"),
      import("./components/LayersModal"),
      import("./components/LegalModal"),
      import("./components/LegendModal"),
      import("./components/SettingsModal"),
      import("./components/Sidebar"),
      import("./components/SlopeTerrainRenderer"),
      import("./components/TerrainInspectorControl"),
      import("./components/TrackDrawingControls"),
      import("./components/TrackDrawingManager"),
      import("./utils/TrackParser"),
    ]).catch((error) => {
      console.warn("Unable to preload features:", error);
    });
  };

  const preloadWhenIdle = () => {
    // Not supported by all versions of Safari.
    if ("requestIdleCallback" in window) {
      window.requestIdleCallback(preload, { timeout: 5000 });
    } else {
      setTimeout(preload, 2000);
    }
  };

  if (document.readyState === "complete") {
    preloadWhenIdle();
  } else {
    window.addEventListener("load", preloadWhenIdle, { once: true });
  }
}
