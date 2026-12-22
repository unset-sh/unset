// What the Valkey stores do while Valkey is down, silent or back again: a real Valkey behind a TCP relay that the test
// cuts, mutes and restores. Fails, never skips, without one (VALKEY_URL, VALKEY_PASSWORD).
import { afterEach, expect, test } from "bun:test";
import { connect, createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { parseDid, type Did } from "../../domains/identity/index.ts";
import { clientOf } from "./client.ts";
import { createDailyCounts } from "./daily-counts.ts";
import { createPluginEvents } from "./plugin-events.ts";

const url = process.env.VALKEY_URL;
const password = process.env.VALKEY_PASSWORD;
if (!url || !password) throw new Error("outage.test.ts needs a Valkey: set VALKEY_URL and VALKEY_PASSWORD");
const target = new URL(url);

const TIMEOUT_MS = 300;
/** Well past the timeout for a loaded machine, and far below the minutes a queued command could wait. */
const SOON_MS = 2_000;
/** How long after an outage a store may still fail: the client asks a Valkey it cannot reach only every few seconds. */
const BACK_MS = 6_000;
/** Longer than Bun's own client keeps retrying (about 30 s), after which it never connects again by itself. */
const LONG_OUTAGE_MS = 40_000;

/**
 * `open` passes everything on, first what `mute` held; `mute` accepts and holds what it is sent, as a stalled network
 * does; `deaf` passes requests on and keeps the answers back.
 */
type Mode = "open" | "mute" | "deaf";

const relays: Relay[] = [];
afterEach(async () => {
  for (const relay of relays.splice(0)) await relay.down();
});

class Relay {
  #mode: Mode = "open";
  #held: (() => void)[] = [];
  #server: Server | undefined;
  #port = 0;
  readonly #sockets = new Set<Socket>();
  /** Connections accepted so far. */
  connections = 0;

  static async start(): Promise<Relay> {
    const relay = new Relay();
    await relay.up();
    relays.push(relay);
    return relay;
  }

  set mode(mode: Mode) {
    this.#mode = mode;
    if (mode === "open") for (const pass of this.#held.splice(0)) pass();
  }

  get options() {
    return { url: `redis://127.0.0.1:${this.#port}`, password: password as string, timeoutMs: TIMEOUT_MS };
  }

  async up(): Promise<void> {
    const server = createServer((client) => {
      this.connections += 1;
      const valkey = connect(Number(target.port || 6379), target.hostname);
      for (const [socket, other] of [
        [client, valkey],
        [valkey, client],
      ] as const) {
        this.#sockets.add(socket);
        socket.on("error", () => other.destroy());
        socket.on("close", () => {
          this.#sockets.delete(socket);
          other.destroy();
        });
      }
      client.on("data", (bytes) => {
        const pass = () => !valkey.destroyed && valkey.write(bytes);
        if (this.#mode === "mute") this.#held.push(pass);
        else pass();
      });
      valkey.on("data", (bytes) => this.#mode === "open" && client.write(bytes));
    });
    await new Promise<void>((done) => server.listen(this.#port, "127.0.0.1", done));
    this.#port = (server.address() as AddressInfo).port;
    this.#server = server;
  }

  async down(): Promise<void> {
    const closed = new Promise<void>((done) =>
      this.#server === undefined ? done() : this.#server.close(() => done()),
    );
    this.#server = undefined;
    for (const socket of this.#sockets) socket.destroy();
    await closed;
  }
}

const member = () => `did:plc:${crypto.randomUUID()}` as Did;
const direct = createDailyCounts({ url, password, timeoutMs: 2_000 });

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
  const relay = await Relay.start();
  const counts = createDailyCounts(relay.options);
  const alice = member();
  expect(await counts.spend(alice, "friend", 10)).toBe(true);
  await relay.down();
  expect(await failsAfter(counts.spend(alice, "friend", 10))).toBeLessThan(SOON_MS);
  expect(await failsAfter(counts.spend(alice, "friend", 10))).toBeLessThan(SOON_MS);
  await relay.up();
  expect(await worksAgain(() => counts.spend(alice, "friend", 10))).toBe(true);
  expect(await direct.used(alice, "friend")).toBe(2);
});

test(
  "stores work again after an outage longer than Bun's client retries, also one that never connected before",
  async () => {
    const relay = await Relay.start();
    const [used, fresh] = [createDailyCounts(relay.options), createDailyCounts(relay.options)];
    const [alice, bob] = [member(), member()];
    expect(await used.spend(alice, "friend", 10)).toBe(true);
    await relay.down();
    const back = performance.now() + LONG_OUTAGE_MS;
    while (performance.now() < back) {
      expect(await failsAfter(used.spend(alice, "friend", 10))).toBeLessThan(SOON_MS);
      expect(await failsAfter(fresh.spend(bob, "friend", 10))).toBeLessThan(SOON_MS);
      await Bun.sleep(500);
    }
    await relay.up();
    expect(await worksAgain(() => used.spend(alice, "friend", 10))).toBe(true);
    expect(await worksAgain(() => fresh.spend(bob, "friend", 10))).toBe(true);
    expect(await direct.used(alice, "friend")).toBe(2);
    expect(await direct.used(bob, "friend")).toBe(1);
  },
  LONG_OUTAGE_MS + 20_000,
);

test("many requests during an outage make few connections, and only the ones that try wait", async () => {
  const relay = await Relay.start();
  relay.mode = "mute";
  const counts = createDailyCounts(relay.options);
  const alice = member();
  await failsAfter(counts.spend(alice, "friend", 10));
  const from = performance.now();
  await Promise.all(Array.from({ length: 50 }, () => failsAfter(counts.spend(alice, "friend", 10))));
  expect(performance.now() - from).toBeLessThan(TIMEOUT_MS);
  expect(relay.connections).toBe(1);
  relay.mode = "open";
  expect(await worksAgain(() => counts.spend(alice, "friend", 10))).toBe(true);
  expect(relay.connections).toBe(2);
});

test("a spend fails soon while Valkey is silent, never lands later, and works once it answers", async () => {
  const relay = await Relay.start();
  const counts = createDailyCounts(relay.options);
  const alice = member();
  expect(await counts.spend(alice, "friend", 10)).toBe(true);
  relay.mode = "mute";
  expect(await failsAfter(counts.spend(alice, "friend", 10))).toBeLessThan(SOON_MS);
  expect(await failsAfter(counts.spend(alice, "friend", 10))).toBeLessThan(SOON_MS);
  relay.mode = "open";
  expect(await worksAgain(() => counts.spend(alice, "friend", 10))).toBe(true);
  expect(await direct.used(alice, "friend")).toBe(2);
});

test("a spend Valkey took without answering is counted once, not sent again", async () => {
  const relay = await Relay.start();
  const counts = createDailyCounts(relay.options);
  const alice = member();
  expect(await counts.spend(alice, "friend", 10)).toBe(true);
  relay.mode = "deaf";
  await failsAfter(counts.spend(alice, "friend", 10));
  relay.mode = "open";
  expect(await counts.used(alice, "friend")).toBe(2);
});

test("a worker's wait for an event may outlast the timeout, and still ends soon when Valkey goes silent", async () => {
  const relay = await Relay.start();
  const stream = `plugin-events-test-${crypto.randomUUID()}`;
  const worker = createPluginEvents(relay.options, { stream });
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
