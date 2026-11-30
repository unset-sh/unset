import { describe, expect, test } from "bun:test";
import { parseFallback, renderContext, shouldRoute } from "./core.ts";

const ROLES = ["api-engineer", "data-engineer"];

describe("shouldRoute", () => {
  test("routes a real task", () =>
    expect(shouldRoute("Add a column for the card colour and expose it on the profile API")).toBe(true));
  test("skips short prompts, commands and notifications", () => {
    expect(shouldRoute("ok thanks")).toBe(false);
    expect(shouldRoute("/review the whole pull request please")).toBe(false);
    expect(shouldRoute("<system-reminder>background task finished with result</system-reminder>")).toBe(false);
  });
  test("skips a prompt that holds a secret", () => {
    expect(shouldRoute("Use this token to call the API: ghp_abcdefghijklmnopqrstuvwxyz0123456789")).toBe(false);
    expect(shouldRoute("The login is broken, password: hunter2hunter2 fails on the sign in page")).toBe(false);
  });
});

describe("parseFallback", () => {
  test("reads a valid answer", () =>
    expect(parseFallback('Sure: {"specialists":["api-engineer"],"tier":"sonnet"}', ROLES)).toEqual({
      specialists: ["api-engineer"],
      tier: "sonnet",
    }));
  test("rejects an unknown role, a bad tier and non-JSON", () => {
    expect(parseFallback('{"specialists":["ghost"],"tier":"sonnet"}', ROLES)).toBeNull();
    expect(parseFallback('{"specialists":[],"tier":"huge"}', ROLES)).toBeNull();
    expect(parseFallback("no idea", ROLES)).toBeNull();
  });
});

describe("renderContext", () => {
  test("names the lead, helpers, tier and the handback instruction", () => {
    const text = renderContext({
      source: "jev",
      specialists: ["data-engineer", "api-engineer"],
      tier: "opus",
      roleConf: 0.95,
      tierConf: 0.91,
    });
    expect(text).toContain("lead `data-engineer`");
    expect(text).toContain("helpers `api-engineer`");
    expect(text).toContain("model tier opus");
    expect(text).toContain("HANDBACK");
  });
  test("says so when no specialist is needed", () =>
    expect(
      renderContext({ source: "fallback", specialists: [], tier: "haiku", roleConf: 0.4, tierConf: 0.5 }),
    ).toContain("no specialist needed"));
});
