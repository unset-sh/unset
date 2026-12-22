import { expect, test } from "bun:test";
import { type Did, parseDid } from "../identity/index.ts";
import { type EventQueue, parseOccurrence, type PluginEvent, raiseFor, schedule, scheduledDue } from "./events.ts";
import type { InstallationState } from "./index.ts";

const hourlyDue = (did: Did, plugin: string, now: number) =>
  scheduledDue("sh.unset.plugin.event.hourly", did, plugin, now);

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

test("schedule queues each due installation once an hour, across pages and repeated turns", async () => {
  const did = (n: number) => parseDid(`did:plc:${String.fromCharCode(97 + n).repeat(24)}`) as Did;
  const rows = Array.from({ length: 450 }, (_, i) => ({ did: did(i % 26), plugin: `p-${i}` }));
  const keys = new Set<string>();
  const queued: PluginEvent[] = [];
  const queue: Pick<EventQueue, "publish"> = {
    async publish(event, key) {
      if (keys.has(key)) return 0;
      keys.add(key);
      queued.push(event);
      return queued.length;
    },
  };
  const now = Date.parse("2026-12-08T01:59:59.000Z");
  const installations = {
    granting: async (op: string, after: { did: Did; plugin: string } | undefined, limit: number) => {
      if (op !== "sh.unset.plugin.event.hourly") return [];
      const from =
        after === undefined ? 0 : rows.findIndex((r) => r.did === after.did && r.plugin === after.plugin) + 1;
      return rows.slice(from, from + limit);
    },
  };
  const due = rows.filter((r) => hourlyDue(r.did, r.plugin, now) !== null).length;
  expect(await schedule({ installations, queue, now: () => now })).toBe(due);
  expect(await schedule({ installations, queue, now: () => now })).toBe(0);
  expect(queued).toHaveLength(due);
  expect(queued[0]?.input).toEqual({ $type: "sh.unset.plugin.event.hourly", at: "2026-12-08T01:00:00.000Z" });
});

test("a daily installation is due once its place in the UTC day has come, keyed by that day", () => {
  const day = Date.parse("2026-12-08T00:00:00.000Z");
  const hours = Array.from({ length: 24 }, (_, h) =>
    scheduledDue("sh.unset.plugin.event.daily", ALICE, "notes", day + h * HOUR + HOUR - 1),
  );
  const first = hours.findIndex((due) => due !== null);
  expect(first).toBeGreaterThanOrEqual(0);
  expect(hours.slice(first).every((due) => due?.at === "2026-12-08T00:00:00.000Z")).toBe(true);
  expect(hours[first]?.key).toStartWith("sh.unset.plugin.event.daily:");
});

const PROFILE = "sh.unset.plugin.event.profileChanged";
const AT = "2026-12-08T01:02:03.000Z";

test("an event about a member asks for one run for each enabled installation that holds it", async () => {
  const installed = new Map<string, InstallationState>([
    ["notes", { enabled: true, operations: [PROFILE] }],
    ["off", { enabled: false, operations: [PROFILE] }],
    ["quiet", { enabled: true, operations: ["sh.unset.plugin.notify"] }],
  ]);
  const asked: string[] = [];
  const ports = {
    installations: { list: async () => installed },
    enqueue: async (id: string) => void asked.push(id),
  };
  await raiseFor(ports, ALICE, PROFILE, AT);
  expect(asked.map(parseOccurrence)).toEqual([{ did: ALICE, plugin: "notes", event: PROFILE, at: AT }]);
});

test.each([
  "",
  `${PROFILE}/${AT}/notes`,
  `${PROFILE}/${AT}/notes/${ALICE}/more`,
  `${PROFILE}/${AT}/notes/alice`,
  `${PROFILE}/${AT}/No Notes/${ALICE}`,
  `${PROFILE}/yesterday/notes/${ALICE}`,
  `sh.unset.plugin.notify/${AT}/notes/${ALICE}`,
  `sh.unset.plugin.event.gone/${AT}/notes/${ALICE}`,
])("an id that names no event of a member's is none: %p", (id) => {
  expect(parseOccurrence(id)).toBeNull();
});
