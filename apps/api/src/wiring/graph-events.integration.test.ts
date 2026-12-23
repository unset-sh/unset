// What one member does to another, delivered again or taken back late: the real graph over the real inbox, with the
// members' data servers in memory.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createNotificationStore } from "../libs/postgres/notification-store.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { signUp } from "../libs/postgres/test-account.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { createGraph, type GraphPorts } from "../modules/graph/graph.ts";
import { A, B, world } from "../modules/graph/test-world.ts";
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

  /** The graph over the real inbox of `B`, with everything it sent there, to send again. */
  async function sending() {
    const [userId = ""] = await signUp((text) => postgres.sql(database, text), B, A);
    const store = createNotificationStore(backend);
    const notices = graphNotices({
      log: createLogger({ service: "api", commit: "test", env: "test", write: () => {} }),
      memberUser: async (did) => (did === B ? userId : null),
      identity: { handleOf: async () => ({ status: "unavailable" }) },
      settings: { wants: async () => true },
      store,
    });
    const [sent, taken]: [Sent[], Taken[]] = [[], []];
    const { ports } = world();
    let lost = false;
    const graph = createGraph({
      ...ports,
      tell: async (...what) => {
        sent.push(what);
        await notices.tell(...what);
      },
      untell: async (...what) => {
        taken.push(what);
        if (!lost) await notices.untell(...what);
      },
    });
    const inbox = async () =>
      ((await backend`SELECT reason FROM app.notification WHERE user_id = ${userId}`) as { reason: string }[]).map(
        ({ reason }) => reason,
      );
    return {
      graph,
      inbox,
      dismiss: () => backend`DELETE FROM app.notification WHERE user_id = ${userId}`,
      loseWithdrawals: (on: boolean) => (lost = on),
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

/** A follow is answered before its notice is sent. */
async function settledFor(inbox: () => Promise<readonly string[]>, count: number) {
  for (let tries = 0; tries < 400 && (await inbox()).length < count; tries += 1) await Bun.sleep(5);
}
