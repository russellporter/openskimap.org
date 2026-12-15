import CloseIcon from "@mui/icons-material/Close";
import { IconButton, Paper, ToggleButton } from "@mui/material";
import { useEffect, useMemo, useState } from "react";
import type EventBus from "./EventBus";
import type { Map } from "./Map";
import { changeSunlightDate, daysInUtcMonth, solarDay } from "./utils/Sunlight";
import "./SunlightControl.css";

interface Props {
  map: Map;
  date: Date;
  eventBus: EventBus;
}

const months = Array.from({ length: 12 }, (_, i) =>
  new Date(2000, i, 1).toLocaleString("en-US", { month: "short" }),
);

function Horizon({ rising }: { rising: boolean }) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M2 18h20M5 21h14M3 13l-1-.4m5-3L5.5 8m11.5 1.6L18.5 8M21 13l1-.4" />
      <path d="M6 17a6 6 0 0 1 12 0" fill="currentColor" fillOpacity=".2" />
      <path d={rising ? "M12 8V2m-3 3 3-3 3 3" : "M12 2v6m-3-3 3 3 3-3"} />
    </svg>
  );
}

export default function SunlightControl({ map, date, eventBus }: Props) {
  const [center, setCenter] = useState(() => map.getCenter());
  const [full, setFull] = useState(false);
  const [minute, setMinute] = useState(600);
  const [clock, setClock] = useState("solar");
  useEffect(() => {
    const raw = map.getMaplibreMap();
    const update = () => setCenter(raw.getCenter());
    raw.on("moveend", update);
    return () => {
      raw.off("moveend", update);
    };
  }, [map]);

  const month = date.getUTCMonth() + 1,
    day = date.getUTCDate();
  function changeDate(m: number, d: number) {
    eventBus.setSunExposureDate(changeSunlightDate(date, m, d));
  }
  const { lat, lng } = center.wrap();
  const timeZone =
    clock === "device"
      ? Intl.DateTimeFormat().resolvedOptions().timeZone
      : null;
  const solar = useMemo(
    () => solarDay(date, lat, lng, timeZone),
    [date, lat, lng, timeZone],
  );
  const { crossings, duration, format, isDaylight, polarCaption } = solar;
  const [sunrise, sunset] = crossings;
  const canFocus = crossings.length === 2 && sunrise.rising && !sunset.rising;
  const start =
    full || !canFocus
      ? 0
      : Math.max(0, 60 * Math.floor((sunrise.minute - 60) / 60));
  const end =
    full || !canFocus
      ? duration
      : Math.min(duration, 60 * Math.ceil((sunset.minute + 60) / 60));
  const selected = Math.min(end, Math.max(start, minute));
  const current = format(selected);
  const pct = (value: number) =>
    (100 * (value - start)) / Math.max(1, end - start);
  useEffect(() => {
    map.setSunPosition(solar.at(selected));
  }, [map, solar, selected]);

  const dayColor = "#f2aa34",
    nightColor = "#647c9a";
  const gradient = [isDaylight(start) ? dayColor : nightColor];
  const positions = crossings.map(({ minute }) => pct(minute));
  for (const [index, { rising }] of crossings.entries()) {
    const position = positions[index];
    const before = (position + (positions[index - 1] ?? 0)) / 2;
    const after = (position + (positions[index + 1] ?? 100)) / 2;
    gradient.push(
      `${rising ? nightColor : dayColor} ${Math.max(position - 3, before)}%`,
      `${rising ? dayColor : nightColor} ${Math.min(position + 3, after)}%`,
    );
  }
  gradient.push(isDaylight(end) ? dayColor : nightColor);
  return (
    <Paper
      component="section"
      elevation={3}
      aria-label="Sun exposure by time of day"
      className="sunlight-control"
      sx={{ typography: "body2" }}
    >
      <div className="sunlight-header">
        <div className="sunlight-date">
          <select
            aria-label="Month"
            value={month}
            onChange={(e) => changeDate(+e.target.value, day)}
          >
            {months.map((m, i) => (
              <option key={m} value={i + 1}>
                {m}
              </option>
            ))}
          </select>
          <select
            aria-label="Day"
            value={day}
            onChange={(e) => changeDate(month, +e.target.value)}
          >
            {Array.from(
              { length: daysInUtcMonth(date.getUTCFullYear(), month) },
              (_, i) => (
                <option key={i}>{i + 1}</option>
              ),
            )}
          </select>
        </div>
        <div className="sunlight-clock">
          <output htmlFor="sunlight-time">{current.time}</output>
          <label title="Time reference">
            {current.zone}
            <select
              aria-label="Time reference"
              value={clock}
              onChange={(e) => setClock(e.target.value)}
            >
              <option value="solar">Solar time</option>
              <option value="device">Device time</option>
            </select>
          </label>
        </div>
        <ToggleButton
          size="small"
          value="full"
          selected={full || !canFocus}
          disabled={!canFocus}
          title={full ? "Focus on daylight" : "Show midnight to midnight"}
          aria-label="Full day"
          onChange={() => setFull((v) => !v)}
          sx={{
            py: 0.25,
            px: 0.75,
            textTransform: "none",
            fontSize: 12,
            lineHeight: 1.65,
          }}
        >
          24h
        </ToggleButton>
        <IconButton
          size="small"
          aria-label="Turn off sun exposure"
          onClick={() => eventBus.setMapStyleOverlay(null)}
        >
          <CloseIcon fontSize="small" />
        </IconButton>
      </div>
      <div className="sunlight-track">
        <div
          className="sunlight-bar"
          style={{
            background: "linear-gradient(to right," + gradient.join(",") + ")",
          }}
        />
        <input
          id="sunlight-time"
          type="range"
          min={start}
          max={end}
          step={1}
          value={selected}
          aria-label="Time of day"
          aria-valuetext={current.time + " " + current.zone}
          onChange={(e) => setMinute(+e.target.value)}
        />
        {crossings.map(({ minute, rising }) => (
          <span
            key={`${minute}-${rising}`}
            className="sunlight-event-mark"
            style={{ left: pct(minute) + "%" }}
            aria-hidden="true"
          />
        ))}
        {polarCaption ? (
          <span className="sunlight-polar">{polarCaption}</span>
        ) : (
          <div className="sunlight-events">
            {crossings.map(({ minute, rising }, index) => {
              const { time, zone } = format(minute);
              const name = rising ? "Sunrise" : "Sunset";
              // Give each label a column and align it with its mark when it fits.
              const positionInColumn =
                positions[index] * crossings.length - index * 100;
              return (
                <button
                  key={`${minute}-${rising}`}
                  type="button"
                  className={rising ? undefined : "sunlight-sunset"}
                  style={{
                    marginLeft: `clamp(0px, calc(${positionInColumn}% - var(--event-label-width) / 2), calc(100% - var(--event-label-width)))`,
                  }}
                  aria-label={`${name} ${time} ${zone}`}
                  title={`${name} · ${time} ${zone}`}
                  onClick={() => setMinute(minute)}
                >
                  <Horizon rising={rising} />
                  {time}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </Paper>
  );
}
