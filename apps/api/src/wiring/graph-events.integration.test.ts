// What one member does to another, delivered again or taken back late: the real graph over the real inbox, with the
// members' data servers in memory.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createNotificationStore } from "../libs/postgres/notification-store.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { signUp } from "../libs/postgres/test-account.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { type GraphPorts } from "../modules/graph/graph.ts";
import { A, B, createGraph, world } from "../modules/graph/test-world.ts";
import { FRIEND } from "../modules/graph/types.ts";
import { createLogger } from "../shared/log/index.ts";
import { graphNotices } from "./graph.ts";

let postgres: TestPostgres;
let database: string;
let backend: Pool;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  backend = await postgres.connectAs(database, "backend");
}, 60_000);
afterAll(() => postgres?.stop());
beforeEach(() => postgres.empty(database));

describe("what one member does to another, delivered again", () => {
  type Sent = Parameters<GraphPorts["tell"]>;
  type Taken = Parameters<NonNullable<GraphPorts["untell"]>>;

  /**
   * The graph over the real inboxes of `A` and `B`, with everything it sent there, to send again. The API's clock is
   * `startsAheadMs` ahead of Postgres's, until `later`.
   */
  async function sending(startsAheadMs = 0) {
    let aheadMs = startsAheadMs;
    const [userId = "", otherId = ""] = await signUp((text) => postgres.sql(database, text), B, A);
    const store = createNotificationStore(backend, () => Date.now() + aheadMs);
    const notices = graphNotices({
      log: createLogger({ service: "api", commit: "test", env: "test", write: () => {} }),
      memberUser: async (did) => (did === B ? userId : otherId),
      identity: { handleOf: async () => ({ status: "unavailable" }) },
      settings: { wants: async () => true },
      store,
    });
    const [sent, taken]: [Sent[], Taken[]] = [[], []];
    const { ports } = world();
    let lost = false;
    /** Runs once, after the graph decided to send a notice and before it arrives. */
    let onTheWay = async (): Promise<unknown> => undefined;
    const graph = createGraph({
      ...ports,
      // The inbox keeps the real time.
      now: () => new Date(Date.now() + aheadMs).toISOString(),
      tell: async (...what) => {
        sent.push(what);
        const first = onTheWay;
        onTheWay = async () => undefined;
        await first();
        await notices.tell(...what);
      },
      untell: async (...what) => {
        taken.push(what);
        if (!lost) await notices.untell(...what);
      },
    });
    const inboxOf = async (id: string) =>
      ((await backend`SELECT reason FROM app.notification WHERE user_id = ${id}`) as { reason: string }[]).map(
        ({ reason }) => reason,
      );
    const inbox = () => inboxOf(userId);
    return {
      graph,
      ports,
      inbox,
      /** `A`'s. */
      othersInbox: () => inboxOf(otherId),
      whileOneIsSent: (run: () => Promise<unknown>) => (onTheWay = run),
      dismiss: () => backend`DELETE FROM app.notification WHERE user_id = ${userId}`,
      loseWithdrawals: (on: boolean) => (lost = on),
      /** `hours` pass: the API's clock goes on, and what is in the inboxes is that much older by Postgres's. */
      later: async (hours: number) => {
        aheadMs += hours * 3_600_000;
        await postgres.sql(
          database,
          `UPDATE app.notification SET created_at = created_at - interval '${hours} hours';
           UPDATE app.notification_event SET handled_at = handled_at - interval '${hours} hours'`,
        );
      },
      again: async () => {
        for (const what of sent) await notices.tell(...what);
      },
      late: async () => {
        for (const what of taken) await notices.untell(...what);
      },
    };
  }

  test("a request stays dismissed when it is sent again, by a retry or by the member asking again", async () => {
    const { graph, inbox, dismiss, again } = await sending();
    await graph.ask(A, B, "friend");
    expect(await inbox()).toEqual(["friend_request"]);
    await dismiss();
    await again();
    await graph.ask(A, B, "friend");
    expect(await inbox()).toEqual([]);
  });

  test("a withdrawal that comes late leaves the next request", async () => {
    const { graph, inbox, loseWithdrawals, late } = await sending();
    await graph.ask(A, B, "friend");
    loseWithdrawals(true);
    await graph.end(A, B, "friend");
    await graph.ask(A, B, "friend");
    await late();
    expect(await inbox()).toEqual(["friend_request"]);
    loseWithdrawals(false);
    await graph.end(A, B, "friend");
    expect(await inbox()).toEqual([]);
  });

  test.each([true, false])("an answer (%p) that comes late takes its own request, and leaves the next", async (yes) => {
    const { graph, inbox, loseWithdrawals, late, again } = await sending();
    await graph.ask(A, B, "friend");
    loseWithdrawals(true);
    await graph.answer(B, A, yes);
    await graph.inbox(A);
    await graph.end(A, B, "friend");
    await graph.ask(A, B, "friend");
    await late();
    expect(await inbox()).toEqual(["friend_request"]);
    loseWithdrawals(false);
    await graph.answer(B, A, false);
    await again();
    expect(await inbox()).toEqual([]);
  });

  test("a block takes every request of theirs", async () => {
    const { graph, inbox, again } = await sending();
    await graph.ask(A, B, "friend");
    await graph.block(B, A);
    await again();
    expect(await inbox()).toEqual([]);
  });

  test.each([
    { who: "the member told", me: B, other: A },
    { who: "the one it is about", me: A, other: B },
  ])("a block by $who takes the follow and the approval too, from both lists", async ({ me, other }) => {
    const { graph, inbox, othersInbox, again } = await sending();
    await graph.ask(B, A, "friend");
    await graph.answer(A, B, true);
    await graph.ask(A, B, "follow");
    await graph.ask(B, A, "follow");
    await settledFor(inbox, 2);
    await settledFor(othersInbox, 1);
    expect((await inbox()).toSorted()).toEqual(["friend_accepted", "new_follower"]);
    expect(await othersInbox()).toEqual(["new_follower"]);
    await graph.block(me, other);
    expect([await inbox(), await othersInbox()]).toEqual([[], []]);
    await again();
    expect([await inbox(), await othersInbox()]).toEqual([[], []]);
  });

  test.each([
    { what: "a follow", me: B, other: A, kind: "follow" },
    { what: "a follow", me: A, other: B, kind: "follow" },
    { what: "a request", me: B, other: A, kind: "friend" },
    { what: "a request", me: A, other: B, kind: "friend" },
  ] as const)("$what on its way while $me blocks is not left there", async ({ me, other, kind }) => {
    const { graph, inbox, whileOneIsSent } = await sending();
    const blocked = Promise.withResolvers<unknown>();
    whileOneIsSent(async () => blocked.resolve(await graph.block(me, other)));
    const asked = graph.ask(A, B, kind);
    expect(await blocked.promise).toMatchObject({ ok: true });
    await asked;
    // It arrives after the block took back what it found, and goes again.
    await gone(
      inbox,
      async () => ((await backend`SELECT 1 FROM app.notification_event WHERE withdrawn`) as unknown[]).length > 0,
    );
  });

  test("an approval on its way while the one told blocks is not left there", async () => {
    const { graph, inbox, whileOneIsSent } = await sending();
    await graph.ask(B, A, "friend");
    whileOneIsSent(() => graph.block(B, A));
    await graph.answer(A, B, true);
    expect(await inbox()).toEqual([]);
  });

  /** By another app: what names it is no id unset can use as a key. */
  const nameless = (createdAt = new Date().toISOString()) => ({
    $type: FRIEND,
    subject: B,
    state: "pending",
    requestId: "a b",
    createdAt,
  });

  test.each([
    ["behind", -2_000],
    ["ahead", 2_000],
  ])(
    "a request without an id is taken back, and the next one is not, by an API whose clock is %s",
    async (_how, by) => {
      const { graph, ports, inbox, loseWithdrawals, late, later } = await sending(by);
      await ports.own.put(A, FRIEND, B, nameless());
      await graph.ask(A, B, "friend");
      await graph.end(A, B, "friend");
      expect(await inbox()).toEqual([]);
      await ports.own.put(A, FRIEND, B, nameless());
      await graph.ask(A, B, "friend");
      loseWithdrawals(true);
      await graph.end(A, B, "friend");
      await later(25);
      await graph.ask(A, B, "friend");
      await late();
      expect(await inbox()).toEqual(["friend_request"]);
    },
  );

  test.each(["withdrawn", "declined"])("a request without an id that is %s late leaves the next one", async (how) => {
    const { graph, ports, inbox, loseWithdrawals, late, later } = await sending();
    const createdAt = new Date().toISOString();
    // By another app: what names it is no id unset can use as a key.
    await ports.own.put(A, FRIEND, B, { $type: FRIEND, subject: B, state: "pending", requestId: "a b", createdAt });
    await graph.ask(A, B, "friend");
    expect(await inbox()).toEqual(["friend_request"]);
    loseWithdrawals(true);
    if (how === "declined") {
      await graph.answer(B, A, false);
      await graph.inbox(A);
    }
    await graph.end(A, B, "friend");
    await later(25);
    await graph.ask(A, B, "friend");
    expect(await inbox()).toEqual(["friend_request", "friend_request"]);
    await late();
    expect(await inbox()).toEqual(["friend_request"]);
    loseWithdrawals(false);
    await graph.end(A, B, "friend");
    expect(await inbox()).toEqual([]);
  });

  test("an approval and a follow stay dismissed, and a new follow is told", async () => {
    const { graph, inbox, dismiss, again } = await sending();
    await graph.ask(B, A, "friend");
    await graph.answer(A, B, true);
    await graph.ask(A, B, "follow");
    await settledFor(inbox, 2);
    expect((await inbox()).toSorted()).toEqual(["friend_accepted", "new_follower"]);
    await dismiss();
    await again();
    expect(await inbox()).toEqual([]);
    await graph.end(A, B, "follow");
    await graph.ask(A, B, "follow");
    await settledFor(inbox, 1);
    expect(await inbox()).toEqual(["new_follower"]);
  });
});

/** Waits until a notice was taken back, and expects none left. */
async function gone(inbox: () => Promise<readonly string[]>, takenBack: () => Promise<boolean>) {
  for (let tries = 0; tries < 400 && !((await takenBack()) && (await inbox()).length === 0); tries += 1)
    await Bun.sleep(5);
  expect(await takenBack()).toBe(true);
  expect(await inbox()).toEqual([]);
}

/** A follow is answered before its notice is sent. */
async function settledFor(inbox: () => Promise<readonly string[]>, count: number) {
  for (let tries = 0; tries < 400 && (await inbox()).length < count; tries += 1) await Bun.sleep(5);
}
