// What the Valkey stores do while Valkey is down, silent or back again: a real Valkey behind a TCP relay that the test
// cuts, mutes and restores. Fails, never skips, without one (VALKEY_URL, VALKEY_PASSWORD).
import { afterEach, expect, test } from "bun:test";
import { Secret } from "@unset-sh/server-kit";
import { parseDid, type Did } from "../../domains/identity/index.ts";
import { createAgentBudget } from "./agent-budget.ts";
import { clientOf } from "./client.ts";
import { createDailyCounts, utcDay } from "./daily-counts.ts";
import { createValkeys } from "./create.ts";
import { createCheckVerdicts, createDraftStore } from "./image-drafts.ts";
import { createPluginEvents } from "./plugin-events.ts";
import { createNoticeLimit } from "./plugin-notices.ts";
import { reportOnce } from "./report-once.ts";
import { Relay } from "./test-relay.ts";

const url = process.env.VALKEY_URL;
const password = process.env.VALKEY_PASSWORD;
if (!url || !password) throw new Error("outage.test.ts needs a Valkey: set VALKEY_URL and VALKEY_PASSWORD");
const target = new URL(url);

const TIMEOUT_MS = 300;
/** Well past the timeout for a loaded machine, and far below the minutes a queued command could wait. */
const SOON_MS = 2_000;
const signedIn = () => Promise.resolve(true);
/** How long after an outage a store may still fail: the client asks a Valkey it cannot reach only every few seconds. */
const BACK_MS = 6_000;
/** Longer than Bun's own client keeps retrying (about 30 s), after which it never connects again by itself. */
const LONG_OUTAGE_MS = 40_000;

const relays: Relay[] = [];
afterEach(async () => {
  for (const relay of relays.splice(0)) await relay.down();
});

async function startRelay(): Promise<Relay> {
  const relay = new Relay(target.href);
  await relay.up();
  relays.push(relay);
  return relay;
}

const optionsOf = (relay: Relay) => ({ url: relay.url, password, timeoutMs: TIMEOUT_MS });

const member = () => `did:plc:${crypto.randomUUID()}` as Did;
const now = new Date();
const direct = createDailyCounts(clientOf({ url, password, timeoutMs: 2_000 }));

/** Runs `work`, which must fail, and answers how long that took. */
async function failsAfter(work: Promise<unknown>): Promise<number> {
  const from = performance.now();
  await expect(work).rejects.toThrow();
  return performance.now() - from;
}

/** Asks again until `work` succeeds, as members' next requests do; fails when that takes longer than `BACK_MS`. */
async function worksAgain<T>(work: () => Promise<T>): Promise<T> {
  const until = performance.now() + BACK_MS;
  for (;;) {
    try {
      return await work();
    } catch (error) {
      if (performance.now() > until) throw error;
      await Bun.sleep(100);
    }
  }
}

test("a spend fails soon while Valkey is down, never lands later, and works once it is back", async () => {
  const relay = await startRelay();
  const counts = createDailyCounts(clientOf(optionsOf(relay)));
  const alice = member();
  expect(await counts.spend(alice, "friend", 10, now)).toBe(true);
  await relay.down();
  expect(await failsAfter(counts.spend(alice, "friend", 10, now))).toBeLessThan(SOON_MS);
  expect(await failsAfter(counts.spend(alice, "friend", 10, now))).toBeLessThan(SOON_MS);
  await relay.up();
  expect(await worksAgain(() => counts.spend(alice, "friend", 10, now))).toBe(true);
  expect(await direct.used(alice, "friend", now)).toBe(2);
});

test("no limit counts for free while Valkey is away or silent, a report still goes, and each counts again after", async () => {
  const relay = await startRelay();
  const client = clientOf(optionsOf(relay));
  const [alice, sent] = [member(), [] as string[]];
  const image = { webp: new Uint8Array([1, 2, 3]), width: 1, height: 1 };
  const [budget, notices] = [createAgentBudget(client, 1), createNoticeLimit(client, 1)];
  const drafts = createDraftStore({ cache: client, queue: client });
  const report = reportOnce(client, async (did) => (sent.push(did), { ok: true }), 60_000);
  const limited = [
    () => budget(alice, "agent"),
    () => notices(alice, "Notes"),
    () => drafts.put(alice, image, signedIn),
  ];
  const outage = async () => {
    for (const ask of limited) expect(await failsAfter(ask())).toBeLessThan(SOON_MS);
    expect(await report(alice, { kind: "account", did: alice }, "spam", "")).toEqual({ ok: true });
  };
  await relay.down();
  await outage();
  await relay.up();
  await worksAgain(() => client.ping());
  relay.mode = "mute";
  await outage();
  relay.mode = "open";
  expect(sent).toEqual([alice, alice]);
  await worksAgain(() => client.ping());
  // Nothing from the outage was counted late: each still has its whole limit.
  expect(await budget(alice, "agent")).toEqual({ ok: true });
  expect((await budget(alice, "agent")).ok).toBe(false);
  expect(await notices(alice, "Notes")).toBe(true);
  expect(await notices(alice, "Notes")).toBe(false);
  expect((await drafts.put(alice, image, signedIn)).ok).toBe(true);
}, 30_000);

