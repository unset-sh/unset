import { expect, test } from "bun:test";
import { Elysia } from "elysia";
import type { AuthDatabase } from "./database.ts";
import { authDatabase } from "./plugin.ts";

test("a route sees the readiness probe, never the pool that holds the backend_auth password", async () => {
  const database = {
    db: { $client: { options: { password: "auth-password-for-test" } } },
    ready: () => Promise.resolve(true),
    close: () => Promise.resolve(),
  } as unknown as AuthDatabase;
  const app = new Elysia()
    .use(authDatabase(database))
    .get("/", ({ authDatabase: seen }) => JSON.stringify(Object.keys(seen)));
  expect(await (await app.handle(new Request("http://api/"))).text()).toBe(JSON.stringify(["ready"]));
});
