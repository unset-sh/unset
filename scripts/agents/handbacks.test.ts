import { describe, expect, test } from "bun:test";
import { entryFrom, parseHandback, summarise, type Entry } from "../handbacks.ts";

describe("parseHandback", () => {
  test("keeps the whole hyphenated role when the reply names two", () => {
    expect(parseHandback("HANDBACK: api-engineer or data-engineer — a migration")?.to).toBe("api-engineer");
  });
  test("reads the role and reason from a handback line", () => {
    expect(parseHandback("HANDBACK: data-engineer — the task changes a table")).toEqual({
      to: "data-engineer",
      reason: "the task changes a table",
    });
  });
  test("accepts a plain hyphen and surrounding whitespace", () => {
    expect(parseHandback("  HANDBACK: api-engineer - it is a route\n")?.to).toBe("api-engineer");
  });
  test("a normal result and a handback mentioned later are not handbacks", () => {
    expect(parseHandback("Done. I changed three files.")).toBeNull();
    expect(parseHandback("Result first.\nHANDBACK: api-engineer — x")).toBeNull();
  });
  test("a long reason is cut", () => {
    expect(parseHandback(`HANDBACK: a — ${"x".repeat(500)}`)?.reason).toHaveLength(200);
  });
});

describe("entryFrom", () => {
  const now = new Date("2026-11-30T12:00:00Z");
  test("logs the agent and whether it handed back, never the message", () => {
    const entry = entryFrom(
      { agent_type: "data-engineer", session_id: "s1", last_assistant_message: "HANDBACK: api-engineer — route" },
      now,
    );
    expect(entry).toEqual({
      at: now.toISOString(),
      session: "s1",
      agent: "data-engineer",
      handback: true,
      to: "api-engineer",
      reason: "route",
    });
    expect(JSON.stringify(entryFrom({ agent_type: "x", last_assistant_message: "secret text" }, now))).not.toContain(
      "secret",
    );
  });
  test("ignores events that are not a finished subagent", () => {
    expect(entryFrom({ session_id: "s" }, now)).toBeNull();
    expect(entryFrom("nope", now)).toBeNull();
  });
});

describe("summarise", () => {
  test("counts runs, handbacks and destinations per agent", () => {
    const e = (agent: string, handback: boolean, to?: string): Entry => ({
      at: "",
      session: "",
      agent,
      handback,
      ...(to ? { to } : {}),
    });
    expect(summarise([e("a", false), e("a", true, "b"), e("a", true, "b"), e("c", false)])).toEqual([
      { agent: "a", runs: 3, handbacks: 2, rate: 0.667, to: { b: 2 } },
      { agent: "c", runs: 1, handbacks: 0, rate: 0, to: {} },
    ]);
  });
});
