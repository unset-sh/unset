// The plugin boundary end to end: a real OpenFGA server with packages/authz's model (FGA_URL, FGA_KEY), and each plugin
// in a real container (Docker). Fails, never skips, without either.
import { beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import { broker, type CoreOperations, type Manifest, parseManifest } from "../../domains/plugins/index.ts";
import { Secret } from "@unset-sh/server-kit";
import { createLogger } from "../../shared/log/index.ts";
import { createOpenFgaAuthz } from "../openfga/index.ts";
import { runPlugin } from "./index.ts";

const url = process.env.FGA_URL ?? "http://127.0.0.1:8080";
const key = process.env.FGA_KEY ?? "local-only-key";
const WRITE_MODEL = join(import.meta.dirname, "../../../../../packages/authz/src/openfga/write-model.ts");
const FIXTURES = join(import.meta.dirname, "plugin-fixtures");

const ALICE = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const BOB = parseDid("did:plc:bbbbbbbbbbbbbbbbbbbbbbbb") as Did;
const CAROL = parseDid("did:plc:cccccccccccccccccccccccc") as Did;

const log = createLogger({ service: "backend", commit: "a".repeat(40), env: "test", write: () => {} });
let access: ReturnType<typeof createOpenFgaAuthz>;

const core: CoreOperations = {
  readProfile: async (_member, profile) => ({ profile }),
  readNotifications: async (member) => ({ inbox: member }),
};

const manifestOf = async (plugin: string): Promise<Manifest> => {
  const parsed = parseManifest(await Bun.file(join(FIXTURES, plugin, "manifest.json")).json());
  if ("refused" in parsed) throw new Error(`fixture manifest refused: ${parsed.refused}`);
  return parsed;
};

const run = async (
  plugin: string,
  member: Did,
  input: unknown,
  operations: CoreOperations = core,
  timeoutMs = 10_000,
) => {
  const manifest = await manifestOf(plugin);
  return runPlugin({
    dir: join(FIXTURES, plugin),
    manifest,
    input,
    broker: broker({ member, manifest }, access.authorizer, operations),
    timeoutMs,
  });
};

const readProfile = (did: string) => ({ operation: "profile.read@1", input: { did } });

beforeAll(async () => {
  const created = await fetch(`${url}/stores`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ name: `plugin-test-${crypto.randomUUID()}` }),
  });
  const { id: storeId } = (await created.json()) as { id: string };
  const written = Bun.spawnSync(["bun", WRITE_MODEL], {
    env: { PATH: process.env.PATH ?? "", FGA_URL: url, FGA_STORE_ID: storeId, FGA_KEY: key },
  });
  if (written.exitCode !== 0) throw new Error(`write-model failed: ${written.stderr.toString()}`);
  access = createOpenFgaAuthz({
    url,
    storeId,
    modelId: written.stdout.toString().trim(),
    key: new Secret(key),
    timeoutMs: 2_000,
    log,
  });
  for (const did of [ALICE, BOB, CAROL]) {
    await access.facts.recordProfileOwner(did);
    await access.facts.recordAccountOwner(did);
  }
  await access.facts.recordProfileVisibility(BOB, "public");
  await access.facts.recordProfileVisibility(CAROL, "owner-only");
});

describe("a plugin's manifest", () => {
  test("names an exact version, this Core contract, known operations and an entry inside the package", () => {
    const valid: Manifest = {
      name: "notes",
      version: "1.2.3",
      core: 1,
      operations: ["profile.read@1"],
      backend: "backend.js",
    };
    expect(parseManifest(valid)).toEqual(valid);
    expect(parseManifest({ ...valid, version: "^1.2.3" })).toEqual({ refused: "version" });
    expect(parseManifest({ ...valid, core: 2 })).toEqual({ refused: "core" });
    expect(parseManifest({ ...valid, operations: ["account.delete@1"] })).toEqual({ refused: "operations" });
    expect(parseManifest({ ...valid, backend: "../api/main.js" })).toEqual({ refused: "backend" });
    expect(parseManifest({ ...valid, name: "Notes!" })).toEqual({ refused: "name" });
  });
});

