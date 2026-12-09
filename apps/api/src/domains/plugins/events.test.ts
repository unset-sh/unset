import { expect, test } from "bun:test";
import { type Did, parseDid } from "../identity/index.ts";
import { type EventQueue, hourlyDue, type PluginEvent, scheduleHourly } from "./events.ts";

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

test("scheduleHourly queues each due installation once an hour, across pages and repeated turns", async () => {
  const did = (n: number) => parseDid(`did:plc:${String.fromCharCode(97 + n).repeat(24)}`) as Did;
  const rows = Array.from({ length: 450 }, (_, i) => ({ did: did(i % 26), plugin: `p-${i}` }));
  const keys = new Set<string>();
  const queued: PluginEvent[] = [];
  const queue: Pick<EventQueue, "publish"> = {
    async publish(event, key) {
      if (keys.has(key)) return false;
      keys.add(key);
      queued.push(event);
      return true;
    },
  };
  const now = Date.parse("2026-12-08T01:59:59.000Z");
  const installations = {
    granting: async (_op: string, after: { did: Did; plugin: string } | undefined, limit: number) => {
      const from =
        after === undefined ? 0 : rows.findIndex((r) => r.did === after.did && r.plugin === after.plugin) + 1;
      return rows.slice(from, from + limit);
    },
  };
  const due = rows.filter((r) => hourlyDue(r.did, r.plugin, now) !== null).length;
  expect(await scheduleHourly({ installations, queue, now: () => now })).toBe(due);
  expect(await scheduleHourly({ installations, queue, now: () => now })).toBe(0);
  expect(queued).toHaveLength(due);
  expect(queued[0]?.input).toEqual({ $type: "sh.unset.plugin.event.hourly", at: "2026-12-08T01:00:00.000Z" });
});
