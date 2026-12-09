// "Take a break" on Home: for a day, three days or a week this browser hides counts and Home's news. The
// `__Host-break` cookie holds when it ends, as milliseconds since 1970, and lasts a little longer than any break.

export const BREAKS = [
  { days: 1, label: "A day" },
  { days: 3, label: "Three days" },
  { days: 7, label: "A week" },
] as const;

const DAY = 86_400_000;
const LONGEST = 7 * DAY;

/** The cookie value for a break of `days` starting at `now`, or null for a length Home does not offer. */
export function breakEnd(days: number, now: number): string | null {
  return BREAKS.some((choice) => choice.days === days) ? String(now + days * DAY) : null;
}

/** When the break in `value` ends, as ISO text, or null when there is none running. */
export function breakUntil(value: string | null, now: number): string | null {
  const end = value === null ? Number.NaN : Number(value);
  return Number.isSafeInteger(end) && end > now && end <= now + LONGEST ? new Date(end).toISOString() : null;
}
