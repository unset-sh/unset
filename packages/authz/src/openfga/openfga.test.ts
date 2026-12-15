// Runs against a real OpenFGA server (FGA_URL, FGA_KEY) and fails, never skips, without one.
// Locally: `docker compose up -d openfga` (compose.yaml at the root).
import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { CredentialsMethod, OpenFgaClient } from "@openfga/sdk";
import { GRANTS } from "@unset-sh/plugin-contract";
import { loadModel } from "./model.ts";
import type { Authorizer, FactWriter } from "../index.ts";
import {
  encodeDid,
  openFgaAuthorizer,
  openFgaClient,
  openFgaFactWriter,
  openFgaForgetInstallations,
  openFgaReady,
} from "./index.ts";

const url = process.env.FGA_URL ?? "http://127.0.0.1:8080";
const key = process.env.FGA_KEY ?? "local-only-openfga-key";
let access: Authorizer;
let facts: FactWriter;
let storeId: string;
let modelId: string;
let ready: () => Promise<boolean>;
let admin: OpenFgaClient;
let model: Awaited<ReturnType<typeof loadModel>>;
let client: OpenFgaClient;

beforeAll(async () => {
  admin = new OpenFgaClient({
    apiUrl: url,
    credentials: { method: CredentialsMethod.ApiToken, config: { token: key } },
  });
  model = await loadModel();
});

beforeEach(async () => {
  storeId = (await admin.createStore({ name: `test-${crypto.randomUUID()}` })).id;
  const store = new OpenFgaClient({
    apiUrl: url,
    storeId,
    credentials: { method: CredentialsMethod.ApiToken, config: { token: key } },
  });
  modelId = (await store.writeAuthorizationModel(model)).authorization_model_id;
  client = openFgaClient({ url, storeId, modelId, key, timeoutMs: 2_000 });
  access = openFgaAuthorizer(client);
  facts = openFgaFactWriter(client);
  ready = () => openFgaReady(client);
});

const alice = "did:plc:alice";
const bob = "did:plc:bob";
const me = (did: string) => ({ kind: "member", did }) as const;

const carol = "did:plc:carol";
const visitor = { kind: "anonymous" } as const;
const read = (did: string) => ({ kind: "profile", id: did }) as const;

/** True when the call rejects. */
const failed = (call: Promise<unknown>) =>
  call.then(
    () => false,
    () => true,
  );

