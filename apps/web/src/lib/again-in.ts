const words = new Intl.RelativeTimeFormat("en-GB");

/** When a limit lets someone try again, rounded up: "in 5 minutes", "in 12 hours". */
export function againIn(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return minutes < 60 ? words.format(minutes, "minute") : words.format(Math.ceil(minutes / 60), "hour");
}
