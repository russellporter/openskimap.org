const minuteMs = 60_000;
const dayMinutes = 1_440;
const dayMs = dayMinutes * minuteMs;
const radians = Math.PI / 180;
const horizon = -0.833;
const aboveHorizon = (altitude: number) => altitude >= horizon;

// The date picker and saved ISO date both use a UTC calendar day.
export function utcDayOfYear(date: Date) {
  return (
    Math.floor(
      (date.getTime() - Date.UTC(date.getUTCFullYear(), 0, 1)) / dayMs,
    ) + 1
  );
}

function utcMidnight(year: number, month: number, day: number) {
  const date = new Date(0);
  return date.setUTCFullYear(year, month - 1, day);
}

export function daysInUtcMonth(year: number, month: number) {
  return new Date(utcMidnight(year, month + 1, 0)).getUTCDate();
}

export function changeSunlightDate(date: Date, month: number, day: number) {
  const year = date.getUTCFullYear();
  return new Date(
    utcMidnight(year, month, Math.min(day, daysInUtcMonth(year, month))),
  );
}

function dateParts(formatter: Intl.DateTimeFormat, instant: number) {
  return Object.fromEntries(
    formatter.formatToParts(instant).map(({ type, value }) => [type, value]),
  );
}

function calendarFormatter(timeZone: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23",
  });
}

function localMidnight(date: number, formatter: Intl.DateTimeFormat) {
  const midnight = date / minuteMs;
  function clockMinute(utcMinute: number) {
    const { year, month, day, hour, minute } = dateParts(
      formatter,
      utcMinute * minuteMs,
    );
    return utcMidnight(+year, +month, +day) / minuteMs + +hour * 60 + +minute;
  }

  // Test both offsets when the time zone repeats midnight.
  const early = midnight - 2 * dayMinutes;
  const late = midnight + 2 * dayMinutes;
  const first = midnight + early - clockMinute(early);
  const second = midnight + late - clockMinute(late);
  let before = Math.min(first, second);
  let after = Math.max(first, second);
  if (clockMinute(before) === midnight) return before * minuteMs;
  if (clockMinute(after) === midnight) return after * minuteMs;

  // A forward jump can skip midnight. Find the first minute of the new date.
  while (after - before > 1) {
    const middle = Math.floor((before + after) / 2);
    if (clockMinute(middle) < midnight) {
      before = middle;
    } else {
      after = middle;
    }
  }
  return after * minuteMs;
}

function solarCoordinates(instant: number) {
  const year = new Date(instant).getUTCFullYear();
  const startOfYear = utcMidnight(year, 1, 1);
  const yearLength = utcMidnight(year + 1, 1, 1) - startOfYear;
  // NOAA's fractional-year approximation for equation of time and declination.
  const angle =
    (2 * Math.PI * (instant - startOfYear - dayMs / 2)) / yearLength;
  const { cos, sin } = Math;
  const equationOfTime =
    229.18 *
    (0.000075 +
      0.001868 * cos(angle) -
      0.032077 * sin(angle) -
      0.014615 * cos(2 * angle) -
      0.040849 * sin(2 * angle));
  const declination =
    0.006918 -
    0.399912 * cos(angle) +
    0.070257 * sin(angle) -
    0.006758 * cos(2 * angle) +
    0.000907 * sin(2 * angle) -
    0.002697 * cos(3 * angle) +
    0.00148 * sin(3 * angle);
  return { equationOfTime, declination };
}

function solarClockTime(instant: number, longitudeMinutes: number) {
  return (
    instant +
    (solarCoordinates(instant).equationOfTime + longitudeMinutes) * minuteMs
  );
}

/** The calendar day containing an instant in the requested time reference. */
export function solarDayAt(
  instant: number,
  latitude: number,
  longitude: number,
  timeZone: string | null,
) {
  let date: number;
  if (timeZone) {
    const { year, month, day } = dateParts(
      calendarFormatter(timeZone),
      instant,
    );
    date = utcMidnight(+year, +month, +day);
  } else {
    const clockTime = Math.round(solarClockTime(instant, 4 * longitude));
    date = Math.floor(clockTime / dayMs) * dayMs;
  }
  return solarDay(new Date(date), latitude, longitude, timeZone);
}

