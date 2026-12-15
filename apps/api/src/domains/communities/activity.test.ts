import { describe, expect, test } from "bun:test";
import type { Did } from "../identity/index.ts";
import { activityPage, type ActivityEntry } from "./activity.ts";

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
