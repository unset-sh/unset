// The plugin boundary end to end: the API's plugins domain, package catalog and runner client, the plugin runner
// (apps/plugin-runner) as its own process running workerd isolates, and a real OpenFGA server with packages/authz's
// model (FGA_URL, FGA_KEY). The installation record and the package store are Maps here; libs/postgres and
// libs/plugin-store test the real ones, and apps/plugin-runner tests each isolate's limits. Fails, never skips,
// without OpenFGA.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import { asUser } from "../../shared/identity/test-user.ts";
import {
  type CoreOperations,
  createPlugins,
  type InstallationState,
  type InstallationStore,
  type PluginRunner,
} from "../../modules/plugins/broker.ts";
import { Secret } from "@unset-sh/server-kit";
import { heldAs } from "../../modules/plugins/test-ports.ts";
import { createLogger } from "../../shared/log/index.ts";
import { lexiconCheckedCall } from "../../shared/xrpc-output.ts";
import { createOpenFgaAuthz } from "../openfga/index.ts";
import { createPluginCatalog } from "../plugin-store/catalog.ts";
import { createPluginRunner } from "./index.ts";

/** Core's bookmark operations for a test that calls none of them. */
const noBookmarks = {
  saveBookmark: async () => "invalid" as const,
  listBookmarks: async () => [],
  removeBookmark: async () => "not_found" as const,
  clearBookmarkPlaces: async () => {},
};

const url = process.env.FGA_URL ?? "http://127.0.0.1:8080";
const key = process.env.FGA_KEY ?? "local-only-openfga-key";
const RUNNER = join(import.meta.dirname, "../../../../plugin-runner/src/main.ts");
const WRITE_MODEL = join(import.meta.dirname, "../../../../../packages/authz/src/openfga/write-model.ts");
const FIXTURES = join(import.meta.dirname, "../../../../plugin-runner/src/fixtures");

const ALICE = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const BOB = parseDid("did:plc:bbbbbbbbbbbbbbbbbbbbbbbb") as Did;
const CAROL = parseDid("did:plc:cccccccccccccccccccccccc") as Did;

const log = createLogger({ service: "backend", commit: "a".repeat(40), env: "test", write: () => {} });
let access: ReturnType<typeof createOpenFgaAuthz>;
const files = new Map<string, string>();
const packages = { file: async (hash: string) => files.get(hash) ?? null };
let catalogIds: string[] = [];
/** A port the system has just handed out and nothing holds, for the runner, which takes its port from LISTEN_PORT. */
const freePort = () => {
  const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
  const free = probe.port;
  if (free === undefined) throw new Error("no free port");
  void probe.stop(true);
  return free;
};
let port = 0;
let runnerProcess: ReturnType<typeof Bun.spawn> | undefined;
let runnerTmp = "";
const records = new Map<string, InstallationState>();
const store: InstallationStore = {
  list: async (did) =>
    new Map([...records].filter(([k]) => k.startsWith(`${did}/`)).map(([k, v]) => [k.split("/")[1] ?? "", v])),
  get: async (did, plugin) => heldAs(records.get(`${did}/${plugin}`)),
  save: async ({ did }, plugin, state) => void records.set(`${did}/${plugin}`, state),
  remove: async (did, plugin) => void records.delete(`${did}/${plugin}`),
};
const plainCore: CoreOperations = {
  readProfile: async (_member, profile) => ({ did: profile }),
  notify: async () => "sent",
  ...noBookmarks,
};
let core = plainCore;

const sha = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");

/** Stores a fixture as a package, each file and the index by its hash, and answers the package's id. */
const storePackage = async (fixture: string): Promise<string> => {
  const index: Record<string, string> = {};
  for (const name of await readdir(join(FIXTURES, fixture))) {
    const text = await Bun.file(join(FIXTURES, fixture, name)).text();
    files.set(sha(text), text);
    index[name] = sha(text);
  }
  const text = JSON.stringify({ files: index });
  files.set(sha(text), text);
  return sha(text);
};

/** The runner's client, with every answer to a plugin's call held to the method's output lexicon. */
const checkedRunner = (timeoutMs: number): PluginRunner => {
  const runner = createPluginRunner({ url: `http://127.0.0.1:${port}`, timeoutMs });
  return {
    timeoutMs,
    run: (plugin, module, input, call) => runner.run(plugin, module, input, lexiconCheckedCall(call)),
  };
};

const plugins = (timeoutMs = 10_000, authorizer = () => access.authorizer) =>
  createPlugins({
    catalog: createPluginCatalog(packages, catalogIds, log),
    packages,
    store,
    projection: access.plugins,
    runner: checkedRunner(timeoutMs),
    authorizer: authorizer(),
    blockedBy: async () => false,
    mayOpen: async () => "allow",
    core: { readProfile: (m, p) => core.readProfile(m, p), notify: async () => "sent", ...noBookmarks },
  });

const readProfile = (did?: string) => ({
  operation: "sh.unset.plugin.profile.read",
  input: did === undefined ? {} : { did },
});
const denied = { ok: false, error: "denied" } as const;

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

  port = freePort();
  runnerTmp = await mkdtemp(join(tmpdir(), "runner-it-"));
  runnerProcess = Bun.spawn(["bun", RUNNER], {
    env: {
      PATH: process.env.PATH ?? "",
      TMPDIR: runnerTmp,
      UNSET_ENV: "test",
      UNSET_SERVICE: "plugin-runner",
      UNSET_COMMIT: "a".repeat(40),
      LISTEN_PORT: String(port),
    },
    stdout: "ignore",
  });
  for (let tries = 0; ; tries += 1) {
    if ((await fetch(`http://127.0.0.1:${port}/health`).catch(() => null))?.ok === true) break;
    if (tries > 50) throw new Error("the plugin runner did not start");
    await Bun.sleep(100);
  }
  catalogIds = [await storePackage("driver")];
}, 120_000);

