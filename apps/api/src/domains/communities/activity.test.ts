import { describe, expect, test } from "bun:test";
import type { Did } from "../identity/index.ts";
import { activityEntries, activityPage, type ActivityEntry } from "./activity.ts";

const joined = (n: number): ActivityEntry => ({
  kind: "joined",
  did: `did:plc:member${n}` as Did,
  at: new Date(Date.UTC(2026, 11, 1, 0, n)).toISOString(),
});

describe("activityPage", () => {
  test("puts the newest first and pages on with the cursor it gives", () => {
    const entries = Array.from({ length: 5 }, (_, n) => joined(n));
    const first = activityPage(entries, undefined, 2);
    expect(first.entries.map((entry) => entry.did as string)).toEqual(["did:plc:member4", "did:plc:member3"]);
    const second = activityPage(entries, first.cursor, 2);
    expect(second.entries.map((entry) => entry.did as string)).toEqual(["did:plc:member2", "did:plc:member1"]);
    const last = activityPage(entries, second.cursor, 2);
    expect(last.entries.map((entry) => entry.did as string)).toEqual(["did:plc:member0"]);
    expect(last.cursor).toBeUndefined();
  });

  test("sets a request beside the joins by when it was made", () => {
    const asked: ActivityEntry = {
      kind: "asked",
      did: "did:plc:asker" as Did,
      at: new Date(Date.UTC(2026, 11, 1, 0, 1, 30)).toISOString(),
      message: "Hi",
    };
    const page = activityPage([joined(0), joined(2), asked]);
    expect(page.entries.map((entry) => entry.kind)).toEqual(["joined", "asked", "joined"]);
  });
});

describe("activityEntries", () => {
  const A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
  const B = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;

  test("names who joined by the member list's handle and keeps each request's message", () => {
    expect(
      activityEntries(
        [{ did: A, createdAt: "2026-12-01T00:00:00.000Z" }],
        [{ did: A, handle: "a.test" }, { did: B }],
        [{ did: B, createdAt: "2026-12-02T01:02:03+01:00", message: "hi" }],
      ),
    ).toEqual([
      { kind: "joined", did: A, at: "2026-12-01T00:00:00.000Z", handle: "a.test" },
      { kind: "asked", did: B, at: "2026-12-02T00:02:03.000Z", message: "hi" },
    ]);
  });

  test("leaves out a request whose time cannot be read", () => {
    expect(activityEntries([], [], [{ did: B, createdAt: "yesterday" }])).toEqual([]);
  });
});
