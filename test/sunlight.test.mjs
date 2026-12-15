import assert from "node:assert/strict";
import test from "node:test";
import {
  changeSunlightDate,
  daysInUtcMonth,
  solarDay,
  solarDayAt,
  utcDayOfYear,
} from "../src/components/utils/Sunlight.ts";

test("daily tile dates use the selected UTC day even across DST and leap years", () => {
  assert.equal(utcDayOfYear(new Date("2026-01-01")), 1);
  assert.equal(utcDayOfYear(new Date("2024-02-29")), 60);
  assert.equal(utcDayOfYear(new Date("2026-07-01")), 182);
  assert.equal(utcDayOfYear(new Date("2024-12-31")), 366);
});

const mountain = [46.934, -121.486, "America/Los_Angeles"];

test("switching January 31 to February clamps within the saved UTC year", () => {
  for (const [year, lastDay] of [
    [2026, 28],
    [2024, 29],
    [2100, 28],
  ]) {
    const january = new Date(`${year}-01-31T00:00:00.000Z`);

    assert.equal(daysInUtcMonth(january.getUTCFullYear(), 2), lastDay);
    const february = changeSunlightDate(january, 2, january.getUTCDate());
    assert.equal(february.toISOString(), `${year}-02-${lastDay}T00:00:00.000Z`);
    assert.equal(
      changeSunlightDate(february, 2, 15).toISOString(),
      `${year}-02-15T00:00:00.000Z`,
    );
  }
});

test("calculates summer and winter daylight and solar position", () => {
  const summer = solarDay(new Date("2024-06-21"), ...mountain);
  const winter = solarDay(new Date("2024-12-21"), ...mountain);

  assert.equal(summer.duration, 1440);
  assert.ok(
    summer.crossings[0].minute > 300 && summer.crossings[0].minute < 330,
  );
  assert.ok(
    summer.crossings[1].minute > 1260 && summer.crossings[1].minute < 1290,
  );
  assert.ok(
    winter.crossings[0].minute > 450 && winter.crossings[0].minute < 480,
  );
  assert.ok(
    winter.crossings[1].minute > 960 && winter.crossings[1].minute < 990,
  );
  for (const { at, crossings } of [summer, winter]) {
    assert.deepEqual(
      crossings.map(({ rising }) => rising),
      [true, false],
    );
    const [sunrise, sunset] = crossings.map(({ minute }) => minute);
    assert.ok(Math.abs(at(sunrise).altitude + 0.833) < 0.1);
    assert.ok(Math.abs(at(sunset).altitude + 0.833) < 0.1);
    assert.ok(at(sunrise).azimuth > 0 && at(sunrise).azimuth < 180);
    assert.ok(at(sunset).azimuth > 180 && at(sunset).azimuth < 360);
  }
  assert.ok(summer.at(780).altitude > 65);
  assert.ok(winter.at(720).altitude < 20);
  assert.deepEqual(winter.format(615), { time: "10:15 AM", zone: "PST" });
});

test("calculates daylight on February 29", () => {
  const previous = solarDay(new Date("2024-02-28"), ...mountain);
  const leapDay = solarDay(new Date("2024-02-29"), ...mountain);
  const next = solarDay(new Date("2024-03-01"), ...mountain);

  assert.equal(leapDay.duration, 1440);
  assert.ok(previous.crossings[0].minute > leapDay.crossings[0].minute);
  assert.ok(leapDay.crossings[0].minute > next.crossings[0].minute);
  assert.ok(previous.crossings[1].minute < leapDay.crossings[1].minute);
  assert.ok(leapDay.crossings[1].minute < next.crossings[1].minute);
});

test("uses the saved March 9 date when newer years have a different DST offset", () => {
  const saved = solarDay(new Date("2024-03-09"), ...mountain);
  const later = solarDay(new Date("2026-03-09"), ...mountain);

  assert.deepEqual(saved.format(saved.crossings[0].minute), {
    time: "6:31 AM",
    zone: "PST",
  });
  assert.deepEqual(later.format(later.crossings[0].minute), {
    time: "7:33 AM",
    zone: "PDT",
  });
  assert.ok(saved.at(600).altitude - later.at(600).altitude > 7);
});

test("uses elapsed time across the saved March 10 spring DST jump", () => {
  const spring = solarDay(new Date("2024-03-10"), ...mountain);
  const later = solarDay(new Date("2026-03-10"), ...mountain);

  assert.equal(spring.duration, 1380);
  assert.equal(spring.format(0).zone, "PST");
  assert.deepEqual(spring.format(119), { time: "1:59 AM", zone: "PST" });
  assert.deepEqual(spring.format(120), { time: "3:00 AM", zone: "PDT" });
  assert.ok(
    spring.crossings[0].minute > 360 && spring.crossings[0].minute < 390,
  );
  assert.equal(later.duration, 1440);
  assert.equal(later.format(0).zone, "PDT");
});

test("distinguishes the two occurrences of the repeated fall hour", () => {
  const fall = solarDay(new Date("2024-11-03"), ...mountain);

  assert.equal(fall.duration, 1500);
  assert.deepEqual(fall.format(75), { time: "1:15 AM", zone: "PDT" });
  assert.deepEqual(fall.format(135), { time: "1:15 AM", zone: "PST" });
});

test("reports a second sunrise on the 25-hour Denver day at a distant map center", () => {
  const day = solarDay(new Date("2026-11-01"), 45.92, 6.87, "America/Denver");

  assert.equal(day.duration, 1500);
  assert.deepEqual(day.crossings, [
    { minute: 11, rising: true },
    { minute: 620, rising: false },
    { minute: 1453, rising: true },
  ]);
  assert.deepEqual(day.format(1453), { time: "11:13 PM", zone: "MST" });
  assert.equal(day.isDaylight(0), false);
  assert.equal(day.isDaylight(12), true);
  assert.equal(day.isDaylight(621), false);
  assert.equal(day.isDaylight(1454), true);
  assert.equal(day.isDaylight(day.duration), true);
  assert.equal(day.polarCaption, null);
});