/** The API's cache and queue as two servers, each behind a relay of its own, with the stores that use them. */
async function twoServers() {
  const [cacheRelay, queueRelay] = [await startRelay(), await startRelay()];
  const { cache, queue, ready, queueAway } = createValkeys({
    VALKEY_URL: cacheRelay.url,
    VALKEY_PASSWORD: new Secret(password as string),
    VALKEY_QUEUE_URL: queueRelay.url,
    VALKEY_QUEUE_USER: "default",
    VALKEY_QUEUE_PASSWORD: new Secret(password as string),
    VALKEY_TIMEOUT_MS: TIMEOUT_MS,
    VALKEY_TLS_CA: undefined,
  });
  if (cache === undefined || queue === undefined) throw new Error("both servers are configured");
  const sent: string[] = [];
  return {
    cacheRelay,
    queueRelay,
    cache,
    queue,
    ready,
    queueAway,
    sent,
    drafts: createDraftStore({ cache, queue }),
    verdicts: createCheckVerdicts(cache),
    counts: createDailyCounts(queue),
    budget: createAgentBudget(queue, 1),
    notices: createNoticeLimit(queue, 1),
    report: reportOnce(queue, async (did) => (sent.push(did), { ok: true }), 60_000),
  };
}

/** Both ways a server goes away: its connections refused, and its connections silent. */
const OUTAGES = [
  ["down", (relay: Relay) => relay.down(), (relay: Relay) => relay.up()],
  ["silent", async (relay: Relay) => void (relay.mode = "mute"), async (relay: Relay) => void (relay.mode = "open")],
] as const;
const IMAGE = { webp: new Uint8Array([1, 2, 3]), width: 1, height: 1 };

test.each(OUTAGES)(
  "with only the cache %s, limits count and the API is ready; only what it keeps fails",
  async (_, takeAway, bringBack) => {
    const api = await twoServers();
    const [alice, hash] = [member(), crypto.randomUUID()];
    const kept = await api.drafts.put(alice, IMAGE, signedIn);
    if (!kept.ok) throw new Error("the first draft is kept");
    await takeAway(api.cacheRelay);
    expect(await failsAfter(api.drafts.put(alice, IMAGE, signedIn))).toBeLessThan(SOON_MS);
    expect(await failsAfter(api.drafts.take(alice, kept.id))).toBeLessThan(SOON_MS);
    expect(await failsAfter(api.verdicts.get(hash))).toBeLessThan(SOON_MS);
    expect(await api.ready()).toBe(true);
    expect(await api.counts.spend(alice, "friend", 1, now)).toBe(true);
    expect(await api.counts.spend(alice, "friend", 1, now)).toBe(false);
    expect(await api.budget(alice, "agent")).toEqual({ ok: true });
    expect((await api.budget(alice, "agent")).ok).toBe(false);
    expect([await api.notices(alice, "Notes"), await api.notices(alice, "Notes")]).toEqual([true, false]);
    await bringBack(api.cacheRelay);
    await worksAgain(() => api.cache.ping());
    // The draft whose file could not be written used one of the day's: the count is taken before the file.
    expect((await api.drafts.put(alice, IMAGE, signedIn)).ok).toBe(true);
    expect(await api.queue.get(`image-drafts-day:${alice}:${utcDay(new Date())}`)).toBe("3");
  },
);

