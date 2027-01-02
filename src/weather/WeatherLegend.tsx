import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { type LayerSpec, type Manifest, valueOf } from "./data";
import {
  formatNum,
  getLayerClasses,
  isTransparentHex,
  rampCss,
} from "./format";
import type { WeatherHoverStore } from "./hoverStore";

export interface WeatherLegendProps {
  manifest: Manifest;
  layer: string;
  spec: LayerSpec;
  hoverStore: WeatherHoverStore;
  isMissingLayer: boolean;
  isStaleNow: boolean;
  nowFrameAgeMs: number;
  isWaiting: boolean;
  isNarrow?: boolean;
}

export function WeatherLegend({
  manifest,
  layer,
  spec,
  hoverStore,
  isMissingLayer,
  isStaleNow,
  nowFrameAgeMs,
  isWaiting,
  isNarrow = false,
}: WeatherLegendProps) {
  const hoverByte = useSyncExternalStore(
    hoverStore.subscribe,
    hoverStore.getSnapshot,
    hoverStore.getSnapshot,
  );

  const classesRef = useRef<HTMLUListElement | null>(null);

  // Scroll hovered class into view on horizontal mobile strip
  useEffect(() => {
    const list = classesRef.current;
    if (!list || hoverByte == null || list.scrollWidth <= list.clientWidth)
      return;
    const onEl = list.querySelector<HTMLElement>("li.on");
    if (!onEl) return;
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    list.scrollTo({
      left: Math.max(0, onEl.offsetLeft - 24),
      behavior: reduced ? "auto" : "smooth",
    });
  }, [hoverByte, layer]);

  // Legend scale labels for continuous ramp
  const rampLabels = useMemo(() => {
    if (spec.kind === "classes" || !spec.stops?.length) return [];
    const lo = spec.min ?? 0;
    const hi = spec.max ?? spec.stops[spec.stops.length - 1][0];
    const denom = hi - lo || 1;
    const at = (v: number) => (100 * (v - lo)) / denom;
    const topExtra = isNarrow && spec.top ? 4 : 0;
    const minGap = (isNarrow ? 15 : 7) + topExtra;
    const endGap = (isNarrow ? 24 : 11) + topExtra;
    const shown = [spec.stops[0][0], hi];
    for (const [v] of spec.stops.slice(1, -1)) {
      const pos = at(v);
      if (
        Math.abs(pos - at(hi)) >= endGap &&
        shown.every((s) => Math.abs(at(s) - pos) >= minGap)
      ) {
        shown.push(v);
      }
    }
    shown.sort((a, b) => a - b);
    return shown.map((v, i) => ({
      value: v,
      left: at(v),
      text: `${formatNum(v, spec.unit)}${
        i === shown.length - 1
          ? `${spec.unit === "°C" ? "" : "+"}${spec.unit ? ` ${spec.unit}` : ""}`
          : ""
      }`,
    }));
  }, [spec, isNarrow]);

  const rampBackground = useMemo(() => rampCss(spec), [spec]);

  const classEntries = useMemo(
    () =>
      spec.kind === "classes"
        ? Object.entries(getLayerClasses(manifest, spec))
        : [],
    [manifest, spec],
  );

  // Hover readout (uses valueOf from ./data)
  const hoverReadout = useMemo(() => {
    if (hoverByte == null) return null;
    if (hoverByte === 0) {
      return {
        text: spec.only_snow ? "No snow" : "No data",
        colour: null as string | null,
      };
    }
    if (spec.kind === "classes") {
      const cls = getLayerClasses(manifest, spec)[String(hoverByte)];
      return cls
        ? { text: cls.name, colour: cls.colour }
        : { text: "–", colour: null };
    }
    if (spec.top && hoverByte === 255) {
      return { text: spec.top.name, colour: spec.top.colour };
    }
    const rawVal: number | null = valueOf(manifest, layer, hoverByte);
    if (rawVal == null || !Number.isFinite(rawVal)) {
      return { text: "–", colour: null };
    }
    const prefix = hoverByte === 255 && spec.unit !== "°C" ? "≥ " : "";
    const formatted = rawVal
      .toFixed(spec.unit === "°C" ? 1 : 0)
      .replace("-", "−");
    return {
      text: `${prefix}${formatted}${spec.unit ? ` ${spec.unit}` : ""}`,
      colour: null,
    };
  }, [hoverByte, spec, manifest, layer]);

  const hoverOnTop = Boolean(spec.top && hoverByte === 255);
  const hoverMarkLeft =
    spec.kind !== "classes" && hoverByte != null && hoverByte > 0 && !hoverOnTop
      ? `${((100 * (hoverByte - 1)) / (spec.top ? 253 : 254)).toFixed(1)}%`
      : null;

  return (
    <div className="sc-legend-wrap" aria-label="Legend">
      <div className="sc-legend-head">
        <h2 className="sc-legend-title">
          {spec.title}
          {spec.unit ? ` · ${spec.unit}` : ""}
        </h2>
        {hoverReadout && (
          <span className="sc-hover-readout" aria-live="polite">
            {hoverReadout.colour && (
              <span
                className="sc-hover-dot"
                style={{ background: hoverReadout.colour }}
                aria-hidden="true"
              />
            )}
            <span>{hoverReadout.text}</span>
          </span>
        )}
      </div>

      {spec.kind === "classes" ? (
        <ul ref={classesRef} className="sc-classes">
          {classEntries.map(([id, cls]) => {
            const isOn = hoverByte != null && String(hoverByte) === id;
            const clear = isTransparentHex(cls.colour);
            return (
              <li key={id} className={isOn ? "on" : undefined}>
                <span
                  className={`sc-class-dot${clear ? " clear" : ""}`}
                  style={clear ? undefined : { background: cls.colour }}
                  aria-hidden="true"
                />
                <span>{cls.name}</span>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="sc-ramp-row">
          <div className="sc-ramp">
            <div className="sc-ramp-bar" style={{ background: rampBackground }}>
              {hoverMarkLeft && (
                <span
                  className="sc-ramp-mark"
                  style={{ left: hoverMarkLeft }}
                  aria-hidden="true"
                />
              )}
            </div>
            <div className="sc-ramp-scale" aria-hidden="true">
              {rampLabels.map((lbl) => (
                <span
                  key={lbl.value}
                  style={{ left: `${lbl.left.toFixed(1)}%` }}
                >
                  {lbl.text}
                </span>
              ))}
            </div>
          </div>

          {spec.top && (
            <div className={`sc-top-chip${hoverOnTop ? " on" : ""}`}>
              <span
                className="sc-class-dot"
                style={{ background: spec.top.colour }}
                aria-hidden="true"
              />
              <span>{spec.top.name}</span>
            </div>
          )}
        </div>
      )}

      {isMissingLayer ? (
        <p className="sc-legend-note warn">
          {spec.title} is not available for this time.
        </p>
      ) : isStaleNow ? (
        <p className="sc-legend-note warn">
          Latest analysis is{" "}
          {Math.max(0, Math.floor(nowFrameAgeMs / 3_600_000))} h old.
          {isWaiting ? " Waiting for complete weather inputs." : ""}
        </p>
      ) : spec.only_snow ? (
        <p className="sc-legend-note">Shown only where there is snow.</p>
      ) : null}
    </div>
  );
}
