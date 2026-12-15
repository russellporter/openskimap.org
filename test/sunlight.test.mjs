import assert from "node:assert/strict";
import test from "node:test";
import { solarDay, utcDayOfYear } from "../src/components/utils/Sunlight.ts";

test("daily tile dates use the selected UTC day even across DST and leap years", () => {
  assert.equal(utcDayOfYear(new Date("2026-01-01")), 1);
  assert.equal(utcDayOfYear(new Date("2024-02-29")), 60);
  assert.equal(utcDayOfYear(new Date("2026-07-01")), 182);
  assert.equal(utcDayOfYear(new Date("2024-12-31")), 366);
});

const mountain = [46.934, -121.486, "America/Los_Angeles"];

test("calculates summer and winter daylight and solar position", () => {
  const summer = solarDay(2024, 6, 21, ...mountain);
  const winter = solarDay(2024, 12, 21, ...mountain);

  assert.equal(summer.duration, 1440);
  assert.ok(summer.sunrise > 300 && summer.sunrise < 330);
  assert.ok(summer.sunset > 1260 && summer.sunset < 1290);
  assert.ok(winter.sunrise > 450 && winter.sunrise < 480);
  assert.ok(winter.sunset > 960 && winter.sunset < 990);
  for (const { at, sunrise, sunset } of [summer, winter]) {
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
  const previous = solarDay(2024, 2, 28, ...mountain);
  const leapDay = solarDay(2024, 2, 29, ...mountain);
  const next = solarDay(2024, 3, 1, ...mountain);

  assert.equal(leapDay.duration, 1440);
  assert.ok(previous.sunrise > leapDay.sunrise);
  assert.ok(leapDay.sunrise > next.sunrise);
  assert.ok(previous.sunset < leapDay.sunset);
  assert.ok(leapDay.sunset < next.sunset);
});

test("uses elapsed time across the spring DST jump", () => {
  const spring = solarDay(2024, 3, 10, ...mountain);

  assert.equal(spring.duration, 1380);
  assert.deepEqual(spring.format(119), { time: "1:59 AM", zone: "PST" });
  assert.deepEqual(spring.format(120), { time: "3:00 AM", zone: "PDT" });
  assert.ok(spring.sunrise > 360 && spring.sunrise < 390);
});

test("distinguishes the two occurrences of the repeated fall hour", () => {
  const fall = solarDay(2024, 11, 3, ...mountain);

  assert.equal(fall.duration, 1500);
  assert.deepEqual(fall.format(75), { time: "1:15 AM", zone: "PDT" });
  assert.deepEqual(fall.format(135), { time: "1:15 AM", zone: "PST" });
});

test("starts at the first available local time when DST skips midnight", () => {
  const day = solarDay(2024, 9, 8, -33.35, -70.25, "America/Santiago");

  assert.equal(day.duration, 1380);
  assert.equal(day.format(0).time, "1:00 AM");
});

test("uses apparent solar time when the resort time zone is unavailable", () => {
  const day = solarDay(2024, 6, 21, 46.934, -121.486, null);

  assert.equal(day.duration, 1440);
  assert.deepEqual(day.format(720), { time: "12:00 PM", zone: "solar" });
  assert.ok(day.at(720).altitude > day.at(719).altitude);
  assert.ok(day.at(720).altitude > day.at(721).altitude);
  assert.equal(day.at(720).azimuth, 180);
  assert.equal(day.sunrise + day.sunset, 1440);
});

test("represents polar day and night without sunrise or sunset", () => {
  const summer = solarDay(2024, 6, 21, 78.22, 15.65, "Arctic/Longyearbyen");
  const winter = solarDay(2024, 12, 21, 78.22, 15.65, "Arctic/Longyearbyen");

  assert.equal(summer.sunrise, null);
  assert.equal(summer.sunset, null);
  assert.equal(winter.sunrise, null);
  assert.equal(winter.sunset, null);
  assert.ok(summer.at(0).altitude > 0);
  assert.ok(winter.at(720).altitude < 0);
});

test("reports the single crossing when the midnight sun begins", () => {
  const day = solarDay(2024, 5, 17, 69.65, 18.96, "Europe/Oslo");

  assert.ok(day.sunrise > 60 && day.sunrise < 120);
  assert.equal(day.sunset, null);
});
