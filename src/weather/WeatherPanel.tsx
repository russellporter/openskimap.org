import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  type Manifest,
  type LayerClass,
  type LayerSpec,
  type ManifestFrame,
  REGIONS,
  valueOf,
} from "./data";
import "./WeatherPanel.css";

export interface WeatherPanelProps {
  manifest: Manifest;
  run: string;
  layer: string;
  frame: number;
  playing: boolean;
  stations: boolean;
  covered: boolean;
  hoverByte: number | null;
  onLayer: (layer: string) => void;
  onFrame: (index: number) => void;
  onPlaying: (playing: boolean) => void;
  onStations: (enabled: boolean) => void;
  onRegion: (run: string) => void;
  onClose: () => void;
}

const SHORT_LABELS: Record<string, string> = {
  class: "Surface",
  hn24_cm: "New 24 h",
  hn72_cm: "New 72 h",
  depth_cm: "Depth",
  surface_c: "Surface °C",
  vis: "Visibility",
  wind_kmh: "Wind",
  gust_kmh: "Gusts",
  freezing_m: "0 °C level",
  sun_wm2: "Sun",
};

function fmtTime(
  time: string | number,
  locale: string,
  timeZone: string,
  fields: Intl.DateTimeFormatOptions,
): string {
  try {
    return new Date(time).toLocaleString(locale, { timeZone, ...fields });
  } catch {
    return new Date(time).toLocaleString(undefined, fields);
  }
}

function shortTzName(time: string, locale: string, timeZone: string): string {
  try {
    const part = new Intl.DateTimeFormat(locale, {
      timeZone,
      hour: "numeric",
      timeZoneName: "short",
    })
      .formatToParts(new Date(time))
      .find((p) => p.type === "timeZoneName");
    return part ? part.value : "";
  } catch {
    return "";
  }
}

function formatSpan(hours: number): string {
  const h = Math.abs(hours);
  return h < 96 ? `${h} h` : `${Math.round(h / 24)} d`;
}

function formatNum(v: number, unit?: string): string {
  const decimals = unit === "°C" && !Number.isInteger(v) ? 1 : 0;
  return v.toFixed(decimals).replace("-", "−");
}

function rampCss(spec: LayerSpec): string {
  const stops = spec.stops;
  if (!stops || stops.length === 0) {
    return "linear-gradient(to right, #94a3b8, #0b5cd6)";
  }
  const lo = spec.min ?? 0;
  const hi = spec.max ?? stops[stops.length - 1][0];
  const denom = hi - lo || 1;
  return `linear-gradient(to right, ${stops
    .map(([v, c]) => `${c} ${((100 * (v - lo)) / denom).toFixed(1)}%`)
    .join(", ")})`;
}

function classesOf(
  manifest: Manifest,
  spec: LayerSpec,
): Record<string, LayerClass> {
  return spec.classes ?? manifest.classes ?? {};
}