/** Solar position and daylight events for the saved UTC calendar date. */
export function solarDay(
  selectedDate: Date,
  latitude: number,
  longitude: number,
  timeZone: string | null,
) {
  const date = utcMidnight(
    selectedDate.getUTCFullYear(),
    selectedDate.getUTCMonth() + 1,
    selectedDate.getUTCDate(),
  );
  const dateFormatter = timeZone ? calendarFormatter(timeZone) : null;
  const longitudeMinutes = 4 * longitude;
  const start = dateFormatter ? localMidnight(date, dateFormatter) : date;
  const duration = dateFormatter
    ? (localMidnight(date + dayMs, dateFormatter) - start) / minuteMs
    : dayMinutes;
  const clockFormatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timeZone ?? "UTC",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZoneName: timeZone ? "short" : undefined,
  });
  const { sin, cos, asin, atan2 } = Math;
  const sinLatitude = sin(latitude * radians);
  const cosLatitude = cos(latitude * radians);

  function instantAt(minute: number) {
    const clockTime = start + minute * minuteMs;
    if (timeZone) return clockTime;

    // The equation of time varies slowly, so successive corrections converge.
    let instant = clockTime - longitudeMinutes * minuteMs;
    for (let i = 0; i < 3; i++) {
      instant += clockTime - solarClockTime(instant, longitudeMinutes);
    }
    return instant;
  }

  function minuteAt(instant: number) {
    const clockTime = timeZone
      ? instant
      : solarClockTime(instant, longitudeMinutes);
    return (Math.round(clockTime) - start) / minuteMs;
  }

  function at(minute: number) {
    const instant = instantAt(minute);
    const { equationOfTime, declination } = solarCoordinates(instant);
    const solarMinute = timeZone
      ? instant / minuteMs + equationOfTime + longitudeMinutes
      : minute;
    const hourAngle = ((solarMinute % dayMinutes) / 4 - 180) * radians;
    const sinDeclination = sin(declination);
    const cosDeclination = cos(declination);
    const projection = cosDeclination * cos(hourAngle);
    const north = cosLatitude * sinDeclination - sinLatitude * projection;
    const east = -cosDeclination * sin(hourAngle);
    const vertical = sinLatitude * sinDeclination + cosLatitude * projection;
    return {
      altitude: asin(Math.max(-1, Math.min(1, vertical))) / radians,
      azimuth: (atan2(east, north) / radians + 360) % 360,
    };
  }

  function format(minute: number) {
    const instant = (timeZone ? start : 0) + minute * minuteMs;
    const parts = dateParts(clockFormatter, instant);
    return {
      time: `${parts.hour}:${parts.minute} ${parts.dayPeriod}`,
      zone: parts.timeZoneName ?? "solar",
    };
  }

  function isDaylight(minute: number) {
    return aboveHorizon(at(minute).altitude);
  }

  const crossings: { minute: number; rising: boolean }[] = [];
  let previousAltitude = at(0).altitude;
  // Civil days can contain a single crossing near the poles or three on a long day.
  for (let minute = 1; minute <= duration; minute++) {
    const altitude = at(minute).altitude;
    const rising = aboveHorizon(altitude);
    if (aboveHorizon(previousAltitude) !== rising) {
      crossings.push({
        minute: Math.round(
          minute -
            1 +
            (horizon - previousAltitude) / (altitude - previousAltitude),
        ),
        rising,
      });
    }
    previousAltitude = altitude;
  }

  const polarCaption = crossings.length
    ? null
    : isDaylight(0)
      ? "Midnight sun"
      : "Polar night";

  return {
    date: new Date(date),
    duration,
    crossings,
    instantAt,
    minuteAt,
    at,
    format,
    isDaylight,
    polarCaption,
  };
}
