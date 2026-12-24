import { expect, test } from "bun:test";
import { parseDid, type Did } from "../identity/index.ts";
import { createWaitingHosts, SOON_MS } from "./waiting-hosts.ts";

const HOUR = 3_600_000;
/** A DID for each number: its bits, as two of the letters a `did:plc` may hold. */
const didOf = (n: number) => {
  const did = parseDid(`did:plc:${n.toString(2).padStart(24, "0").replaceAll("0", "a").replaceAll("1", "b")}`);
  if (did === null) throw new Error("not a DID");
  return did;
};

/** `many` members who wait an hour, on the host `hostOf` names, and when each is visited. */
function waitingOn(many: number, hostOf: (n: number) => string | null = () => "one.test") {
  let at = 0;
  const due = new Map<Did, number>();
  const hosts = new Map<Did, string | null>();
  for (let n = 0; n < many; n += 1) {
    due.set(didOf(n), HOUR);
    hosts.set(didOf(n), hostOf(n));
  }
  const made = createWaitingHosts({
    sooner: async (did, delayMs) => void due.set(did, Math.min(due.get(did) ?? HOUR, at + delayMs)),
    waiting: async () => [...due.keys()],
    hostOf: async (did) => {
      const host = hosts.get(did);
      if (!host) throw new Error("nobody can say");
      return new URL(`https://${host}`);
    },
    now: () => at,
  });
  return {
    made,
    due,
    everybodyTold: async () => {
      for (const did of due.keys()) await made.told(did);
    },
    setTime: (now: number) => void (at = now),
    /** The most visits brought forward into any one minute. */
    most: () => {
      const minutes = new Map<number, number>();
      for (const time of due.values())
        if (time < HOUR) minutes.set(Math.floor(time / SOON_MS), (minutes.get(Math.floor(time / SOON_MS)) ?? 0) + 1);
      return Math.max(0, ...minutes.values());
    },
  };
}

test("one member who waits is visited in a minute, and being told again brings no other time", async () => {
  const w = waitingOn(1);
  for (const at of [0, 10_000, 50_000]) {
    w.setTime(at);
    await w.made.told(didOf(0));
    expect(w.due.get(didOf(0))).toBe(SOON_MS);
  }
});

test("200 members of one failing host bring it one visit a minute, however often they are told of", async () => {
  const w = waitingOn(200);
  for (let i = 0; i < 5; i += 1) await w.everybodyTold();
  expect(w.due.size).toBe(200);
  expect(w.most()).toBe(1);
  expect(w.due.get(didOf(0))).toBe(SOON_MS);
  // The first hour's worth; the others' own waits end by then.
  expect([...w.due.values()].filter((time) => time < HOUR)).toHaveLength(59);
});

test("hosts do not wait for one another, but for all whose host nobody can say", async () => {
  const apart = waitingOn(3, (n) => `h${n}.test`);
  await apart.everybodyTold();
  expect([...apart.due.values()]).toEqual([SOON_MS, SOON_MS, SOON_MS]);
  const unknown = waitingOn(3, () => null);
  await unknown.everybodyTold();
  expect(unknown.most()).toBe(1);
});

test("once a visit worked, everyone who waits for that host is visited, and nobody else is", async () => {
  const w = waitingOn(200, (n) => (n < 199 ? "one.test" : "other.test"));
  await w.everybodyTold();
  w.due.set(didOf(199), HOUR);
  w.setTime(90_000);
  await w.made.answered(didOf(0));
  expect(Math.max(...[...w.due.values()].slice(0, 199))).toBeLessThanOrEqual(90_000);
  expect(w.due.get(didOf(199))).toBe(HOUR);
});
