// The plugin boundary end to end: the API's plugins domain and runner client, the plugin runner (apps/plugin-runner) as
// its own process with real containers (DOCKER_SOCKET, default /var/run/docker.sock), and a real OpenFGA server with
// packages/authz's model (FGA_URL, FGA_KEY). The installation record is a Map here; adapters/postgres tests the real
// one, and apps/plugin-runner tests each container's limits. Fails, never skips, without Docker or OpenFGA.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import {
  type CatalogEntry,
  type CoreOperations,
  createPlugins,
  type InstallationState,
  type InstallationStore,
  type Manifest,
  parseManifest,
} from "../../domains/plugins/index.ts";
import { Secret } from "@unset-sh/server-kit";
import { createLogger } from "../../shared/log/index.ts";
import { createOpenFgaAuthz } from "../openfga/index.ts";
import { createPluginRunner } from "./index.ts";

const url = process.env.FGA_URL ?? "http://127.0.0.1:8080";
const key = process.env.FGA_KEY ?? "local-only-key";
const RUNNER = join(import.meta.dirname, "../../../../plugin-runner/src/main.ts");
const WRITE_MODEL = join(import.meta.dirname, "../../../../../packages/authz/src/openfga/write-model.ts");
const RUN_JS = join(import.meta.dirname, "../../../../../packages/plugin-sdk/run.js");
const FIXTURES = join(import.meta.dirname, "plugin-fixtures");
const BASE = "oven/bun:1.4.5-distroless@sha256:3a210956422ad81cf7532e1fc1f2eb9275d6ef4c2337a9d25d530f798e80726a";

const ALICE = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const BOB = parseDid("did:plc:bbbbbbbbbbbbbbbbbbbbbbbb") as Did;
const CAROL = parseDid("did:plc:cccccccccccccccccccccccc") as Did;

const log = createLogger({ service: "backend", commit: "a".repeat(40), env: "test", write: () => {} });
let access: ReturnType<typeof createOpenFgaAuthz>;
let catalog: CatalogEntry[] = [];
const port = 20_000 + Math.floor(Math.random() * 20_000);
let runnerProcess: ReturnType<typeof Bun.spawn> | undefined;
const records = new Map<string, InstallationState>();
const store: InstallationStore = {
  list: async (did) =>
    new Map([...records].filter(([k]) => k.startsWith(`${did}/`)).map(([k, v]) => [k.split("/")[1] ?? "", v])),
  get: async (did, plugin) => records.get(`${did}/${plugin}`) ?? null,
  save: async (did, plugin, state) => void records.set(`${did}/${plugin}`, state),
  remove: async (did, plugin) => void records.delete(`${did}/${plugin}`),
};
let core: CoreOperations = {
  readProfile: async (_member, profile) => ({ profile }),
};

/** Builds a fixture into an image the way a plugin's Dockerfile does, and answers its id (sha256:…). */
const build = async (fixture: string): Promise<string> => {
  const context = await mkdtemp(join(tmpdir(), "plugin-"));
  try {
    await cp(join(FIXTURES, fixture), join(context, "plugin"), { recursive: true });
    await cp(RUN_JS, join(context, "run.js"));
    await writeFile(join(context, "Dockerfile"), `FROM ${BASE}\nCOPY run.js /core/run.js\nCOPY plugin/ /plugin/\n`);
    const built = Bun.spawnSync(["docker", "build", "-q", context]);
    if (built.exitCode !== 0) throw new Error(`docker build failed: ${built.stderr.toString()}`);
    return built.stdout.toString().trim();
  } finally {
    await rm(context, { recursive: true, force: true });
  }
};

const plugins = (timeoutMs = 10_000, authorizer = () => access.authorizer) =>
  createPlugins({
    catalog: { list: async () => catalog },
    store,
    projection: access.plugins,
    runner: createPluginRunner({ url: `http://127.0.0.1:${port}`, timeoutMs, fetch }),
    authorizer: authorizer(),
    core: { readProfile: (m, p) => core.readProfile(m, p) },
  });

const readProfile = (did?: string) => ({ operation: "profile.read@1", input: did === undefined ? {} : { did } });
const denied = { ok: false, error: "denied" };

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

  runnerProcess = Bun.spawn(["bun", RUNNER], {
    env: {
      PATH: process.env.PATH ?? "",
      LISTEN_PORT: String(port),
      DOCKER_SOCKET: process.env.DOCKER_SOCKET ?? "/var/run/docker.sock",
    },
    stdout: "ignore",
  });
  for (let tries = 0; ; tries += 1) {
    if ((await fetch(`http://127.0.0.1:${port}/health`).catch(() => null))?.ok === true) break;
    if (tries > 50) throw new Error("the plugin runner did not start");
    await Bun.sleep(100);
  }
  const runner = createPluginRunner({ url: `http://127.0.0.1:${port}`, timeoutMs: 10_000, fetch });
  catalog = await Promise.all(
    ["driver"].map(async (fixture) => {
      const image = await build(fixture);
      const manifest = parseManifest(JSON.parse((await runner.file(image, "manifest.json")) ?? "null"));
      if ("refused" in manifest) throw new Error(`${fixture}: manifest refused (${manifest.refused})`);
      return { image, manifest };
    }),
  );
}, 120_000);

