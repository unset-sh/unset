import { describe, expect, test } from "vitest";
import type { RequestNote } from "./note.ts";
import { serverTiming, stepsField, timed } from "./timing.ts";

const clock =
  (...times: number[]) =>
  () =>
    times.shift() ?? 0;

describe("timed", () => {
  test("keeps each step's duration on the note, a failed step included", async () => {
    const note: RequestNote = { reqId: "r" };
    expect(await timed("session", async () => "member", note, clock(10, 52.4))).toBe("member");
    await expect(timed("bell", () => Promise.reject(new Error("down")), note, clock(60, 190))).rejects.toThrow("down");
    expect(note.steps).toEqual([
      { step: "session", ms: 42.4 },
      { step: "bell", ms: 130 },
    ]);
  });

  test("runs the work and keeps nothing without a note", async () => {
    expect(await timed("session", async () => 1, undefined)).toBe(1);
  });

  test("formats Server-Timing and the log field", () => {
    const steps = [
      { step: "session", ms: 42.44 },
      { step: "bell", ms: 130 },
    ] as const;
    expect(serverTiming(steps)).toBe("session;dur=42.4, bell;dur=130.0");
    expect(stepsField(steps)).toBe("session=42,bell=130");
  });
});
