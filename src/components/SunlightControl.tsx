import CloseIcon from "@mui/icons-material/Close";
import {
  Box,
  ButtonBase,
  IconButton,
  NativeSelect,
  Paper,
  Slider,
  Stack,
  ToggleButton,
  Typography,
  useTheme,
} from "@mui/material";
import { useEffect, useMemo, useState } from "react";
import type EventBus from "./EventBus";
import type { Map } from "./Map";
import {
  changeSunlightDate,
  daysInUtcMonth,
  solarDay,
  solarDayAt,
} from "./utils/Sunlight";

interface Props {
  map: Map;
  date: Date;
  eventBus: EventBus;
}

const months = Array.from({ length: 12 }, (_, i) =>
  new Date(2000, i, 1).toLocaleString("en-US", { month: "short" }),
);

function getTimeZone(clock: string) {
  return clock === "device"
    ? Intl.DateTimeFormat().resolvedOptions().timeZone
    : null;
}

function sliderRange(
  { crossings, duration }: ReturnType<typeof solarDay>,
  full: boolean,
) {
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
  return { start, end, canFocus };
}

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
  const timeZone = getTimeZone(clock);
  const solar = useMemo(
    () => solarDay(date, lat, lng, timeZone),
    [date, lat, lng, timeZone],
  );
  const { crossings, format, isDaylight, polarCaption } = solar;
  const { start, end, canFocus } = sliderRange(solar, full);
  const selected = Math.min(end, Math.max(start, minute));
  const current = format(selected);

  function changeClock(nextClock: string) {
    const instant = solar.instantAt(selected);
    const next = solarDayAt(instant, lat, lng, getTimeZone(nextClock));
    const minute = next.minuteAt(instant);
    const { start, end } = sliderRange(next, full);
    if (minute < start || minute > end) setFull(true);
    setMinute(minute);
    setClock(nextClock);
    if (next.date.getTime() !== solar.date.getTime()) {
      eventBus.setSunExposureDate(next.date);
    }
  }

  const pct = (value: number) =>
    (100 * (value - start)) / Math.max(1, end - start);
  useEffect(() => {
    map.setSunPosition(solar.at(selected));
  }, [map, solar, selected]);

  const { palette } = useTheme();
  const dayColor = palette.warning.light;
  const nightColor = palette.info.dark;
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
      sx={{
        position: "fixed",
        zIndex: 2,
        bottom: 42,
        left: 10,
        width: "min(368px, calc(100vw - 64px))",
        boxSizing: "border-box",
        p: 1,
        fontVariantNumeric: "tabular-nums",
      }}
    >
      <Stack
        direction="row"
        sx={{ alignItems: "center", justifyContent: "space-between" }}
      >
        <Stack direction="row">
          <NativeSelect
            disableUnderline
            inputProps={{ "aria-label": "Month" }}
            value={month}
            onChange={(e) => changeDate(+e.target.value, day)}
            sx={{ typography: "body2" }}
          >
            {months.map((m, i) => (
              <option key={m} value={i + 1}>
                {m}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect
            disableUnderline
            inputProps={{ "aria-label": "Day" }}
            value={day}
            onChange={(e) => changeDate(month, +e.target.value)}
            sx={{ typography: "body2" }}
          >
            {Array.from(
              { length: daysInUtcMonth(date.getUTCFullYear(), month) },
              (_, i) => (
                <option key={i}>{i + 1}</option>
              ),
            )}
          </NativeSelect>
        </Stack>
        <Stack
          direction={{ xs: "column", sm: "row" }}
          sx={{
            alignItems: "center",
            flex: 1,
            justifyContent: "center",
            columnGap: 0.5,
            whiteSpace: "nowrap",
          }}
        >
          <Typography
            component="output"
            htmlFor="sunlight-time"
            variant="body2"
            sx={{ fontWeight: "bold" }}
          >
            {current.time}
          </Typography>
          <Typography
            component="label"
            title="Time reference"
            variant="caption"
            color="text.secondary"
            sx={{
              position: "relative",
              lineHeight: 1.2,
              borderBottom: "1px dotted",
              "&:focus-within": {
                outline: "2px solid",
                outlineColor: "primary.main",
              },
            }}
          >
            {current.zone}
            <Box
              component="select"
              aria-label="Time reference"
              value={clock}
              onChange={(e) => changeClock(e.target.value)}
              sx={{
                position: "absolute",
                inset: 0,
                width: 1,
                opacity: 0,
                cursor: "pointer",
              }}
            >
              <option value="solar">Solar time</option>
              <option value="device">Device time</option>
            </Box>
          </Typography>
        </Stack>
        <ToggleButton
          size="small"
          value="full"
          selected={full || !canFocus}
          disabled={!canFocus}
          title={full ? "Focus on daylight" : "Show midnight to midnight"}
          aria-label="Full day"
          onChange={() => setFull((v) => !v)}
          sx={{
            typography: "caption",
            py: 0.25,
            px: 0.75,
            textTransform: "none",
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
      </Stack>
      <Box sx={{ mx: 1.5 }}>
        <Slider
          aria-label="Time of day"
          getAriaValueText={() => current.time + " " + current.zone}
          min={start}
          max={end}
          value={selected}
          track={false}
          marks={crossings.map(({ minute }) => ({ value: minute }))}
          onChange={(_, value) => setMinute(value)}
          slotProps={{
            input: { id: "sunlight-time" },
            rail: {
              style: {
                background: `linear-gradient(to right, ${gradient.join(",")})`,
              },
              sx: { opacity: 1 },
            },
            mark: { sx: { height: 16, bgcolor: "text.primary" } },
          }}
          sx={{ display: "block", height: 6 }}
        />
        {polarCaption ? (
          <Typography variant="caption" component="div" align="center">
            {polarCaption}
          </Typography>
        ) : (
          <Box
            sx={{
              display: "grid",
              gridAutoFlow: "column",
              gridAutoColumns: "minmax(0,1fr)",
              "--event-width": "64px",
            }}
          >
            {crossings.map(({ minute, rising }, index) => {
              const { time, zone } = format(minute);
              const name = rising ? "Sunrise" : "Sunset";
              // Give each label a column and align it with its mark when it fits.
              const positionInColumn =
                positions[index] * crossings.length - index * 100;
              return (
                <ButtonBase
                  key={minute}
                  sx={{
                    typography: "caption",
                    flexDirection: "column",
                    justifySelf: "start",
                    width: "min(100%, var(--event-width))",
                    borderRadius: 1,
                    color: "text.secondary",
                    "& svg": { color: rising ? "warning.dark" : "error.dark" },
                    "&:hover, &.Mui-focusVisible": { bgcolor: "action.hover" },
                  }}
                  style={{
                    marginLeft: `clamp(0px, calc(${positionInColumn}% - var(--event-width) / 2), calc(100% - var(--event-width)))`,
                  }}
                  aria-label={`${name} ${time} ${zone}`}
                  title={`${name} · ${time} ${zone}`}
                  onClick={() => setMinute(minute)}
                >
                  <Horizon rising={rising} />
                  {time}
                </ButtonBase>
              );
            })}
          </Box>
        )}
      </Box>
    </Paper>
  );
}
