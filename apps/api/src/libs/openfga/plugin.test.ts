import { expect, test } from "bun:test";
import { Elysia } from "elysia";
import type { Authz } from "./create.ts";
import { openfga } from "./plugin.ts";

const first = { tag: "first" } as unknown as Authz;
const second = { tag: "second" } as unknown as Authz;
const seed = { url: "http://openfga:8080", storeId: "store", modelId: "model-a" };
const which = (authz: Authz) => (authz as unknown as { tag: string }).tag;
const read = async (app: { handle(request: Request): Response | Promise<Response> }) =>
  (await app.handle(new Request("http://api/"))).text();

test("a route reads the authorizer the plugin decorates", async () => {
  expect(await read(new Elysia().use(openfga(first, seed)).get("/", ({ openfga: authz }) => which(authz)))).toBe(
    "first",
  );
});

test("the same seed registers once and a different model registers again", async () => {
  const same = new Elysia()
    .use(openfga(first, seed))
    .use(openfga(second, seed))
    .get("/", ({ openfga: authz }) => which(authz));
  expect(await read(same)).toBe("first");
  const other = new Elysia()
    .use(openfga(first, seed))
    .use(openfga(second, { ...seed, modelId: "model-b" }))
    .get("/", ({ openfga: authz }) => which(authz));
  expect(await read(other)).toBe("second");
});