afterAll(() => runnerProcess?.kill());

describe("a plugin's manifest", () => {
  test("names an exact version, this Core contract, known operations and files inside the package", () => {
    const valid: Manifest = {
      name: "notes",
      version: "1.2.3",
      core: 1,
      title: "Notes",
      description: "Keeps notes.",
      operations: ["profile.read@1"],
      backend: "backend.js",
      ui: "ui.html",
    };
    expect(parseManifest(valid)).toEqual(valid);
    expect(parseManifest({ ...valid, version: "^1.2.3" })).toEqual({ refused: "version" });
    expect(parseManifest({ ...valid, core: 2 })).toEqual({ refused: "core" });
    expect(parseManifest({ ...valid, operations: ["account.delete@1"] })).toEqual({ refused: "operations" });
    expect(parseManifest({ ...valid, backend: "../api/main.js" })).toEqual({ refused: "backend" });
    expect(parseManifest({ ...valid, ui: "ui.js" })).toEqual({ refused: "ui" });
    expect(parseManifest({ ...valid, title: "A\nB" })).toEqual({ refused: "title" });
    expect(parseManifest({ ...valid, name: "Notes!" })).toEqual({ refused: "name" });
  });
});

describe("the plugin boundary", () => {
  test("a plugin runs only once installed, and calls only what the member granted and may do", async () => {
    const p = plugins();
    const calls = [readProfile(), readProfile(BOB), readProfile(CAROL)];
    expect(await p.invoke(ALICE, "driver", { calls })).toBeNull();
    expect(await p.install(ALICE, "driver", ["account.delete@1" as "profile.read@1"])).toEqual({
      ok: false,
      reason: "not_requested",
    });
    expect(await p.install(ALICE, "nope", [])).toEqual({ ok: false, reason: "unknown" });
    expect(await p.install(ALICE, "driver", [])).toEqual({ ok: true });
    expect(await p.invoke(ALICE, "driver", { calls })).toEqual({ ok: true, value: [denied, denied, denied] });
    expect(await p.install(ALICE, "driver", ["profile.read@1"])).toEqual({ ok: true });
    // Her own and Bob's public profile; Carol's is Carol's alone, grant or not.
    expect(await p.invoke(ALICE, "driver", { calls })).toEqual({
      ok: true,
      value: [{ ok: true, value: { profile: ALICE } }, { ok: true, value: { profile: BOB } }, denied],
    });
    expect((await p.list(ALICE)).find((e) => e.manifest.name === "driver")?.installation).toEqual({
      enabled: true,
      operations: ["profile.read@1"],
    });
  });

  test("an operation Core does not offer is refused, and bad input is invalid", async () => {
    await plugins().install(ALICE, "driver", ["profile.read@1"]);
    const calls = [
      { operation: "profile.read@2", input: {} },
      { operation: "account.delete@1", input: {} },
      { operation: "profile.read@1", input: { did: "not a did" } },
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
    await plugins().install(BOB, "driver", ["profile.read@1"]);
    await plugins().install(CAROL, "driver", []);
    expect(await plugins().invoke(CAROL, "driver", { calls: [readProfile(BOB)], forge: BOB })).toEqual({
      ok: true,
      value: [denied],
    });
  });

  test("record and projection must both allow: either one revoked stops the next call of a running plugin", async () => {
    const p = plugins();
    const calls = [readProfile(BOB), readProfile(BOB)];
    const runWith = async (after: () => Promise<void>) => {
      await p.install(ALICE, "driver", ["profile.read@1"]);
      let reads = 0;
      core = {
        ...core,
        readProfile: async (_member, profile) => {
          if ((reads += 1) === 1) await after();
          return { profile };
        },
      };
      return p.invoke(ALICE, "driver", { calls });
    };
    const firstOnly = { ok: true as const, value: [{ ok: true, value: { profile: BOB } }, denied] };
    // The member takes the grant back.
    expect(await runWith(async () => void (await p.install(ALICE, "driver", [])))).toEqual(firstOnly);
    // The record is disabled while OpenFGA still says yes.
    expect(await runWith(async () => void records.set(`${ALICE}/driver`, { enabled: false, operations: [] }))).toEqual(
      firstOnly,
    );
    // OpenFGA says no while the record still says yes.
    expect(await runWith(() => access.plugins.project(ALICE, "driver", null))).toEqual(firstOnly);
    // Removed while running.
    expect(await runWith(() => p.remove(ALICE, "driver"))).toEqual(firstOnly);
    expect(await p.invoke(ALICE, "driver", { calls })).toBeNull();
  });

  test("an unavailable authorizer refuses every call", async () => {
    await plugins().install(ALICE, "driver", ["profile.read@1"]);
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