test.each(OUTAGES)(
  "with only the queue %s, no limit counts for free and the API stays ready, showing it; what the cache keeps still reads",
  async (_, takeAway, bringBack) => {
    const api = await twoServers();
    const [alice, hash] = [member(), crypto.randomUUID()];
    const kept = await api.drafts.put(alice, IMAGE, signedIn);
    if (!kept.ok) throw new Error("the first draft is kept");
    await api.verdicts.set(hash, "clear");
    expect([await api.ready(), await api.queueAway()]).toEqual([true, false]);
    await takeAway(api.queueRelay);
    const written = api.cacheRelay.sent.length;
    expect(await failsAfter(api.drafts.put(alice, IMAGE, signedIn))).toBeLessThan(SOON_MS);
    // Nothing is stored that was not counted first.
    expect(api.cacheRelay.sent.length).toBe(written);
    expect(await failsAfter(api.counts.spend(alice, "friend", 1, now))).toBeLessThan(SOON_MS);
    expect(await failsAfter(api.budget(alice, "agent"))).toBeLessThan(SOON_MS);
    expect(await failsAfter(api.notices(alice, "Notes"))).toBeLessThan(SOON_MS);
    expect(await api.report(alice, { kind: "account", did: alice }, "spam", "")).toEqual({ ok: true });
    expect(api.sent).toEqual([alice]);
    expect([await api.ready(), await api.queueAway()]).toEqual([true, true]);
    expect((await api.drafts.take(alice, kept.id))?.webp).toEqual(IMAGE.webp);
    expect(await api.verdicts.get(hash)).toBe("clear");
    await bringBack(api.queueRelay);
    await worksAgain(() => api.queue.ping());
    expect([await api.ready(), await api.queueAway()]).toEqual([true, false]);
    // Nothing from the outage was counted late: each still has its whole limit.
    expect(await api.counts.spend(alice, "friend", 1, now)).toBe(true);
    expect(await api.budget(alice, "agent")).toEqual({ ok: true });
    expect(await api.notices(alice, "Notes")).toBe(true);
  },
);

test(
  "stores work again after an outage longer than Bun's client retries, also one that never connected before",
  async () => {
    const relay = await startRelay();
    const [used, fresh] = [
      createDailyCounts(clientOf(optionsOf(relay))),
      createDailyCounts(clientOf(optionsOf(relay))),
    ];
    const [alice, bob] = [member(), member()];
    expect(await used.spend(alice, "friend", 10, now)).toBe(true);
    await relay.down();
    const back = performance.now() + LONG_OUTAGE_MS;
    while (performance.now() < back) {
      expect(await failsAfter(used.spend(alice, "friend", 10, now))).toBeLessThan(SOON_MS);
      expect(await failsAfter(fresh.spend(bob, "friend", 10, now))).toBeLessThan(SOON_MS);
      await Bun.sleep(500);
    }
    await relay.up();
    expect(await worksAgain(() => used.spend(alice, "friend", 10, now))).toBe(true);
    expect(await worksAgain(() => fresh.spend(bob, "friend", 10, now))).toBe(true);
    expect(await direct.used(alice, "friend", now)).toBe(2);
    expect(await direct.used(bob, "friend", now)).toBe(1);
  },
  LONG_OUTAGE_MS + 20_000,
);

test("many requests during an outage make few connections, and only the ones that try wait", async () => {
  const relay = await startRelay();
  relay.mode = "mute";
  const counts = createDailyCounts(clientOf(optionsOf(relay)));
  const alice = member();
  await failsAfter(counts.spend(alice, "friend", 10, now));
  const from = performance.now();
  await Promise.all(Array.from({ length: 50 }, () => failsAfter(counts.spend(alice, "friend", 10, now))));
  expect(performance.now() - from).toBeLessThan(TIMEOUT_MS);
  expect(relay.connections).toBe(1);
  relay.mode = "open";
  expect(await worksAgain(() => counts.spend(alice, "friend", 10, now))).toBe(true);
  expect(relay.connections).toBe(2);
});

test("a spend fails soon while Valkey is silent, never lands later, and works once it answers", async () => {
  const relay = await startRelay();
  const counts = createDailyCounts(clientOf(optionsOf(relay)));
  const alice = member();
  expect(await counts.spend(alice, "friend", 10, now)).toBe(true);
  relay.mode = "mute";
  expect(await failsAfter(counts.spend(alice, "friend", 10, now))).toBeLessThan(SOON_MS);
  expect(await failsAfter(counts.spend(alice, "friend", 10, now))).toBeLessThan(SOON_MS);
  relay.mode = "open";
  expect(await worksAgain(() => counts.spend(alice, "friend", 10, now))).toBe(true);
  expect(await direct.used(alice, "friend", now)).toBe(2);
});

test("a spend Valkey took without answering is counted once, not sent again", async () => {
  const relay = await startRelay();
  const counts = createDailyCounts(clientOf(optionsOf(relay)));
  const alice = member();
  expect(await counts.spend(alice, "friend", 10, now)).toBe(true);
  relay.mode = "deaf";
  await failsAfter(counts.spend(alice, "friend", 10, now));
  relay.mode = "open";
  expect(await counts.used(alice, "friend", now)).toBe(2);
});

