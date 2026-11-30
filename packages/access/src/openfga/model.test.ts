// Runs every case in tests.fga.yaml (the format `fga model test` reads) against a real OpenFGA server, so the
// model's tests need no CLI. Each test gets its own store. Fails, never skips, without a server (FGA_URL, FGA_KEY).
import { describe, expect, test } from "bun:test";
import { CredentialsMethod, OpenFgaClient } from "@openfga/sdk";
import { loadModel } from "./model.ts";

type Tuple = { user: string; relation: string; object: string; condition?: { name: string; context?: object } };
type Case = {
  name: string;
  tuples?: Tuple[];
  check?: { user: string; object: string; context?: object; assertions: Record<string, boolean> }[];
  list_objects?: { user: string; type: string; context?: object; assertions: Record<string, string[]> }[];
};
type Suite = { tuples?: Tuple[]; tests: Case[] };

const url = process.env.FGA_URL ?? "http://127.0.0.1:8080";
const credentials = {
  method: CredentialsMethod.ApiToken,
  config: { token: process.env.FGA_KEY ?? "local-only-key" },
} as const;
const suite = Bun.YAML.parse(await Bun.file(new URL("../../tests.fga.yaml", import.meta.url)).text()) as Suite;
const model = await loadModel();

const storeFor = async (tuples: Tuple[]) => {
  const { id: storeId } = await new OpenFgaClient({ apiUrl: url, credentials }).createStore({
    name: `model-${crypto.randomUUID()}`,
  });
  const store = new OpenFgaClient({ apiUrl: url, storeId, credentials });
  const { authorization_model_id } = await store.writeAuthorizationModel(model);
  const client = new OpenFgaClient({ apiUrl: url, storeId, authorizationModelId: authorization_model_id, credentials });
  if (tuples.length > 0) await client.write({ writes: tuples });
  return client;
};

describe("the authorization model (tests.fga.yaml)", () => {
  // `not_expired` needs `current_time` at check time. A caller that forgets it must get a refusal or an error, never
  // an allow (fail closed). Which of the two OpenFGA gives is not asserted: both refuse.
  test("an entitlement checked without the condition's context is never allowed", async () => {
    const client = await storeFor(suite.tuples ?? []);
    const dave = { user: "member:did%3Aplc%3Adave", relation: "can_use", object: "feature:advanced-privacy" };
    const answer = await client.check(dave).then(
      ({ allowed }) => allowed,
      () => false,
    );
    expect(answer).not.toBe(true);
    // With the context the same check is allowed, so the refusal above is the missing context and nothing else.
    expect((await client.check({ ...dave, context: { current_time: "2026-12-01T00:00:00Z" } })).allowed).toBe(true);
  });

  // Leaving the organization is deleting one membership tuple. The role assignment may be cleaned up later (the
  // writes are not atomic), so the grant must stop counting as soon as the membership goes.
  test("a member removed from the organization loses a role's grant at once", async () => {
    const client = await storeFor(suite.tuples ?? []);
    const erin = { user: "member:did%3Aplc%3Aerin", object: "org_document:spec" };
    expect((await client.check({ ...erin, relation: "can_update" })).allowed).toBe(true);
    await client.write({
      deletes: [{ user: erin.user, relation: "member", object: "organization:acme" }],
    });
    expect((await client.check({ ...erin, relation: "editor" })).allowed).toBe(true);
    expect((await client.check({ ...erin, relation: "can_update" })).allowed).toBe(false);
    expect((await client.check({ ...erin, relation: "can_read" })).allowed).toBe(false);
  });

  for (const c of suite.tests) {
    test(c.name, async () => {
      const client = await storeFor([...(suite.tuples ?? []), ...(c.tuples ?? [])]);
      for (const { user, object, context, assertions } of c.check ?? []) {
        for (const [relation, expected] of Object.entries(assertions)) {
          const { allowed } = await client.check({ user, relation, object, ...(context ? { context } : {}) });
          expect({ user, relation, object, allowed }).toEqual({ user, relation, object, allowed: expected });
        }
      }
      for (const { user, type, context, assertions } of c.list_objects ?? []) {
        for (const [relation, expected] of Object.entries(assertions)) {
          const { objects } = await client.listObjects({ user, relation, type, ...(context ? { context } : {}) });
          expect(objects.toSorted()).toEqual(expected.toSorted());
        }
      }
    });
  }
});