test("starts at the first available local time when DST skips midnight", () => {
  const day = solarDay(
    new Date("2024-09-08"),
    -33.35,
    -70.25,
    "America/Santiago",
  );

  assert.equal(day.duration, 1380);
  assert.equal(day.format(0).time, "1:00 AM");
});

test("uses apparent solar time when the resort time zone is unavailable", () => {
  const day = solarDay(new Date("2024-06-21"), 46.934, -121.486, null);

  assert.equal(day.duration, 1440);
  assert.deepEqual(day.format(720), { time: "12:00 PM", zone: "solar" });
  assert.ok(day.at(720).altitude > day.at(719).altitude);
  assert.ok(day.at(720).altitude > day.at(721).altitude);
  assert.equal(day.at(720).azimuth, 180);
  assert.equal(day.crossings[0].minute + day.crossings[1].minute, 1440);
});

test("keeps the same summer solar noon when switching to device time and back", () => {
  const [latitude, longitude, timeZone] = mountain;
  const solar = solarDay(new Date("2024-06-21"), latitude, longitude, null);
  const instant = solar.instantAt(720);
  const device = solarDayAt(instant, latitude, longitude, timeZone);
  const deviceMinute = device.minuteAt(instant);
  assert.equal(device.date.toISOString(), "2024-06-21T00:00:00.000Z");
  assert.ok(Math.abs(deviceMinute - (13 * 60 + 8)) < 1);
  assert.equal(device.format(deviceMinute).zone, "PDT");
  assert.ok(
    Math.abs(device.at(deviceMinute).altitude - solar.at(720).altitude) <
      0.00001,
  );
  assert.ok(
    Math.abs(device.at(deviceMinute).azimuth - solar.at(720).azimuth) < 0.00001,
  );

  const deviceInstant = device.instantAt(deviceMinute);
  const restored = solarDayAt(deviceInstant, latitude, longitude, null);
  assert.equal(restored.date.getTime(), solar.date.getTime());
  assert.equal(restored.minuteAt(deviceInstant), 720);
});

test("converts the date across device midnight at the end of the saved year", () => {
  const [latitude, longitude, timeZone] = mountain;
  const solar = solarDay(new Date("2024-12-31"), latitude, longitude, null);
  const instant = solar.instantAt(1439);
  const device = solarDayAt(instant, latitude, longitude, timeZone);
  const deviceMinute = device.minuteAt(instant);
  assert.equal(device.date.toISOString(), "2025-01-01T00:00:00.000Z");
  assert.ok(deviceMinute > 0 && deviceMinute < 15);
  assert.equal(device.format(deviceMinute).zone, "PST");

  const deviceInstant = device.instantAt(deviceMinute);
  const restored = solarDayAt(deviceInstant, latitude, longitude, null);
  assert.equal(restored.date.toISOString(), "2024-12-31T00:00:00.000Z");
  assert.equal(restored.minuteAt(deviceInstant), 1439);
});

test("preserves elapsed time when switching between references around DST transitions", () => {
  const [latitude, longitude, timeZone] = mountain;
  for (const [date, minutes] of [
    ["2024-03-10", [119, 120]],
    ["2024-11-03", [75, 135]],
  ]) {
    const device = solarDay(new Date(date), ...mountain);
    for (const minute of minutes) {
      const instant = device.instantAt(minute);
      const solar = solarDayAt(instant, latitude, longitude, null);
      const solarInstant = solar.instantAt(solar.minuteAt(instant));
      const restored = solarDayAt(solarInstant, latitude, longitude, timeZone);
      assert.equal(restored.date.getTime(), device.date.getTime());
      assert.equal(restored.minuteAt(solarInstant), minute);
    }
  }
});

test("represents polar day and night without sunrise or sunset", () => {
  const summer = solarDay(
    new Date("2024-06-21"),
    78.22,
    15.65,
    "Arctic/Longyearbyen",
  );
  const winter = solarDay(
    new Date("2024-12-21"),
    78.22,
    15.65,
    "Arctic/Longyearbyen",
  );

  assert.deepEqual(summer.crossings, []);
  assert.deepEqual(winter.crossings, []);
  assert.equal(summer.polarCaption, "Midnight sun");
  assert.equal(winter.polarCaption, "Polar night");
  assert.equal(summer.isDaylight(0), true);
  assert.equal(winter.isDaylight(720), false);
});

test("calls continuous daylight midnight sun even below zero degrees at device noon", () => {
  const day = solarDay(
    new Date("2024-05-18"),
    69.65,
    18.96,
    "Pacific/Pago_Pago",
  );

  assert.deepEqual(day.crossings, []);
  assert.equal(day.polarCaption, "Midnight sun");
  assert.equal(day.isDaylight(0), true);
  assert.equal(day.isDaylight(day.duration), true);
  assert.ok(day.at(720).altitude < 0);
  assert.equal(day.isDaylight(720), true);
});

test("reports the single crossing when the midnight sun begins", () => {
  const day = solarDay(new Date("2024-05-17"), 69.65, 18.96, "Europe/Oslo");

  assert.equal(day.crossings.length, 1);
  const [sunrise] = day.crossings;
  assert.equal(sunrise.rising, true);
  assert.ok(sunrise.minute > 60 && sunrise.minute < 120);
  assert.equal(day.polarCaption, null);
});
