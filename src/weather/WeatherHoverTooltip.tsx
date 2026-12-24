import type * as maplibregl from "maplibre-gl";
import * as React from "react";
import { byteAt, type Manifest } from "./data";
import { describeByte, swatchColorForByte } from "./format";
import type { WeatherHoverStore } from "./hoverStore";
import "./WeatherInspector.css";

export interface WeatherHoverTooltipProps {
  map: maplibregl.Map;
  run: string;
  manifest: Manifest;
  frame: number;
  layer: string;
  hoverStore: WeatherHoverStore;
  readByte?: typeof byteAt;
}

interface TooltipContent {
  text: string;
  swatch: string | null;
}

interface PendingMove {
  lng: number;
  lat: number;
  clientX: number | undefined;
  clientY: number | undefined;
  pointX: number;
  pointY: number;
}

const DEFAULT_TOOLTIP_WIDTH = 150;
const DEFAULT_TOOLTIP_HEIGHT = 30;

export function computeTooltipPosition(
  pointerX: number,
  pointerY: number,
  width: number,
  height: number,
  viewportWidth: number,
  viewportHeight: number,
): { x: number; y: number } {
  const x =
    pointerX + 16 + width > viewportWidth - 8
      ? Math.max(8, pointerX - 12 - width)
      : pointerX + 16;
  const y =
    pointerY + 18 + height > viewportHeight - 8
      ? Math.max(8, pointerY - 12 - height)
      : pointerY + 18;
  return { x: Math.round(x), y: Math.round(y) };
}

export interface HoverControllerOptions {
  map: maplibregl.Map;
  run: string;
  manifest: Manifest;
  frameKey: string;
  missingLayers?: string[];
  layer: string;
  hoverStore: WeatherHoverStore;
  readByte: typeof byteAt;
  onTooltip: (
    next: { x: number; y: number; text: string; swatch: string | null } | null,
  ) => void;
  requestFrame?: (cb: FrameRequestCallback) => number;
  cancelFrame?: (id: number) => void;
}

export function attachHoverController({
  map,
  run,
  manifest,
  frameKey,
  missingLayers,
  layer,
  hoverStore,
  readByte,
  onTooltip,
  requestFrame = requestAnimationFrame,
  cancelFrame = cancelAnimationFrame,
}: HoverControllerOptions): () => void {
  let rafId: number | null = null;
  let pendingMove: PendingMove | null = null;
  let hoverToken = 0;

  const cancelPendingFrame = () => {
    if (rafId !== null) {
      cancelFrame(rafId);
      rafId = null;
    }
    pendingMove = null;
  };

  const clearHover = () => {
    cancelPendingFrame();
    hoverToken += 1;
    onTooltip(null);
    hoverStore.setByte(null);
  };

  const flushMove = () => {
    rafId = null;
    const move = pendingMove;
    pendingMove = null;
    if (!move) return;

    const token = ++hoverToken;
    let clientX = move.clientX;
    let clientY = move.clientY;
    if (clientX === undefined || clientY === undefined) {
      const rect = map.getCanvas().getBoundingClientRect();
      clientX = clientX ?? rect.left + move.pointX;
      clientY = clientY ?? rect.top + move.pointY;
    }

    readByte(run, manifest, frameKey, layer, move.lng, move.lat).then(
      (byte) => {
        if (token !== hoverToken) return;
        if (byte === null) {
          onTooltip(null);
          hoverStore.setByte(null);
          return;
        }
        hoverStore.setByte(byte);
        onTooltip({
          x: clientX,
          y: clientY,
          text: describeByte(manifest, layer, byte),
          swatch: swatchColorForByte(manifest, layer, byte),
        });
      },
      () => {
        if (token === hoverToken) {
          onTooltip(null);
          hoverStore.setByte(null);
        }
      },
    );
  };

  const handleMove = (e: maplibregl.MapMouseEvent) => {
    if (missingLayers?.includes(layer)) {
      clearHover();
      return;
    }
    pendingMove = {
      lng: e.lngLat.lng,
      lat: e.lngLat.lat,
      clientX: e.originalEvent?.clientX,
      clientY: e.originalEvent?.clientY,
      pointX: e.point.x,
      pointY: e.point.y,
    };
    if (rafId === null) {
      rafId = requestFrame(flushMove);
    }
  };

  map.on("mousemove", handleMove);
  map.on("mouseout", clearHover);
  map.on("dragstart", clearHover);

  return () => {
    map.off("mousemove", handleMove);
    map.off("mouseout", clearHover);
    map.off("dragstart", clearHover);
    clearHover();
  };
}

