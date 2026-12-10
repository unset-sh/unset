import { describe, expect, test } from "vitest";
import type { RequestNote } from "./note.ts";
import { serverTiming, stepsField, timed, timedCalls } from "./timing.ts";

const clock =
  (...times: number[]) =>
  () =>
    times.shift() ?? 0;

describe("timed", () => {
  test("keeps each step's duration on the note, a failed step included", async () => {
    const note: RequestNote = { reqId: "r" };
    expect(await timed("session", async () => "member", note, clock(10, 52.4))).toBe("member");
    await expect(timed("resolve", () => Promise.reject(new Error("down")), note, clock(60, 190))).rejects.toThrow(
      "down",
    );
    expect(note.steps).toEqual([
      { step: "session", ms: 42.4 },
      { step: "resolve", ms: 130 },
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

describe("timedCalls", () => {
  test("keeps each method call under the method's kebab name, sync and async alike", async () => {
    const note: RequestNote = { reqId: "r" };
    const accounts = timedCalls(
      {
        chatCount: async (n: number) => n + 1,
        shape: () => "plain",
        broken: () => Promise.reject(new Error("down")),
        label: "not a method",
      },
      () => note,
      clock(0, 12, 20, 21, 30, 35),
    );
    expect(await accounts.chatCount(1)).toBe(2);
    expect(accounts.shape()).toBe("plain");
    await expect(accounts.broken()).rejects.toThrow("down");
    expect(accounts.label).toBe("not a method");
    expect(note.steps).toEqual([
      { step: "chat-count", ms: 12 },
      { step: "shape", ms: 1 },
      { step: "broken", ms: 5 },
    ]);
  });
});
