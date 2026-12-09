// Per-request step durations: each step's time goes on the request note (note.ts), then into the Server-Timing header
// the gate sends and the `steps` field of server.ts's log line. With no note (under `vite dev`), nothing is kept.
import { publishedNote, type RequestNote } from "./note.ts";

const requestNote = (): RequestNote | undefined => publishedNote()?.requests.getStore();

/** The steps a signed-in request may spend time on, in the order they start. */
export type Step =
  "limit-route" | "session" | "limit-member" | "official" | "bell" | "chat-count" | "chat-setup" | "resolve";

export type StepTime = { readonly step: Step; readonly ms: number };

/** Runs `work` and keeps how long it took under `step` on `note`; a step that throws is kept too. */
export async function timed<T>(
  step: Step,
  work: () => Promise<T>,
  note: RequestNote | undefined = requestNote(),
  now: () => number = () => performance.now(),
): Promise<T> {
  if (note === undefined) return work();
  const started = now();
  try {
    return await work();
  } finally {
    (note.steps ??= []).push({ step, ms: now() - started });
  }
}

/** The Server-Timing value (W3C Server Timing, `name;dur=ms`), one entry per kept step. */
export const serverTiming = (steps: readonly StepTime[]): string =>
  steps.map(({ step, ms }) => `${step};dur=${ms.toFixed(1)}`).join(", ");

/** The log line's `steps` field: whole milliseconds, comma-separated. */
export const stepsField = (steps: readonly StepTime[]): string =>
  steps.map(({ step, ms }) => `${step}=${Math.round(ms)}`).join(",");