describe("the plugin boundary", () => {
  test("a plugin calls an operation only while enabled and granted, and never past what its member may do", async () => {
    const calls = [readProfile(ALICE), readProfile(BOB), readProfile(CAROL)];
    const denied = { ok: false, error: "denied" };
    expect(await run("driver", ALICE, { calls })).toEqual({
      ok: true,
      value: [denied, denied, denied],
    });
    await access.plugins.grant(ALICE, "driver", "profile.read@1");
    expect(await run("driver", ALICE, { calls })).toEqual({ ok: true, value: [denied, denied, denied] });
    await access.plugins.enable(ALICE, "driver");
    // Alice may read her own and Bob's public profile; Carol's is Carol's alone, grant or not.
    expect(await run("driver", ALICE, { calls })).toEqual({
      ok: true,
      value: [{ ok: true, value: { profile: ALICE } }, { ok: true, value: { profile: BOB } }, denied],
    });
  });

  test("an operation the manifest does not declare is refused even when granted, and bad input is invalid", async () => {
    await access.plugins.enable(ALICE, "driver");
    await access.plugins.grant(ALICE, "driver", "notifications.read@1");
    const calls = [
      { operation: "notifications.read@1", input: {} },
      { operation: "account.delete@1", input: {} },
      { operation: "profile.read@1", input: { did: "not a did" } },
    ];
    expect(await run("driver", ALICE, { calls })).toEqual({
      ok: true,
      value: [
        { ok: false, error: "undeclared" },
        { ok: false, error: "undeclared" },
        { ok: false, error: "invalid" },
      ],
    });
  });

  test("a plugin cannot claim another member: the container it runs in decides", async () => {
    await access.plugins.enable(BOB, "driver");
    await access.plugins.grant(BOB, "driver", "profile.read@1");
    await access.plugins.disable(CAROL, "driver");
    // Run for Carol, who granted nothing, while every line claims Bob, who did.
    expect(await run("driver", CAROL, { calls: [readProfile(BOB)], forge: BOB })).toEqual({
      ok: true,
      value: [{ ok: false, error: "denied" }],
    });
  });

  test("revoking a grant or disabling the installation stops the next call of a running plugin", async () => {
    await access.plugins.enable(ALICE, "driver");
    await access.plugins.grant(ALICE, "driver", "profile.read@1");
    let reads = 0;
    const revokeAfterFirst: CoreOperations = {
      ...core,
      readProfile: async (member, profile) => {
        reads += 1;
        if (reads === 1) await access.plugins.revoke(member, "driver", "profile.read@1");
        return { profile };
      },
    };
    const calls = [readProfile(BOB), readProfile(BOB)];
    expect(await run("driver", ALICE, { calls }, revokeAfterFirst)).toMatchObject({
      value: [{ ok: true }, { ok: false, error: "denied" }],
    });

    await access.plugins.grant(ALICE, "driver", "profile.read@1");
    reads = 0;
    const disableAfterFirst: CoreOperations = {
      ...core,
      readProfile: async (member, profile) => {
        reads += 1;
        if (reads === 1) await access.plugins.disable(member, "driver");
        return { profile };
      },
    };
    expect(await run("driver", ALICE, { calls }, disableAfterFirst)).toMatchObject({
      value: [{ ok: true }, { ok: false, error: "denied" }],
    });
  });

  test("an unavailable authorizer refuses every call", async () => {
    const manifest = await manifestOf("driver");
    const down = createOpenFgaAuthz({
      url: "http://127.0.0.1:1",
      storeId: "01JAAAAAAAAAAAAAAAAAAAAAAA",
      modelId: "01JAAAAAAAAAAAAAAAAAAAAAAA",
      key: new Secret(key),
      timeoutMs: 200,
      log,
    });
    expect(
      await runPlugin({
        dir: join(FIXTURES, "driver"),
        manifest,
        input: { calls: [readProfile(ALICE)] },
        broker: broker({ member: ALICE, manifest }, down.authorizer, core),
        timeoutMs: 10_000,
      }),
    ).toEqual({ ok: true, value: [{ ok: false, error: "unavailable" }] });
  });

  test("a plugin has no network, no host environment or secrets, and cannot write anywhere", async () => {
    process.env.PLUGIN_TEST_SECRET = "host-only";
    try {
      expect(await run("escape", ALICE, {})).toEqual({
        ok: true,
        value: {
          env: [],
          network: "refused",
          dns: "refused",
          writePackage: "refused",
          writeTmp: "refused",
          readHostSecret: "refused",
          user: 65534,
        },
      });
    } finally {
      delete process.env.PLUGIN_TEST_SECRET;
    }
  });

  test("a plugin that spins is killed at its deadline, and one that hoards memory is stopped by its limit", async () => {
    const started = performance.now();
    expect(await run("hog", ALICE, { mode: "cpu" }, core, 2_000)).toEqual({ ok: false, error: "timeout" });
    expect(performance.now() - started).toBeLessThan(6_000);
    expect(await run("hog", ALICE, { mode: "memory" }, core, 10_000)).toEqual({ ok: false, error: "crashed" });
  });

  test("cancelling a run stops its container", async () => {
    const controller = new AbortController();
    const manifest = await manifestOf("hog");
    const pending = runPlugin({
      dir: join(FIXTURES, "hog"),
      manifest,
      input: { mode: "cpu" },
      broker: broker({ member: ALICE, manifest }, access.authorizer, core),
      timeoutMs: 30_000,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 500);
    expect(await pending).toEqual({ ok: false, error: "cancelled" });
    const left = Bun.spawnSync(["docker", "ps", "-q", "--filter", "name=unset-plugin-"]).stdout.toString().trim();
    expect(left).toBe("");
  });
});