test("a worker's wait for an event may outlast the timeout, and still ends soon when Valkey goes silent", async () => {
  const relay = await startRelay();
  const stream = `plugin-events-test-${crypto.randomUUID()}`;
  const worker = createPluginEvents(optionsOf(relay), { stream });
  const api = createPluginEvents({ url, password, timeoutMs: 2_000 }, { stream });
  expect(await worker.take("one", 1, TIMEOUT_MS * 2, 60_000)).toEqual([]);
  const waiting = worker.take("one", 1, 10_000, 60_000);
  await Bun.sleep(TIMEOUT_MS * 2);
  const did = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
  const input = { at: "2026-12-08T01:00:00.000Z" };
  await api.publish({ did, plugin: "p", event: "sh.unset.plugin.event.hourly", input }, crypto.randomUUID(), 1_000);
  const taken = await waiting;
  expect(taken.map((t) => t.plugin)).toEqual(["p"]);
  for (const t of taken) await worker.finish(t.id);
  relay.mode = "mute";
  expect(await failsAfter(worker.take("one", 1, TIMEOUT_MS, 60_000))).toBeLessThan(SOON_MS);
  const valkey = clientOf({ url, password, timeoutMs: 2_000 });
  await valkey.send("DEL", [stream]);
  valkey.close();
});

/**
 * Fifty rounds of reads, spends and single-use tokens at once on one connection, each answered with its own name.
 * `disturb` may break the connection while a round is under way; the next command after it connects anew.
 */
async function namedAnswers(relay: Relay, disturb: (round: number) => void) {
  const client = clientOf(optionsOf(relay));
  const run = crypto.randomUUID();
  const seen = { right: 0, wrong: [] as string[], failed: 0, twice: 0, spentTwice: 0 };
  const valkey = clientOf({ url: target.href, password: password as string, timeoutMs: 2_000 });
  const spend = 'redis.call("INCR", KEYS[1]) redis.call("PEXPIRE", KEYS[1], 60000) return ARGV[1]';
  const burn = 'if redis.call("SET", KEYS[1], "1", "NX", "PX", 60000) then return ARGV[1] end return "used"';
  const used = new Set<string>();
  const ask = async (name: string, answer: Promise<unknown>) => {
    const got = await answer.catch(() => null);
    if (got === null) seen.failed += 1;
    else if (got === name) seen.right += 1;
    else seen.wrong.push(`${name} got ${JSON.stringify(got)}`);
    if (got !== name || !name.startsWith("burn")) return;
    if (used.has(name)) seen.twice += 1;
    used.add(name);
  };
  for (let round = 0; round < 50; round += 1) {
    const names = Array.from({ length: 10 }, (_, i) => `${round}-${i}`);
    await Promise.all(names.map((n) => valkey.set(`${run}:read-${n}`, `read-${n}`, "EX", 60)));
    await worksAgain(() => client.ping());
    disturb(round);
    await Promise.all(
      names.flatMap((n) => [
        ask(`read-${n}`, client.get(`${run}:read-${n}`)),
        ask(`spend-${n}`, client.send("EVAL", [spend, "1", `${run}:spend-${n}`, `spend-${n}`])),
        ask(`burn-${n}`, client.send("EVAL", [burn, "1", `${run}:burn-${n}`, `burn-${n}`])),
      ]),
    );
    for (const n of names) if (Number(await valkey.get(`${run}:spend-${n}`)) > 1) seen.spentTwice += 1;
  }
  client.close();
  valkey.close();
  return seen;
}

test("every answer belongs to its own command, across timeouts, cuts and reconnects", async () => {
  const relay = await startRelay();
  const seen = await namedAnswers(relay, (round) => {
    const fault = round % 2 === 0 ? "none" : ((["late", "mute", "deaf", "cut"] as const)[(round >> 1) % 4] ?? "none");
    if (fault === "none") return;
    if (fault === "cut") return void setTimeout(() => relay.cut(), round % 3);
    relay.mode = fault;
    // Held bytes go on just after the timeout, while the next connection opens; dropped answers never do.
    setTimeout(() => (relay.mode = "open"), TIMEOUT_MS + (fault === "deaf" ? -50 : 50));
  });
  expect(seen.wrong).toEqual([]);
  expect(seen).toMatchObject({ twice: 0, spentTwice: 0 });
  expect(seen.right).toBeGreaterThan(700);
  expect(seen.failed).toBeGreaterThan(300);
}, 60_000);

test("the check above notices an answer that went to the wrong command", async () => {
  const relay = await startRelay();
  const seen = await namedAnswers(relay, (round) => {
    if (round === 1) relay.planted = "$5\r\nstray\r\n";
  });
  expect(seen.wrong.length).toBeGreaterThan(10);
}, 30_000);
