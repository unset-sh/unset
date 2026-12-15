import { expect, test } from "bun:test";
import { Elysia } from "elysia";
import type { Database } from "./create.ts";
import { postgres } from "./plugin.ts";

test("a route sees the readiness probe, never a pool that holds the password", async () => {
  const leaky = { options: { password: "database-password-for-test" } };
  const database = { pool: leaky, lockPool: leaky, ready: () => Promise.resolve(true) } as unknown as Database;
  const app = new Elysia().use(postgres(database)).get("/", ({ db }) => JSON.stringify(Object.keys(db)));
  expect(await (await app.handle(new Request("http://api/"))).text()).toBe(JSON.stringify(["ready"]));
});
