// Per-request step durations: the gate's own steps and every backend call, by the account method's name. Each goes on
// the request note (note.ts), then into the Server-Timing header the gate sends and the `steps` field of server.ts's
// log line. With no note (under `vite dev`), nothing is kept.
import { publishedNote, type RequestNote } from "./note.ts";

const requestNote = (): RequestNote | undefined => publishedNote()?.requests.getStore();

/** The gate's steps; a backend call is named after its method, in kebab case (`chatCount` is `chat-count`). */
export type Step = "limit-route" | "session" | "limit-member" | "resolve";

export type StepTime = { readonly step: string; readonly ms: number };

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

const kebab = (name: string): string => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

/** `target` with every method call kept as a step named after the method, from the call to its promise settling. */
export function timedCalls<T extends object>(
  target: T,
  note: () => RequestNote | undefined = requestNote,
  now: () => number = () => performance.now(),
): T {
  return new Proxy(target, {
    get(object, key, receiver) {
      const value: unknown = Reflect.get(object, key, receiver);
      if (typeof value !== "function" || typeof key !== "string") return value;
      const step = kebab(key);
      return (...args: unknown[]) => {
        const kept = note();
        const started = now();
        const result: unknown = Reflect.apply(value, object, args);
        if (kept === undefined) return result;
        const keep = () => (kept.steps ??= []).push({ step, ms: now() - started });
        if (!(result instanceof Promise)) {
          keep();
          return result;
        }
        return result.finally(keep);
      };
    },
  });
}

/** The Server-Timing value (W3C Server Timing, `name;dur=ms`), one entry per kept step. */
export const serverTiming = (steps: readonly StepTime[]): string =>
  steps.map(({ step, ms }) => `${step};dur=${ms.toFixed(1)}`).join(", ");

/** The log line's `steps` field: whole milliseconds, comma-separated. */
export const stepsField = (steps: readonly StepTime[]): string =>
  steps.map(({ step, ms }) => `${step}=${Math.round(ms)}`).join(",");
