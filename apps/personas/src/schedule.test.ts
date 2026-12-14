import { describe, expect, test } from "bun:test";
import type { Persona } from "./persona.ts";
import { deviceFor, nearestWindow, routineOf, visitMinutes } from "./schedule.ts";

const persona = (windows: Persona["windows"], skipRate = 0): Persona => ({
  id: "t",
  handle: "t",
  name: "T",
  timeZone: "America/Toronto",
  locale: "en-CA",
  devices: {
    phone: {
      label: "phone",
      input: "pointer",
      viewport: { width: 390, height: 844 },
      mobile: true,
      colorScheme: "light",
      zoom: 100,
    },
    computer: {
      label: "laptop",
      input: "pointer",
      viewport: { width: 1280, height: 800 },
      mobile: false,
      colorScheme: "light",
      zoom: 100,
    },
  },
  windows,
  skipRate,
  maxSteps: 5,
  character: "",
  wants: [],
  habits: [],
  knows: [],
  pictures: [],
});

const morningsAndEvenings = persona([
  { days: [2, 6], at: "09:00", minutes: 25, phone: 0.1 },
  { days: [0, 1, 2, 3, 4, 5, 6], at: "21:30", minutes: 10, phone: 0.9 },
]);

describe("nearestWindow", () => {
  test("takes the window nearest the persona's local time, round the clock", () => {
    expect(nearestWindow(morningsAndEvenings, new Date("2026-12-15T14:10:00Z"))?.at).toBe("09:00");
    expect(nearestWindow(morningsAndEvenings, new Date("2026-12-15T05:00:00Z"))?.at).toBe("21:30");
  });
});

describe("visitMinutes", () => {
  test("gives a visit the length of the window it starts in", () => {
    expect(visitMinutes(morningsAndEvenings, new Date("2026-12-15T14:10:00Z"))).toBe(25);
    expect(visitMinutes(morningsAndEvenings, new Date("2026-12-16T02:30:00Z"))).toBe(10);
  });
});

describe("deviceFor", () => {
  test("picks the phone for the nearest window's share of visits and the computer otherwise", () => {
    const evening = new Date("2026-12-16T02:30:00Z");
    expect(deviceFor(morningsAndEvenings, evening, () => 0.5)).toBe("phone");
    expect(deviceFor(morningsAndEvenings, evening, () => 0.95)).toBe("computer");
    expect(deviceFor(morningsAndEvenings, new Date("2026-12-15T14:00:00Z"), () => 0.5)).toBe("computer");
  });
});

describe("routineOf", () => {
  test("says each window in plain words for a Grok Bot routine", () => {
    expect(routineOf(morningsAndEvenings)).toEqual([
      "Tuesdays and Saturdays at 09:00 (America/Toronto), for about 25 minutes",
      "Every day at 21:30 (America/Toronto), for about 10 minutes",
    ]);
  });
});