afterAll(async () => {
  runnerProcess?.kill("SIGTERM");
  expect(await runnerProcess?.exited).toBe(0);
  const left = Bun.spawnSync(["pgrep", "-f", `workerd serve ${runnerTmp}/`])
    .stdout.toString()
    .trim();
  await rm(runnerTmp, { recursive: true, force: true });
  expect(left).toBe("");
});

beforeEach(async () => {
  records.clear();
  core = plainCore;
  for (const did of [ALICE, BOB, CAROL]) await access.plugins.project(did, "driver", null);
});

describe("the plugin boundary", () => {
  test("a plugin runs only once installed, and calls only what the member granted and may do", async () => {
    const p = plugins();
    const calls = [readProfile(), readProfile(BOB), readProfile(CAROL)];
    expect(await p.invoke(ALICE, "driver", { calls })).toBeNull();
    expect(
      await p.install(
        asUser(ALICE),
        "driver",
        ["account.delete@1" as "sh.unset.plugin.profile.read"],
        "did:web:unset.sh",
        true,
      ),
    ).toEqual({
      ok: false,
      reason: "not_requested",
    });
    expect(await p.install(asUser(ALICE), "nope", [], "did:web:unset.sh", true)).toEqual({
      ok: false,
      reason: "unknown",
    });
    expect(await p.install(asUser(ALICE), "driver", [], "did:web:unset.sh", true)).toEqual({ ok: true });
    expect(await p.invoke(ALICE, "driver", { calls })).toEqual({ ok: true, value: [denied, denied, denied] });
    expect(
      await p.install(asUser(ALICE), "driver", ["sh.unset.plugin.profile.read"], "did:web:unset.sh", true),
    ).toEqual({
      ok: true,
    });
    // Her own and Bob's public profile; Carol's is Carol's alone, grant or not.
    expect(await p.invoke(ALICE, "driver", { calls })).toEqual({
      ok: true,
      value: [{ ok: true, value: { did: ALICE } }, { ok: true, value: { did: BOB } }, denied],
    });
    expect((await p.list(ALICE)).find((e) => e.manifest.name === "driver")?.installation).toEqual({
      author: "did:web:unset.sh",
      enabled: true,
      operations: ["sh.unset.plugin.profile.read"],
    });
  });

  test("an operation Core does not offer is refused, and bad input is invalid", async () => {
    await plugins().install(asUser(ALICE), "driver", ["sh.unset.plugin.profile.read"], "did:web:unset.sh", true);
    const calls = [
      { operation: "profile.read@2", input: {} },
      { operation: "account.delete@1", input: {} },
      { operation: "sh.unset.plugin.profile.read", input: { did: "not a did" } },
    ];
    expect(await plugins().invoke(ALICE, "driver", { calls })).toEqual({
      ok: true,
      value: [
        { ok: false, error: "undeclared" },
        { ok: false, error: "undeclared" },
        { ok: false, error: "invalid" },
      ],
    });
  });

  test("a plugin cannot claim another member: the installation it runs for decides", async () => {
    await plugins().install(asUser(BOB), "driver", ["sh.unset.plugin.profile.read"], "did:web:unset.sh", true);
    await plugins().install(asUser(CAROL), "driver", [], "did:web:unset.sh", true);
    expect(await plugins().invoke(CAROL, "driver", { calls: [readProfile(BOB)], forge: BOB })).toEqual({
      ok: true,
      value: [denied],
    });
  });

  test("record and projection must both allow: either one revoked stops the next call of a running plugin", async () => {
    const p = plugins();
    const calls = [readProfile(BOB), readProfile(BOB)];
    const runWith = async (after: () => Promise<void>) => {
      await p.install(asUser(ALICE), "driver", ["sh.unset.plugin.profile.read"], "did:web:unset.sh", true);
      let reads = 0;
      core = {
        ...core,
        readProfile: async (_member, profile) => {
          if ((reads += 1) === 1) await after();
          return { did: profile };
        },
      };
      return p.invoke(ALICE, "driver", { calls });
    };
    const firstOnly = { ok: true as const, value: [{ ok: true, value: { did: BOB } }, denied] };
    // The member takes the grant back.
    expect(
      await runWith(async () => void (await p.install(asUser(ALICE), "driver", [], "did:web:unset.sh", true))),
    ).toEqual(firstOnly);
    // The record is disabled while OpenFGA still says yes.
    expect(await runWith(async () => void records.set(`${ALICE}/driver`, { enabled: false, operations: [] }))).toEqual(
      firstOnly,
    );
    // OpenFGA says no while the record still says yes.
    expect(await runWith(() => access.plugins.project(ALICE, "driver", null))).toEqual(firstOnly);
    // Removed while running.
    expect(await runWith(async () => void (await p.remove(asUser(ALICE), "driver")))).toEqual(firstOnly);
    expect(await p.invoke(ALICE, "driver", { calls })).toBeNull();
  });

  test("an unavailable authorizer refuses every call", async () => {
    await plugins().install(asUser(ALICE), "driver", ["sh.unset.plugin.profile.read"], "did:web:unset.sh", true);
    const down = createOpenFgaAuthz({
      url: "http://127.0.0.1:1",
      storeId: "01JAAAAAAAAAAAAAAAAAAAAAAA",
      modelId: "01JAAAAAAAAAAAAAAAAAAAAAAA",
      key: new Secret(key),
      timeoutMs: 200,
      log,
    });
    expect(await plugins(10_000, () => down.authorizer).invoke(ALICE, "driver", { calls: [readProfile()] })).toEqual({
      ok: true,
      value: [{ ok: false, error: "unavailable" }],
    });
  });
});