describe("may() through OpenFGA", () => {
  test("a url with the trailing slash a config loader adds still answers", async () => {
    const slashed = openFgaClient({ url: new URL(url).href, storeId, modelId, key, timeoutMs: 2_000 });
    expect(await openFgaReady(slashed)).toBe(true);
    await openFgaFactWriter(slashed).record({ kind: "account-owner", did: "did:plc:slash" });
    expect(
      await openFgaAuthorizer(slashed).may(me("did:plc:slash"), "manage_security", {
        kind: "account",
        id: "did:plc:slash",
      }),
    ).toBe("allow");
  });

  test("a member updates only their own profile", async () => {
    await facts.record({ kind: "profile-owner", did: alice });
    expect(await access.may(me(alice), "update", { kind: "profile", id: alice })).toBe("allow");
    expect(await access.may(me(bob), "update", { kind: "profile", id: alice })).toBe("deny");
  });

  test("each level of who sees a profile admits exactly its readers", async () => {
    await facts.record({ kind: "profile-owner", did: carol });
    const readers = async () => [
      await access.may(me(carol), "read", read(carol)),
      await access.may(me(bob), "read", read(carol)),
      await access.may(visitor, "read", read(carol)),
    ];
    // Before any choice is recorded, only the owner: the safe default when the choice is not known yet.
    expect(await readers()).toEqual(["allow", "deny", "deny"]);
    await facts.record({ kind: "profile-visibility", did: carol, visibility: "public" });
    expect(await readers()).toEqual(["allow", "allow", "allow"]);
    await facts.record({ kind: "profile-visibility", did: carol, visibility: "signed-in" });
    expect(await readers()).toEqual(["allow", "allow", "deny"]);
    await facts.record({ kind: "profile-visibility", did: carol, visibility: "owner-only" });
    expect(await readers()).toEqual(["allow", "deny", "deny"]);
    await facts.record({ kind: "profile-visibility", did: carol, visibility: "public" });
    await facts.retract({ kind: "profile-visibility", did: carol, visibility: "public" });
    expect(await readers()).toEqual(["allow", "deny", "deny"]);
  });

  test("a card for signed-in members: members see it while the page lets them, a visitor never", async () => {
    await facts.record({ kind: "profile-owner", did: carol });
    const readers = async () => [
      await access.may(me(carol), "read_signed_in", read(carol)),
      await access.may(me(bob), "read_signed_in", read(carol)),
      await access.may(visitor, "read_signed_in", read(carol)),
    ];
    await facts.record({ kind: "profile-visibility", did: carol, visibility: "public" });
    expect(await readers()).toEqual(["allow", "allow", "deny"]);
    await facts.record({ kind: "profile-visibility", did: carol, visibility: "signed-in" });
    expect(await readers()).toEqual(["allow", "allow", "deny"]);
    await facts.record({ kind: "profile-visibility", did: carol, visibility: "owner-only" });
    expect(await readers()).toEqual(["allow", "deny", "deny"]);
    await facts.record({ kind: "profile-visibility", did: carol, visibility: "public" });
    expect(await readers()).toEqual(["allow", "allow", "deny"]);
  });

  test("an account's owner, and nobody else, manages its security", async () => {
    await facts.record({ kind: "account-owner", did: alice });
    await facts.record({ kind: "account-owner", did: alice });
    expect(await access.may(me(alice), "manage_security", { kind: "account", id: alice })).toBe("allow");
    expect(await access.may(me(carol), "manage_security", { kind: "account", id: alice })).toBe("deny");
    expect(await access.may({ kind: "anonymous" }, "manage_security", { kind: "account", id: alice })).toBe("deny");
    await facts.retract({ kind: "account-owner", did: alice });
    expect(await access.may(me(alice), "manage_security", { kind: "account", id: alice })).toBe("deny");
  });

  test("a member's notification inbox is theirs alone", async () => {
    await facts.record({ kind: "account-owner", did: alice });
    expect(await access.may(me(alice), "read_notifications", { kind: "account", id: alice })).toBe("allow");
    expect(await access.may(me(alice), "manage_notifications", { kind: "account", id: alice })).toBe("allow");
    expect(await access.may(me(carol), "read_notifications", { kind: "account", id: alice })).toBe("deny");
    expect(await access.may({ kind: "anonymous" }, "manage_notifications", { kind: "account", id: alice })).toBe(
      "deny",
    );
    await facts.retract({ kind: "account-owner", did: alice });
    expect(await access.may(me(alice), "read_notifications", { kind: "account", id: alice })).toBe("deny");
  });

  test("recording twice and retracting are idempotent, and a retraction applies at once", async () => {
    await facts.record({ kind: "profile-owner", did: alice });
    await facts.record({ kind: "profile-visibility", did: alice, visibility: "signed-in" });
    await facts.record({ kind: "profile-visibility", did: alice, visibility: "signed-in" });
    await facts.retract({ kind: "profile-owner", did: alice });
    await facts.retract({ kind: "profile-owner", did: alice });
    await facts.retract({ kind: "profile-visibility", did: alice, visibility: "owner-only" });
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

  test("a model id the store does not hold is not ready and never allows", async () => {
    const wrong = openFgaClient({ url, storeId, modelId: "01ARZ3NDEKTSV4RRFFQ69G5FAV", key, timeoutMs: 2_000 });
    expect(await openFgaReady(wrong)).toBe(false);
    await facts.record({ kind: "profile-owner", did: alice });
    expect(await openFgaAuthorizer(wrong).may(me(alice), "update", { kind: "profile", id: alice })).not.toBe("allow");
  });

  test("a profile nothing was ever recorded for is denied to everyone", async () => {
    const unknown = read("did:plc:never-recorded");
    expect(await access.may(me(alice), "read", unknown)).toBe("deny");
    expect(await access.may(visitor, "read", unknown)).toBe("deny");
    expect(await access.may(me(alice), "update", unknown)).toBe("deny");
  });

  test("a fact that cannot be written is an error for the caller, never swallowed", async () => {
    const client = openFgaClient({
      url: "http://127.0.0.1:9",
      storeId: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
      modelId: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
      key,
      timeoutMs: 2_000,
    });
    const down = openFgaFactWriter(client);
    expect(await failed(down.record({ kind: "profile-owner", did: alice }))).toBe(true);
    expect(await failed(down.record({ kind: "account-owner", did: alice }))).toBe(true);
    expect(await failed(down.record({ kind: "profile-visibility", did: alice, visibility: "public" }))).toBe(true);
    expect(await failed(down.retract({ kind: "profile-visibility", did: alice, visibility: "public" }))).toBe(true);
  });
});

const installationTuples = async (did: string) =>
  (await client.read({ user: `member:${encodeDid(did)}`, object: "installation:" }, { pageSize: 100 })).tuples;

describe("forgetting a member's plugin installations", () => {
  test("removes every installation tuple across read pages, keeps other members', and can run again", async () => {
    const erased = "did:plc:erased";
    const other = "did:plc:stays";
    const plugins = Array.from({ length: 8 }, (_, i) => `plugin-${i}`);
    for (const plugin of plugins) {
      await facts.record({ kind: "plugin-installation", did: erased, plugin, enabled: true, operations: GRANTS });
    }
    await facts.record({
      kind: "plugin-installation",
      did: other,
      plugin: "plugin-0",
      enabled: true,
      operations: ["notify"],
    });
    const before = await client.read({ user: `member:${encodeDid(erased)}`, object: "installation:" });
    expect(before.continuation_token).not.toBe("");
    expect(await installationTuples(erased)).toHaveLength(plugins.length * (GRANTS.length + 1));

    await openFgaForgetInstallations(client, erased);

    expect(await installationTuples(erased)).toEqual([]);
    expect(await installationTuples(other)).toHaveLength(2);
    expect(await access.may(me(other), "notify", { kind: "installation", id: `${other}/plugin-0` })).toBe("allow");
    await openFgaForgetInstallations(client, erased);
    expect(await installationTuples(erased)).toEqual([]);
  });

  test("a member with no installations is a no-op", async () => {
    await openFgaForgetInstallations(client, "did:plc:never-installed");
    expect(await installationTuples("did:plc:never-installed")).toEqual([]);
  });

  test("an unreachable server is an error for the caller", async () => {
    const down = openFgaClient({
      url: "http://127.0.0.1:9",
      storeId: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
      modelId: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
      key,
      timeoutMs: 2_000,
    });
    expect(await failed(openFgaForgetInstallations(down, alice))).toBe(true);
  });
});

describe("a plugin installation's grants", () => {
  const held = async (did: string, plugin: string, relation: string) =>
    (
      await client.check({
        user: `member:${encodeDid(did)}`,
        relation,
        object: `installation:${encodeDid(`${did}/${plugin}`)}`,
      })
    ).allowed;

  test("recording it again with fewer operations and disabled revokes what was dropped, at once", async () => {
    const did = "did:plc:installer";
    const plugin = "revoked";
    const installation = { kind: "installation", id: `${did}/${plugin}` } as const;
    await facts.record({
      kind: "plugin-installation",
      did,
      plugin,
      enabled: true,
      operations: ["notify", "profile_read"],
    });
    expect(await access.may(me(did), "notify", installation)).toBe("allow");
    expect(await access.may(me(did), "profile_read", installation)).toBe("allow");
    expect(await access.may(me(did), "storage_write", installation)).toBe("deny");
    expect(await access.may(me(bob), "notify", { kind: "installation", id: `${bob}/${plugin}` })).toBe("deny");

    await facts.record({ kind: "plugin-installation", did, plugin, enabled: false, operations: ["profile_read"] });
    expect(await held(did, plugin, "granted_notify")).toBe(false);
    expect(await held(did, plugin, "enabled")).toBe(false);
    expect(await held(did, plugin, "granted_profile_read")).toBe(true);
    expect(await access.may(me(did), "profile_read", installation)).toBe("deny");

    await facts.record({ kind: "plugin-installation", did, plugin, enabled: true, operations: ["profile_read"] });
    expect(await access.may(me(did), "profile_read", installation)).toBe("allow");
    expect(await access.may(me(did), "notify", installation)).toBe("deny");

    await facts.retract({ kind: "plugin-installation", did, plugin, enabled: true, operations: ["profile_read"] });
    const left = await client.read({
      user: `member:${encodeDid(did)}`,
      object: `installation:${encodeDid(`${did}/${plugin}`)}`,
    });
    expect(left.tuples).toEqual([]);
  });

  test("retracting removes grants the retracted fact does not list", async () => {
    const did = "did:plc:retracts";
    const plugin = "stale";
    await facts.record({ kind: "plugin-installation", did, plugin, enabled: true, operations: GRANTS });
    await facts.retract({ kind: "plugin-installation", did, plugin, enabled: false, operations: [] });
    expect(await installationTuples(did)).toEqual([]);
  });

  test("an installation that cannot be written is an error for the caller", async () => {
    const down = openFgaFactWriter(
      openFgaClient({
        url: "http://127.0.0.1:9",
        storeId: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
        modelId: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
        key,
        timeoutMs: 2_000,
      }),
    );
    const fact = {
      kind: "plugin-installation",
      did: alice,
      plugin: "p",
      enabled: true,
      operations: ["notify"],
    } as const;
    expect(await failed(down.record(fact))).toBe(true);
    expect(await failed(down.retract(fact))).toBe(true);
  });
});

describe("DID encoding", () => {
  test("escapes % before :, so a literal %3A and a : stay apart", () => {
    expect(encodeDid("did:web:a%3Ab")).toBe("did%3Aweb%3Aa%253Ab");
    expect(encodeDid("did:web:a:b")).toBe("did%3Aweb%3Aa%3Ab");
    expect(encodeDid("did:web:a%25b")).toBe("did%3Aweb%3Aa%2525b");
  });

  test("a grant to one of two DIDs that differ only by %3A and : never answers for the other", async () => {
    const colon = "did:web:example.com:alice";
    const escaped = "did:web:example.com%3Aalice";
    await facts.record({ kind: "profile-owner", did: colon });
    expect(await access.may(me(colon), "update", { kind: "profile", id: colon })).toBe("allow");
    expect(await access.may(me(escaped), "update", { kind: "profile", id: colon })).toBe("deny");
    expect(await access.may(me(colon), "update", { kind: "profile", id: escaped })).toBe("deny");
    expect(await access.may(me(escaped), "update", { kind: "profile", id: escaped })).toBe("deny");
  });
});

describe("model drift", () => {
  const storeWith = async (model: Awaited<ReturnType<typeof loadModel>>) => {
    const admin = new OpenFgaClient({
      apiUrl: url,
      credentials: { method: CredentialsMethod.ApiToken, config: { token: key } },
    });
    const id = (await admin.createStore({ name: `test-${crypto.randomUUID()}` })).id;
    const store = new OpenFgaClient({
      apiUrl: url,
      storeId: id,
      credentials: { method: CredentialsMethod.ApiToken, config: { token: key } },
    });
    const model_id = (await store.writeAuthorizationModel(model)).authorization_model_id;
    return openFgaClient({ url, storeId: id, modelId: model_id, key, timeoutMs: 2_000 });
  };

  test("a store holding a model that lacks one of the shipped relations is not ready", async () => {
    const shipped = await loadModel();
    const trimmed = {
      ...shipped,
      type_definitions: shipped.type_definitions.map((t) => {
        if (t.type !== "profile" || t.relations === undefined) return t;
        const { can_update: _dropped, ...relations } = t.relations;
        const { can_update: _droppedMeta, ...metadata } = t.metadata?.relations ?? {};
        return { ...t, relations, metadata: { ...t.metadata, relations: metadata } };
      }),
    };
    expect(await openFgaReady(await storeWith(trimmed))).toBe(false);
    expect(await openFgaReady(await storeWith(shipped))).toBe(true);
  });

  test("a store that is gone is not ready, and the check does not throw", async () => {
    const gone = openFgaClient({ url, storeId: "01ARZ3NDEKTSV4RRFFQ69G5FAV", modelId, key, timeoutMs: 2_000 });
    expect(await openFgaReady(gone)).toBe(false);
  });
});