export function WeatherHoverTooltip({
  map,
  run,
  manifest,
  frame,
  layer,
  hoverStore,
  readByte = byteAt,
}: WeatherHoverTooltipProps) {
  const frames = manifest.frames;
  const safeFrame = Math.min(
    Math.max(frame, 0),
    Math.max(frames.length - 1, 0),
  );
  const currentFrame = frames[safeFrame];

  const [content, setContent] = React.useState<TooltipContent | null>(null);
  const contentRef = React.useRef<TooltipContent | null>(null);
  const tooltipRef = React.useRef<HTMLDivElement | null>(null);
  const coordsRef = React.useRef<{ x: number; y: number } | null>(null);
  const sizeRef = React.useRef<{ width: number; height: number }>({
    width: DEFAULT_TOOLTIP_WIDTH,
    height: DEFAULT_TOOLTIP_HEIGHT,
  });
  const readByteRef = React.useRef(readByte);
  readByteRef.current = readByte;

  const applyTransform = React.useCallback(() => {
    const el = tooltipRef.current;
    const coords = coordsRef.current;
    if (!el || !coords) return;
    const { width, height } = sizeRef.current;
    const { x, y } = computeTooltipPosition(
      coords.x,
      coords.y,
      width,
      height,
      window.innerWidth,
      window.innerHeight,
    );
    el.style.transform = `translate(${x}px, ${y}px)`;
  }, []);

  React.useLayoutEffect(() => {
    if (!content) return;
    const el = tooltipRef.current;
    if (!el) return;
    sizeRef.current = {
      width: el.offsetWidth || DEFAULT_TOOLTIP_WIDTH,
      height: el.offsetHeight || DEFAULT_TOOLTIP_HEIGHT,
    };
    applyTransform();

    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const boxSize = entry.borderBoxSize?.[0];
      const width = boxSize ? boxSize.inlineSize : el.offsetWidth;
      const height = boxSize ? boxSize.blockSize : el.offsetHeight;
      if (width > 0 && height > 0) {
        sizeRef.current = { width, height };
        applyTransform();
      }
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, [content, applyTransform]);

  React.useEffect(() => {
    const canHover =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(hover: hover) and (pointer: fine)").matches;
    if (!canHover || !currentFrame) {
      coordsRef.current = null;
      if (contentRef.current !== null) {
        contentRef.current = null;
        setContent(null);
      }
      hoverStore.setByte(null);
      return;
    }

    return attachHoverController({
      map,
      run,
      manifest,
      frameKey: currentFrame.key,
      missingLayers: currentFrame.missing,
      layer,
      hoverStore,
      readByte: (...args) => readByteRef.current(...args),
      onTooltip: (next) => {
        if (!next) {
          coordsRef.current = null;
          if (contentRef.current !== null) {
            contentRef.current = null;
            setContent(null);
          }
          return;
        }
        coordsRef.current = { x: next.x, y: next.y };
        const prev = contentRef.current;
        if (!prev || prev.text !== next.text || prev.swatch !== next.swatch) {
          const updated = { text: next.text, swatch: next.swatch };
          contentRef.current = updated;
          setContent(updated);
        }
        applyTransform();
      },
    });
  }, [
    map,
    run,
    manifest,
    currentFrame?.key,
    layer,
    hoverStore,
    applyTransform,
  ]);

  if (!content) return null;

  return (
    <div
      ref={tooltipRef}
      className="weather-inspector-tooltip"
      role="status"
      aria-live="off"
    >
      {content.swatch && (
        <span
          className="weather-inspector-swatch"
          style={{ backgroundColor: content.swatch }}
          aria-hidden="true"
        />
      )}
      <span>{content.text}</span>
    </div>
  );
}
