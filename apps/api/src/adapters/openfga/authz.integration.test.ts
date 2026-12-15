// The OpenFGA adapter against a real OpenFGA server (FGA_URL, FGA_KEY; locally `docker compose up -d openfga` at the
// repository root), with packages/authz's model written to a fresh store by its own write-model step. Fails, never
// skips, without a server. What the old Cerbos test covered: the
// owner's allow, every other deny, and that a server that cannot answer is `unavailable`, never an allow.
import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { ownProfile, principalOf } from "../../domains/authz/index.ts";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import { Secret } from "@unset-sh/server-kit";
import { createLogger } from "../../shared/log/index.ts";
import { createOpenFgaAuthz } from "./index.ts";

const url = process.env.FGA_URL ?? "http://127.0.0.1:8080";
const key = process.env.FGA_KEY ?? "local-only-openfga-key";
const WRITE_MODEL = join(import.meta.dirname, "../../../../../packages/authz/src/openfga/write-model.ts");

const OWNER = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const OTHER = parseDid("did:plc:bbbbbbbbbbbbbbbbbbbbbbbb") as Did;
const GONE = parseDid("did:plc:cccccccccccccccccccccccc") as Did;

const lines: string[] = [];
const log = createLogger({
  service: "backend",
  commit: "a".repeat(40),
  env: "test",
  write: (line) => lines.push(line),
});

let access: ReturnType<typeof createOpenFgaAuthz>;

const authzOn = (serverUrl: string, storeId: string, modelId: string, timeoutMs = 2_000) =>
  createOpenFgaAuthz({ url: serverUrl, storeId, modelId, key: new Secret(key), timeoutMs, log });

beforeAll(async () => {
  const created = await fetch(`${url}/stores`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ name: `server-test-${crypto.randomUUID()}` }),
  });
  const { id: storeId } = (await created.json()) as { id: string };
  const written = Bun.spawnSync(["bun", WRITE_MODEL], {
    env: { PATH: process.env.PATH ?? "", FGA_URL: url, FGA_STORE_ID: storeId, FGA_KEY: key },
  });
  if (written.exitCode !== 0) throw new Error(`write-model failed: ${written.stderr.toString()}`);
  access = authzOn(url, storeId, written.stdout.toString().trim());
});

beforeEach(async () => {
  for (const did of [OWNER, OTHER, GONE]) await access.facts.forgetMember(did);
});

describe("the OpenFGA access adapter", () => {
  test("is ready on a store with its model", async () => {
    expect(await access.authorizer.ready()).toBe(true);
  });

  test("a member reads and updates their own profile once sign-in recorded them, and not before", async () => {
    const me = principalOf({ did: OWNER });
    expect(await access.authorizer.may(me, "update", ownProfile(OWNER))).toBe("deny");
    await access.facts.recordProfileOwner(OWNER);
    await access.facts.recordProfileOwner(OWNER);
    expect(await access.authorizer.may(me, "read", ownProfile(OWNER))).toBe("allow");
    expect(await access.authorizer.may(me, "update", ownProfile(OWNER))).toBe("allow");
  });

  test("another member and a caller with no session are denied while nothing chose otherwise", async () => {
    for (const principal of [principalOf({ did: OTHER }), principalOf(null)]) {
      expect(await access.authorizer.may(principal, "read", ownProfile(OWNER))).toBe("deny");
      expect(await access.authorizer.may(principal, "update", ownProfile(OWNER))).toBe("deny");
    }
  });

  test("the level the member chooses decides who else reads the profile; only the owner ever updates it", async () => {
    const [other, visitor] = [principalOf({ did: OTHER }), principalOf(null)];
    const readers = async () => [
      await access.authorizer.may(other, "read", ownProfile(OWNER)),
      await access.authorizer.may(visitor, "read", ownProfile(OWNER)),
    ];
    await access.facts.recordProfileOwner(OWNER);
    await access.facts.recordProfileVisibility(OWNER, "public");
    expect(await readers()).toEqual(["allow", "allow"]);
    await access.facts.recordProfileVisibility(OWNER, "signed-in");
    expect(await readers()).toEqual(["allow", "deny"]);
    await access.facts.recordProfileVisibility(OWNER, "owner-only");
    expect(await readers()).toEqual(["deny", "deny"]);
    await access.facts.recordProfileVisibility(OWNER, "public");
    expect(await access.authorizer.may(other, "update", ownProfile(OWNER))).toBe("deny");
    await access.facts.recordProfileVisibility(OWNER, "owner-only");
  });

  test("forgetting a member leaves them nothing, and forgetting again is harmless", async () => {
    const [me, other] = [principalOf({ did: GONE }), principalOf({ did: OTHER })];
    const account = { kind: "account", id: GONE } as const;
    await access.facts.recordProfileOwner(GONE);
    await access.facts.recordAccountOwner(GONE);
    await access.facts.recordProfileVisibility(GONE, "public");
    expect(await access.authorizer.may(me, "delete", account)).toBe("allow");
    expect(await access.authorizer.may(other, "delete", account)).toBe("deny");
    await access.facts.forgetMember(GONE);
    await access.facts.forgetMember(GONE);
    expect([
      await access.authorizer.may(me, "delete", account),
      await access.authorizer.may(me, "update", ownProfile(GONE)),
      await access.authorizer.may(other, "read", ownProfile(GONE)),
      await access.authorizer.may(principalOf(null), "read", ownProfile(GONE)),
    ]).toEqual(["deny", "deny", "deny", "deny"]);
  });

  test("a server that accepts and never answers is unavailable within the timeout, and not ready", async () => {
    const hung = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        data() {
          // Says nothing, like a hung server.
        },
      },
    });
    try {
      const stuck = authzOn(
        `http://127.0.0.1:${hung.port}`,
        "01ARZ3NDEKTSV4RRFFQ69G5FAV",
        "01ARZ3NDEKTSV4RRFFQ69G5FAV",
        200,
      );
      const begun = performance.now();
      expect(await stuck.authorizer.may(principalOf({ did: OWNER }), "read", ownProfile(OWNER))).toBe("unavailable");
      expect(performance.now() - begun).toBeLessThan(1_000);
      expect(await stuck.authorizer.ready()).toBe(false);
      await expect(stuck.facts.recordProfileOwner(OWNER)).rejects.toThrow();
    } finally {
      hung.stop(true);
    }
  });

  test("its log lines carry no DID and no key", () => {
    const all = lines.join("\n");
    expect(all).not.toContain("did:plc:");
    expect(all).not.toContain(key);
  });
});
