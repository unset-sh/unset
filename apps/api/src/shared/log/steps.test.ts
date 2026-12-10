// Per-request step totals: what each request spent in each kind of call, and how many calls.
import { describe, expect, test } from "bun:test";
import { stepsField, timedStep, withSteps } from "./steps.ts";

describe("request steps", () => {
  test("adds up each step's time and calls within one request", async () => {
    let clock = 0;
    const now = () => clock;
    const field = await withSteps(async () => {
      await timedStep("pds", async () => (clock += 10), now);
      await timedStep("pds", async () => (clock += 5), now);
      await timedStep("oauth-lock", async () => (clock += 3), now).catch(() => undefined);
      return stepsField();
    });
    expect(field).toBe("pds=15,pds-n=2,oauth-lock=3,oauth-lock-n=1");
  });

  test("a step that throws is kept", async () => {
    const field = await withSteps(async () => {
      await timedStep("pds", async () => Promise.reject(new Error("down"))).catch(() => undefined);
      return stepsField();
    });
    expect(field).toMatch(/^pds=\d+,pds-n=1$/);
  });

  test("outside a request nothing is kept", async () => {
    expect(await timedStep("pds", async () => 1)).toBe(1);
    expect(stepsField()).toBeUndefined();
  });

  test("requests keep their own steps", async () => {
    const one = withSteps(async () => {
      await timedStep("pds", async () => undefined);
      return stepsField();
    });
    const two = withSteps(async () => stepsField());
    expect(await one).toMatch(/^pds=\d+,pds-n=1$/);
    expect(await two).toBeUndefined();
  });
});
