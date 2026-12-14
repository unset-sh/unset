// A persona's visit windows: the routine their Grok Bot runs, and which device a visit near one of them is made on.
import type { DeviceKind, Persona, VisitWindow } from "./persona.ts";

const DAY_MINUTES = 24 * 60;
const DAYS = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];

const minutesOf = (at: string) => {
  const [hour, minute] = at.split(":").map(Number);
  return (hour ?? 0) * 60 + (minute ?? 0);
};

/** Minutes past midnight in the persona's zone. */
function localMinutes(persona: Persona, instant: Date): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: persona.timeZone,
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(instant);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return part("hour") * 60 + part("minute");
}

/** The window whose start is nearest the persona's local time, round the clock. */
export function nearestWindow(persona: Persona, at: Date): VisitWindow | null {
  const now = localMinutes(persona, at);
  const distance = (window: VisitWindow) => {
    const apart = Math.abs(minutesOf(window.at) - now);
    return Math.min(apart, DAY_MINUTES - apart);
  };
  return [...persona.windows].sort((a, b) => distance(a) - distance(b))[0] ?? null;
}

/** The device for a visit starting `at`: the phone for the nearest window's share of visits. `random` returns [0, 1). */
export function deviceFor(persona: Persona, at: Date, random: () => number): DeviceKind {
  const window = nearestWindow(persona, at);
  return random() < (window?.phone ?? 0.5) ? "phone" : "computer";
}

/** The routine in plain words, as a Grok Bot routine takes it. */
export function routineOf(persona: Persona): string[] {
  return persona.windows.map((window) => {
    const days = window.days.length === 7 ? "Every day" : window.days.map((day) => DAYS[day] ?? "").join(" and ");
    return `${days} at ${window.at} (${persona.timeZone}), for about ${window.minutes} minutes`;
  });
}

/** How long a visit starting `at` may last: the length of the window nearest it, and at least five minutes. */
export const visitMinutes = (persona: Persona, at: Date) => Math.max(5, nearestWindow(persona, at)?.minutes ?? 0);
