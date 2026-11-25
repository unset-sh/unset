// Runs against a real OpenFGA server (FGA_URL, FGA_KEY) and fails, never skips, without one.
// Locally: `docker compose up -d openfga` (compose.yaml at the root).
import { beforeAll, describe, expect, test } from "bun:test";
import { CredentialsMethod, OpenFgaClient } from "@openfga/sdk";
import { loadModel } from "./model.ts";
import type { Authorizer, FactWriter } from "../index.ts";
import { openFgaAuthorizer, openFgaClient, openFgaFactWriter, openFgaReady } from "./index.ts";

const url = process.env.FGA_URL ?? "http://127.0.0.1:8080";
const key = process.env.FGA_KEY ?? "local-only-key";
let access: Authorizer;
let facts: FactWriter;
let ready: () => Promise<boolean>;

beforeAll(async () => {
  const admin = new OpenFgaClient({
    apiUrl: url,
    credentials: { method: CredentialsMethod.ApiToken, config: { token: key } },
  });
  const { id: storeId } = await admin.createStore({ name: `test-${crypto.randomUUID()}` });
  const store = new OpenFgaClient({
    apiUrl: url,
    storeId,
    credentials: { method: CredentialsMethod.ApiToken, config: { token: key } },
  });
  const { authorization_model_id: modelId } = await store.writeAuthorizationModel(await loadModel());
  const client = openFgaClient({ url, storeId, modelId, key, timeoutMs: 2_000 });
  access = openFgaAuthorizer(client);
  facts = openFgaFactWriter(client);
  ready = () => openFgaReady(client);
});

const alice = "did:plc:alice";
const bob = "did:plc:bob";
const me = (did: string) => ({ kind: "member", did }) as const;

describe("may() through OpenFGA", () => {
  test("a member updates only their own profile", async () => {
    await facts.record({ kind: "profile-created", did: alice, isPublic: true });
    expect(await access.may(me(alice), "update", { kind: "profile", id: alice })).toBe("allow");
    expect(await access.may(me(bob), "update", { kind: "profile", id: alice })).toBe("deny");
  });

  test("a public profile is readable by anyone, a private one only by its owner", async () => {
    await facts.record({ kind: "profile-created", did: bob, isPublic: false });
    expect(await access.may({ kind: "anonymous" }, "read", { kind: "profile", id: alice })).toBe("allow");
    expect(await access.may({ kind: "anonymous" }, "read", { kind: "profile", id: bob })).toBe("deny");
    expect(await access.may(me(alice), "read", { kind: "profile", id: bob })).toBe("deny");
    expect(await access.may(me(bob), "read", { kind: "profile", id: bob })).toBe("allow");
  });

  test("recording twice and retracting are idempotent, and a retraction applies at once", async () => {
    await facts.record({ kind: "profile-created", did: alice, isPublic: true });
    await facts.retract({ kind: "profile-created", did: alice, isPublic: true });
    await facts.retract({ kind: "profile-created", did: alice, isPublic: true });
    expect(await access.may(me(alice), "update", { kind: "profile", id: alice })).toBe("deny");
  });

  test("an unreachable server is unavailable, never an allow, and not ready", async () => {
    const client = openFgaClient({
      url: "http://127.0.0.1:9",
      storeId: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
      modelId: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
      key,
      timeoutMs: 2_000,
    });
    expect(await openFgaAuthorizer(client).may(me(alice), "read", { kind: "profile", id: alice })).toBe("unavailable");
    expect(await openFgaReady(client)).toBe(false);
  });

  test("a server that accepts and never answers is unavailable within the timeout", async () => {
    // A listener that takes the connection and says nothing, like a hung server.
    const hung = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
    try {
      const client = openFgaClient({
        url: `http://127.0.0.1:${hung.port}`,
        storeId: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
        modelId: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
        key,
        timeoutMs: 200,
      });
      const begun = performance.now();
      expect(await openFgaAuthorizer(client).may(me(alice), "read", { kind: "profile", id: alice })).toBe(
        "unavailable",
      );
      expect(performance.now() - begun).toBeLessThan(1_000);
      expect(await openFgaReady(client)).toBe(false);
    } finally {
      hung.stop(true);
    }
  });

  test("ready when the store holds the model", async () => {
    expect(await ready()).toBe(true);
  });
});