function swatchCss(manifest: Manifest, spec: LayerSpec): string {
  if (spec.kind !== "classes") return rampCss(spec);
  const own = Boolean(spec.classes);
  const cs = Object.values(classesOf(manifest, spec))
    .map((c) => c.colour)
    .filter((c) => !/^#fff(fff)?$/i.test(c) && !/^#[0-9a-f]{6}00$/i.test(c))
    .slice(own ? 0 : 1, 6);
  if (cs.length === 0) return "#cbd5e1";
  return `linear-gradient(to right, ${cs
    .map(
      (c, i) =>
        `${c} ${((100 * i) / cs.length).toFixed(1)}% ${((100 * (i + 1)) / cs.length).toFixed(1)}%`,
    )
    .join(", ")})`;
}

function isClearColour(colour: string): boolean {
  return /^#[0-9a-f]{6}00$/i.test(colour) || colour === "transparent";
}

function formatAgeHours(ms: number): string {
  const mins = Math.max(0, Math.round(ms / 60_000));
  if (mins < 45) return mins <= 1 ? "just now" : `${mins} m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 48) return `${hrs} h ago`;
  return `${Math.round(hrs / 24)} d ago`;
}

export function WeatherPanel({
  manifest,
  run,
  layer,
  frame,
  playing,
  stations,
  covered,
  hoverByte,
  onLayer,
  onFrame,
  onPlaying,
  onStations,
  onRegion,
  onClose,
}: WeatherPanelProps) {
  const m = manifest;
  const frames = m.frames ?? [];
  const layerEntries = useMemo(
    () => Object.entries(m.layers ?? {}),
    [m.layers],
  );

  const activeLayerKey = m.layers?.[layer]
    ? layer
    : (layerEntries[0]?.[0] ?? layer);
  const spec = m.layers?.[activeLayerKey];

  const safeFrame =
    frames.length > 0 ? Math.min(Math.max(frame, 0), frames.length - 1) : 0;
  const nowIdx =
    frames.length > 0
      ? Math.min(Math.max(m.now ?? frames.length - 1, 0), frames.length - 1)
      : 0;
  const currentFrame = frames[safeFrame];
  const nowFrameObj = frames[nowIdx];

  const tz = m.timezone || "Europe/Vienna";
  const locale = navigator.language;

  const [sheet, setSheet] = useState<"compact" | "standard" | "expanded">(
    "standard",
  );
  const sheetOpen = sheet === "expanded";
  const compact = sheet === "compact";
  const toggleSize = () => setSheet(compact ? "standard" : "compact");
  const [infoOpen, setInfoOpen] = useState(false);
  const [thresholdsOpen, setThresholdsOpen] = useState(false);
  const [panelWidth, setPanelWidth] = useState(0);

  const panelRef = useRef<HTMLElement>(null);
  // Keep map controls and the point inspector clear of the live legend.
  useEffect(() => {
    const panel = panelRef.current!;
    const root = document.documentElement;
    const observer = new ResizeObserver(() => {
      root.style.setProperty("--snowcast-height", panel.offsetHeight + "px");
      setPanelWidth(panel.offsetWidth);
    });
    observer.observe(panel);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--snowcast-height");
    };
  }, []);
  const isNarrow = panelWidth > 0 && panelWidth < 480;
  const layersRef = useRef<HTMLDivElement | null>(null);
  const classesRef = useRef<HTMLUListElement | null>(null);
  const dragStartY = useRef<number | null>(null);
  const draggedRef = useRef(false);

  // Close info drawer / collapse sheet on Escape
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (infoOpen) {
        setInfoOpen(false);
      } else if (sheetOpen) {
        setSheet("standard");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [infoOpen, sheetOpen]);

  // Keep active layer chip centered in mobile horizontal scroll
  useEffect(() => {
    const box = layersRef.current;
    if (!box || box.scrollWidth <= box.clientWidth) return;
    const activeEl = box.querySelector<HTMLElement>('[aria-checked="true"]');
    if (!activeEl) return;
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    box.scrollTo({
      left: Math.max(
        0,
        activeEl.offsetLeft - (box.clientWidth - activeEl.offsetWidth) / 2,
      ),
      behavior: reduced ? "auto" : "smooth",
    });
  }, [activeLayerKey, compact]);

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
  }, [hoverByte, activeLayerKey]);

  // Timeline geometry
  const frameCount = frames.length;
  const pctAt = (i: number) =>
    frameCount > 1 ? (100 * i) / (frameCount - 1) : 0;
  const aheadCount = frameCount - 1 - nowIdx;
  const outlookIdx = useMemo(
    () => frames.findIndex((f) => Boolean(f.outlook)),
    [frames],
  );
  const nowPct = pctAt(nowIdx);

  // Freshness & "Now" vs "Latest" label
  const nowMs = Date.now();
  const providerTimeStr =
    m.weather_status?.provider_time ?? nowFrameObj?.time ?? null;
  const providerAgeMs = providerTimeStr
    ? Math.max(0, nowMs - new Date(providerTimeStr).getTime())
    : 0;
  const nowFrameAgeMs = nowFrameObj
    ? Math.max(0, nowMs - new Date(nowFrameObj.time).getTime())
    : 0;
  const isWaiting = Boolean(m.weather_status?.waiting_for);
  const isStale = nowFrameAgeMs > 3 * 3_600_000 || isWaiting;
  const nowLabel = nowFrameAgeMs < 12 * 3_600_000 ? "Now" : "Latest";

  // Status badge for current frame
  const badge = useMemo(() => {
    if (!currentFrame || !nowFrameObj) {
      return { cls: "", text: "", title: "" };
    }
    const hoursFromNow = Math.round(
      (new Date(currentFrame.time).getTime() -
        new Date(nowFrameObj.time).getTime()) /
        3_600_000,
    );
    if (currentFrame.outlook) {
      const ol = m.outlook;
      const title = ol
        ? `Outlook guide: ${ol.resolution_m ? `${ol.resolution_m} m ` : ""}model on ${ol.source ?? "medium-range NWP"}. Days ahead, weather is uncertain.`
        : "Medium-range outlook: coarser model, higher uncertainty.";
      return {
        cls: "ol",
        text: `Outlook +${Math.max(1, Math.round(hoursFromNow / 24))} d`,
        title,
      };
    }
    if (currentFrame.forecast) {
      return {
        cls: "fc",
        text: `Forecast +${formatSpan(hoursFromNow)}`,
        title: m.forecast?.source ? `Forecast: ${m.forecast.source}` : "",
      };
    }
    if (safeFrame === nowIdx) {
      return { cls: "now", text: nowLabel, title: "" };
    }
    return {
      cls: "",
      text: `${hoursFromNow < 0 ? "−" : "+"}${formatSpan(hoursFromNow)}`,
      title: "",
    };
  }, [
    currentFrame,
    nowFrameObj,
    safeFrame,
    nowIdx,
    nowLabel,
    m.outlook,
    m.forecast,
  ]);

  // Day markers on timeline
  const dayMarkers = useMemo(() => {
    if (frames.length === 0) return [];
    const dayKey = (t: string) =>
      fmtTime(t, locale, tz, {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      });
    const raw = frames
      .map((f, i) => ({ i, f }))
      .filter(
        ({ i, f }) => i === 0 || dayKey(f.time) !== dayKey(frames[i - 1].time),
      );
    const isEnd = (i: number) => pctAt(i) > 86;
    const kept: Array<{ i: number; f: ManifestFrame }> = [];
    for (const d of raw) {
      const last = kept[kept.length - 1];
      if (!last || pctAt(d.i) - pctAt(last.i) >= (isEnd(d.i) ? 32 : 16)) {
        kept.push(d);
      } else if (!isEnd(d.i)) {
        kept[kept.length - 1] = d;
      }
    }
    return kept.map(({ i, f }) => ({
      i,
      left: pctAt(i),
      end: isEnd(i),
      forecast: Boolean(f.forecast),
      label: fmtTime(f.time, locale, tz, { weekday: "short", day: "numeric" }),
    }));
  }, [frames, locale, tz]);

  // Formatted local time
  const formattedTime = useMemo(() => {
    if (!currentFrame) return { main: "–", zone: "" };
    const sameYear =
      fmtTime(currentFrame.time, locale, tz, { year: "numeric" }) ===
      fmtTime(Date.now(), locale, tz, { year: "numeric" });
    const main = fmtTime(currentFrame.time, locale, tz, {
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      ...(sameYear ? {} : { year: "numeric" }),
    });
    const zone = m.timezone ? shortTzName(currentFrame.time, locale, tz) : "";
    return { main, zone };
  }, [currentFrame, locale, tz, m.timezone]);

  // Legend scale labels for continuous ramp
  const rampLabels = useMemo(() => {
    if (!spec || spec.kind === "classes" || !spec.stops?.length) return [];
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

  // Hover readout (uses valueOf from ./data)
  const hoverReadout = useMemo(() => {
    if (hoverByte == null || !spec) return null;
    if (hoverByte === 0) {
      return {
        text: spec.only_snow ? "No snow" : "No data",
        colour: null as string | null,
      };
    }
    if (spec.kind === "classes") {
      const cls = classesOf(m, spec)[String(hoverByte)];
      return cls
        ? { text: cls.name, colour: cls.colour }
        : { text: "–", colour: null };
    }
    if (spec.top && hoverByte === 255) {
      return { text: spec.top.name, colour: spec.top.colour };
    }
    const rawVal: number | null = valueOf(manifest, activeLayerKey, hoverByte);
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
  }, [hoverByte, spec, m, manifest, activeLayerKey]);

  const hoverOnTop = Boolean(spec?.top && hoverByte === 255);
  const hoverMarkLeft =
    spec &&
    spec.kind !== "classes" &&
    hoverByte != null &&
    hoverByte > 0 &&
    !hoverOnTop
      ? `${((100 * (hoverByte - 1)) / (spec.top ? 253 : 254)).toFixed(1)}%`
      : null;

  const isMissingLayer = Boolean(
    currentFrame?.missing?.includes(activeLayerKey),
  );
  const frameStationCount = currentFrame?.stations?.length ?? 0;

  const thresholds = m.class_thresholds;
  const thresholdsChanged = m.class_thresholds_changed ?? {};
  const changedCount = Object.keys(thresholdsChanged).length;

  const attributionParts = useMemo(
    () =>
      m.attribution
        ? m.attribution
            .split(" · ")
            .map((s) => s.trim())
            .filter(Boolean)
        : [],
    [m.attribution],
  );

  // Mobile grip swipe handlers
  const handleGripPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    dragStartY.current = e.clientY;
    draggedRef.current = false;
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleGripPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (dragStartY.current == null) return;
    const dy = e.clientY - dragStartY.current;
    if (Math.abs(dy) < 22) return;
    setSheet(
      dy < 0
        ? compact
          ? "standard"
          : "expanded"
        : sheetOpen
          ? "standard"
          : "compact",
    );
    draggedRef.current = true;
    dragStartY.current = null;
  };

  const handleGripPointerUp = () => {
    dragStartY.current = null;
  };

  const handleGripClick = () => {
    if (!draggedRef.current) {
      setSheet((prev) =>
        prev === "expanded"
          ? "standard"
          : prev === "compact"
            ? "standard"
            : "compact",
      );
    }
    draggedRef.current = false;
  };

  const openInfoWithThresholds = () => {
    setThresholdsOpen(true);
    setInfoOpen(true);
    setSheet("expanded");
  };

  const toggleInfo = () => {
    setInfoOpen((prev) => !prev);
  };

  return (
    <aside
      ref={panelRef}
      className={`sc-panel${sheetOpen ? " sheet-open" : compact ? " compact" : ""}`}
      aria-label="Snowcast weather overlay controls"
    >
      {/* Info / Thresholds / Bulletin / Credits drawer (desktop floating above, mobile inline below) */}
      {infoOpen && (
        <div
          className="sc-info-drawer"
          role="region"
          aria-label="Snowcast information, thresholds and credits"
        >
          <div className="sc-info-head">
            <h3>Snowcast · {m.title || run}</h3>
            <button
              type="button"
              className="sc-icon-btn"
              onClick={() => setInfoOpen(false)}
              aria-label="Close information"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="m6.4 5 5.6 5.6L17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4z" />
              </svg>
            </button>
          </div>

          <p className="sc-disclaimer">
            <strong>Model estimate, not an avalanche forecast.</strong> Snowcast
            models snow conditions on a 50 m grid (openAMUNDSEN). Values are
            estimates, not ground observations. Always consult the official
            avalanche bulletin before travelling in winter terrain.
          </p>

          <div className="sc-info-grid">
            {m.bulletin?.url && (
              <div className="sc-info-block">
                <h4>Official Avalanche Bulletin</h4>
                <a
                  className="sc-bulletin-card"
                  href={m.bulletin.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <span>{m.bulletin.name || m.bulletin.url}</span>
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M14 3h7v7h-2V6.41l-9.29 9.3-1.42-1.42 9.3-9.29H14V3zM5 5h6v2H7v10h10v-4h2v6H5V5z" />
                  </svg>
                </a>
              </div>
            )}

            <div className="sc-info-block">
              <h4>Run &amp; Model Details</h4>
              <dl className="sc-meta-dl">
                <dt>Region</dt>
                <dd>{m.title || run}</dd>
                <dt>Timezone</dt>
                <dd>{tz}</dd>
                {providerTimeStr && (
                  <>
                    <dt>Latest input</dt>
                    <dd>
                      {fmtTime(providerTimeStr, locale, tz, {
                        day: "numeric",
                        month: "short",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}{" "}
                      ({formatAgeHours(providerAgeMs)})
                    </dd>
                  </>
                )}
                {m.forecast?.source && (
                  <>
                    <dt>Forecast</dt>
                    <dd>{m.forecast.source}</dd>
                  </>
                )}
                {m.outlook?.source && (
                  <>
                    <dt>Outlook</dt>
                    <dd>
                      {m.outlook.source}
                      {m.outlook.resolution_m
                        ? ` (${m.outlook.resolution_m} m)`
                        : ""}
                    </dd>
                  </>
                )}
              </dl>
            </div>
          </div>

          {thresholds && Object.keys(thresholds).length > 0 && (
            <details
              className="sc-thresholds"
              open={thresholdsOpen}
              onToggle={(e) => setThresholdsOpen(e.currentTarget.open)}
            >
              <summary>
                Snow surface class thresholds
                {changedCount > 0
                  ? ` (${changedCount} changed)`
                  : " (defaults)"}
              </summary>
              <div className="sc-thresholds-dl">
                {Object.entries(thresholds).map(([k, v]) => (
                  <div
                    key={k}
                    className={`sc-threshold-row${k in thresholdsChanged ? " chg" : ""}`}
                  >
                    <span title={k}>
                      {k
                        .replace(/_/g, " ")
                        .replace(/^./, (c) => c.toUpperCase())}
                    </span>
                    <span>{String(v)}</span>
                  </div>
                ))}
              </div>
            </details>
          )}

          <div className="sc-credits">
            <h4>Data &amp; Licences</h4>
            <ul className="sc-credits-list">
              {attributionParts.length > 0 ? (
                attributionParts.map((part, idx) => <li key={idx}>{part}</li>)
              ) : (
                <li>No source credits listed for this run.</li>
              )}
              <li>
                Each weather station popup names the source of its measurement.
              </li>
            </ul>
          </div>
        </div>
      )}

      <div className="sc-card">
        {/* Mobile sheet drag/tap grip */}
        <button
          type="button"
          className="sc-grip"
          aria-expanded={!compact}
          aria-label={
            compact
              ? "Expand Snowcast panel"
              : sheetOpen
                ? "Collapse Snowcast details"
                : "Minimize Snowcast panel"
          }
          onPointerDown={handleGripPointerDown}
          onPointerMove={handleGripPointerMove}
          onPointerUp={handleGripPointerUp}
          onPointerCancel={handleGripPointerUp}
          onClick={handleGripClick}
        />

        {/* Header: Brand, Region Picker, Stations Toggle, Info, Close */}
        <div className="sc-head">
          <div className="sc-head-left">
            <span className="sc-brand">
              <span className="sc-brand-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24">
                  <path d="M3 19 10 7l4 6.5 2.5-3.5L21 19z" />
                </svg>
              </span>
              <span className="sc-brand-text">Snowcast</span>
            </span>

            {compact ? (
              <button
                type="button"
                className="sc-pill-btn sc-current"
                onClick={toggleSize}
              >
                {SHORT_LABELS[activeLayerKey] ?? spec?.title ?? layer}
              </button>
            ) : (
              REGIONS.length > 0 && (
                <>
                  <div
                    className="sc-regions"
                    role="group"
                    aria-label="Snowcast region"
                  >
                    {REGIONS.map((r) => {
                      const active = r.run === run;
                      return (
                        <button
                          key={r.run}
                          type="button"
                          className={`sc-region-btn${active ? " active" : ""}`}
                          aria-pressed={active}
                          onClick={() => onRegion(r.run)}
                        >
                          {r.name}
                        </button>
                      );
                    })}
                  </div>
                  <select
                    className="sc-region-select"
                    aria-label="Snowcast region"
                    value={run}
                    onChange={(e) => onRegion(e.target.value)}
                  >
                    {REGIONS.map((r) => (
                      <option key={r.run} value={r.run}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                </>
              )
            )}
          </div>

          <div className="sc-head-right">
            <button
              type="button"
              className="sc-pill-btn"
              aria-label="Weather stations"
              aria-pressed={stations}
              onClick={() => onStations(!stations)}
              title={
                frameStationCount > 0
                  ? `${stations ? "Hide" : "Show"} ${frameStationCount} weather stations`
                  : "Toggle weather stations (available on analysis frames)"
              }
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 3a6 6 0 0 0-6 6c0 4.5 6 11 6 11s6-6.5 6-11a6 6 0 0 0-6-6zm0 8.2A2.2 2.2 0 1 1 12 6.8a2.2 2.2 0 0 1 0 4.4z" />
              </svg>
              <span className="sc-pill-label-hide-sm">Stations</span>
              {frameStationCount > 0 && (
                <span className="sc-pill-count">{frameStationCount}</span>
              )}
            </button>

            <button
              type="button"
              className="sc-pill-btn"
              aria-label="Snowcast information"
              aria-expanded={infoOpen}
              onClick={toggleInfo}
              title="Model info, thresholds, avalanche bulletin and credits"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16zm-1-9h2v6h-2zm0-4h2v2h-2z" />
              </svg>
              <span className="sc-pill-label-hide-sm">Info</span>
            </button>

            <button
              type="button"
              className="sc-icon-btn sc-expand-btn"
              aria-expanded={sheetOpen}
              onClick={() => setSheet(sheetOpen ? "standard" : "expanded")}
              aria-label={sheetOpen ? "Collapse details" : "Expand details"}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                {sheetOpen ? (
                  <path d="M7.4 9.6 12 14.2l4.6-4.6L18 11l-6 6-6-6z" />
                ) : (
                  <path d="M7.4 14.4 12 9.8l4.6 4.6L18 13l-6-6-6 6z" />
                )}
              </svg>
            </button>

            <button
              type="button"
              className="sc-icon-btn sc-resize"
              onClick={toggleSize}
              aria-label={compact ? "Expand Snowcast" : "Minimize Snowcast"}
              title={compact ? "Expand" : "Minimize"}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path
                  d={
                    compact
                      ? "M5 11h6V5h2v6h6v2h-6v6h-2v-6H5z"
                      : "M5 11h14v2H5z"
                  }
                />
              </svg>
            </button>
            <button
              type="button"
              className="sc-icon-btn"
              onClick={onClose}
              aria-label="Close Snowcast"
              title="Close Snowcast"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="m6.4 5 5.6 5.6L17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4z" />
              </svg>
            </button>
          </div>
        </div>

        {/* Coverage absent hint */}
        {!covered && (
          <div className="sc-coverage-hint" role="status">
            <span className="sc-coverage-text">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z" />
              </svg>
              <span>Outside Snowcast coverage. Explore a region below.</span>
            </span>
            {REGIONS.length > 0 && (
              <span className="sc-coverage-actions">
                {REGIONS.map((r) => (
                  <button
                    key={r.run}
                    type="button"
                    className="sc-coverage-jump"
                    onClick={() => onRegion(r.run)}
                  >
                    {r.name}
                  </button>
                ))}
              </span>
            )}
          </div>
        )}

        {/* Ten-layer picker */}
        <div
          ref={layersRef}
          className="sc-layers"
          role="radiogroup"
          aria-label="Snowcast layer"
          onKeyDown={(event) => {
            const step = ["ArrowRight", "ArrowDown"].includes(event.key)
              ? 1
              : ["ArrowLeft", "ArrowUp"].includes(event.key)
                ? -1
                : 0;
            if (!step) return;
            event.preventDefault();
            const items = event.currentTarget.querySelectorAll("button");
            if (items.length === 0) return;
            const index = layerEntries.findIndex(
              ([key]) => key === activeLayerKey,
            );
            const next =
              ((index < 0 ? 0 : index) + step + items.length) % items.length;
            items[next].focus();
            onLayer(layerEntries[next][0]);
          }}
        >
          {layerEntries.map(([key, item]) => {
            const selected = key === activeLayerKey;
            const missing = Boolean(currentFrame?.missing?.includes(key));
            return (
              <button
                key={key}
                type="button"
                role="radio"
                tabIndex={selected ? 0 : -1}
                aria-checked={selected}
                className={`sc-layer-btn${missing ? " missing" : ""}`}
                title={
                  missing
                    ? `${item.title} (not available for this time)`
                    : item.title
                }
                onClick={() => onLayer(key)}
              >
                <span
                  className="sc-swatch"
                  style={{ background: swatchCss(m, item) }}
                  aria-hidden="true"
                />
                <span className="sc-layer-label">
                  {SHORT_LABELS[key] ?? item.title}
                </span>
              </button>
            );
          })}
        </div>

        {/* Legend with hover indicator */}
        {spec && (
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
                {Object.entries(classesOf(m, spec)).map(([id, cls]) => {
                  const isOn = hoverByte != null && String(hoverByte) === id;
                  const clear = isClearColour(cls.colour);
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
                  <div
                    className="sc-ramp-bar"
                    style={{ background: rampCss(spec) }}
                  >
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
            ) : safeFrame === nowIdx && isStale ? (
              <p className="sc-legend-note warn">
                Latest analysis is{" "}
                {Math.max(0, Math.floor(nowFrameAgeMs / 3_600_000))} h old.
                {isWaiting ? " Waiting for complete weather inputs." : ""}
              </p>
            ) : spec.only_snow ? (
              <p className="sc-legend-note">Shown only where there is snow.</p>
            ) : null}
          </div>
        )}

        {/* Timeline: transport, local time + freshness, past/forecast/outlook scrubber */}
        {frameCount > 0 && (
          <div
            className={`sc-timeline${currentFrame?.forecast ? " is-fc" : ""}`}
          >
            <div className="sc-transport">
              <button
                type="button"
                className="sc-icon-btn sc-step-btn"
                disabled={safeFrame <= 0}
                onClick={() => {
                  onPlaying(false);
                  onFrame(Math.max(0, safeFrame - 1));
                }}
                aria-label="Previous time step"
                title="Previous time step"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M15.4 6.4 14 5l-7 7 7 7 1.4-1.4L9.8 12z" />
                </svg>
              </button>

              <button
                type="button"
                className="sc-play-btn"
                aria-pressed={playing}
                aria-label={playing ? "Pause" : "Play through time"}
                title={playing ? "Pause" : "Play"}
                onClick={() => onPlaying(!playing)}
              >
                {playing ? (
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M7 5.5h3.5v13H7zm6.5 0H17v13h-3.5z" />
                  </svg>
                ) : (
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M8.5 5.5v13l10.5-6.5z" />
                  </svg>
                )}
              </button>

              <button
                type="button"
                className="sc-icon-btn sc-step-btn"
                disabled={safeFrame >= frameCount - 1}
                onClick={() => {
                  onPlaying(false);
                  onFrame(Math.min(frameCount - 1, safeFrame + 1));
                }}
                aria-label="Next time step"
                title="Next time step"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M8.6 6.4 10 5l7 7-7 7-1.4-1.4 5.6-5.6z" />
                </svg>
              </button>
            </div>

            <div className="sc-time-info">
              <div className="sc-time-main">{formattedTime.main}</div>
              <div className="sc-time-sub">
                {formattedTime.zone && (
                  <span className="sc-tz">{formattedTime.zone}</span>
                )}
                {badge.text && (
                  <span
                    className={`sc-badge${badge.cls ? ` ${badge.cls}` : ""}`}
                    title={badge.title || undefined}
                  >
                    {badge.text}
                  </span>
                )}
                {providerTimeStr && (
                  <span
                    className={`sc-freshness${isStale ? " stale" : ""}`}
                    title={`Latest weather input: ${fmtTime(providerTimeStr, locale, tz, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`}
                  >
                    · {formatAgeHours(providerAgeMs)}
                  </span>
                )}
              </div>
            </div>

            <div className="sc-scrubber">
              <div className="sc-scrubber-in sc-cap">
                {nowPct >= (isNarrow ? 26 : 20) && (
                  <span className="sc-cap-past">Past</span>
                )}
                <button
                  type="button"
                  className={`sc-now-btn${nowPct > 88 ? " at-end" : nowPct < 12 ? " at-start" : ""}`}
                  style={{ left: `${nowPct.toFixed(2)}%` }}
                  aria-pressed={safeFrame === nowIdx}
                  onClick={() => {
                    onPlaying(false);
                    onFrame(nowIdx);
                  }}
                >
                  {nowLabel}
                </button>
                {aheadCount > 0 && nowPct <= (isNarrow ? 68 : 74) && (
                  <span className="sc-cap-fc">
                    {outlookIdx >= 1 && (!isNarrow || nowPct <= 54)
                      ? "Forecast · Outlook"
                      : "Forecast"}
                  </span>
                )}
              </div>

              <div className="sc-track">
                <div className="sc-rail">
                  {aheadCount > 0 && (
                    <span
                      className="sc-rail-fc"
                      style={{ left: `${nowPct.toFixed(2)}%` }}
                    />
                  )}
                  {outlookIdx >= 1 && (
                    <span
                      className="sc-rail-ol"
                      style={{ left: `${pctAt(outlookIdx - 1).toFixed(2)}%` }}
                    />
                  )}
                </div>

                <div className="sc-ticks" aria-hidden="true">
                  {frameCount <= 90 &&
                    frames.map((f, i) => (
                      <span
                        key={f.key || i}
                        className="sc-tick"
                        style={{ left: `${pctAt(i).toFixed(2)}%` }}
                      />
                    ))}
                  {aheadCount > 0 && (
                    <span
                      className="sc-tick-now"
                      style={{ left: `${nowPct.toFixed(2)}%` }}
                    />
                  )}
                </div>

                <input
                  type="range"
                  className="sc-range"
                  min={0}
                  max={Math.max(0, frameCount - 1)}
                  step={1}
                  value={safeFrame}
                  aria-label="Forecast time"
                  aria-valuetext={`${formattedTime.main} ${formattedTime.zone}, ${badge.text}`}
                  onChange={(e) => {
                    onPlaying(false);
                    onFrame(Number(e.target.value));
                  }}
                />
              </div>

              <div className="sc-scrubber-in sc-days" aria-hidden="true">
                {dayMarkers.map((d) => (
                  <span
                    key={d.i}
                    className={`sc-day${d.forecast ? " fc" : ""}${d.end ? " end" : ""}`}
                    style={{ left: `${d.left.toFixed(2)}%` }}
                  >
                    {d.label}
                  </span>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Footer: disclaimer, bulletin, thresholds & credits */}
        <div className="sc-foot">
          <div className="sc-foot-left">
            <span>Model estimate, not an avalanche forecast</span>
            {m.bulletin?.url && (
              <>
                <span className="sc-foot-sep" aria-hidden="true">
                  ·
                </span>
                <a
                  className="sc-bulletin-link"
                  href={m.bulletin.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <span>Bulletin: {m.bulletin.name || m.bulletin.url}</span>
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M14 3h7v7h-2V6.41l-9.29 9.3-1.42-1.42 9.3-9.29H14V3zM5 5h6v2H7v10h10v-4h2v6H5V5z" />
                  </svg>
                </a>
              </>
            )}
          </div>

          <div className="sc-foot-right">
            {activeLayerKey === "class" &&
              thresholds &&
              Object.keys(thresholds).length > 0 && (
                <>
                  <button
                    type="button"
                    className="sc-link-btn"
                    onClick={openInfoWithThresholds}
                  >
                    Thresholds{changedCount > 0 ? ` (${changedCount})` : ""}
                  </button>
                  <span className="sc-foot-sep" aria-hidden="true">
                    ·
                  </span>
                </>
              )}
            <button
              type="button"
              className="sc-link-btn"
              onClick={toggleInfo}
              aria-label="Snowcast information"
              aria-expanded={infoOpen}
            >
              Data &amp; licences
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}
