import { expect, test } from "bun:test";
import { type Did, parseDid } from "../identity/index.ts";
import { hourlyDue } from "./events.ts";

const ALICE = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const HOUR = 3_600_000;
const start = Date.parse("2026-12-08T01:00:00.000Z");

test("an installation is due once its own place in the hour has come, and keyed by that hour", () => {
  const minutes = Array.from({ length: 60 }, (_, m) => hourlyDue(ALICE, "notes", start + m * 60_000));
  const first = minutes.findIndex((due) => due !== null);
  expect(first).toBeGreaterThanOrEqual(0);
  expect(minutes.slice(first).every((due) => due?.key === minutes[first]?.key)).toBe(true);
  expect(minutes[first]?.at).toBe("2026-12-08T01:00:00.000Z");
  expect(hourlyDue(ALICE, "notes", start + HOUR + first * 60_000)?.at).toBe("2026-12-08T02:00:00.000Z");
});

test("installations spread over the hour", () => {
  const places = new Set(
    Array.from({ length: 20 }, (_, i) => {
      for (let m = 0; m < 60; m++) if (hourlyDue(ALICE, `plugin-${i}`, start + m * 60_000) !== null) return m;
      return 60;
    }),
  );
  expect(places.size).toBeGreaterThan(5);
});
