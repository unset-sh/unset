import { describe, expect, test } from "bun:test";
import type { Manifest } from "@unset-sh/plugin-contract";
import { type Did, parseDid } from "../identity/index.ts";
import {
  MAX_CALLS,
  createPlugins,
  MAX_RUNS_PER_MEMBER,
  type InstallationState,
  type PluginPorts,
  RUN_GRACE_MS,
  type RunOutcome,
} from "./index.ts";

const ALICE = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const BOB = parseDid("did:plc:bbbbbbbbbbbbbbbbbbbbbbbb") as Did;
const manifest = { name: "hello", operations: [] } as unknown as Manifest;

test(`a member past ${MAX_RUNS_PER_MEMBER} runs at once is answered unavailable, and others still run`, async () => {
  const held: (() => void)[] = [];
  const plugins = createPlugins({
    catalog: { list: async () => [{ package: "p", manifest, backend: "b", ui: "u" }] },
    packages: { file: async () => "export default () => null;" },
    store: {
      list: async () => new Map(),
      get: async () => ({ enabled: true, operations: [] }),
      save: async () => {},
      remove: async () => {},
    },
    projection: { project: async () => {} },
    runner: {
      timeoutMs: 1_000,
      run: () => new Promise<RunOutcome>((done) => held.push(() => done({ ok: true, value: null }))),
    },
    authorizer: { may: async () => "allow", ready: async () => true },
    core: { readProfile: async () => null },
  });
  const first = Array.from({ length: MAX_RUNS_PER_MEMBER }, () => plugins.invoke(ALICE, "hello", null));
  expect(await plugins.invoke(ALICE, "hello", null)).toEqual({ ok: false, error: "unavailable" });
  const bob = plugins.invoke(BOB, "hello", null);
  await Bun.sleep(0);
  held.splice(0).forEach((release) => release());
  const done: unknown[] = await Promise.all([...first, bob]);
  expect(done).toEqual(Array.from({ length: MAX_RUNS_PER_MEMBER + 1 }, () => ({ ok: true, value: null })));
  // Finished runs free the member's places.
  const again = plugins.invoke(ALICE, "hello", null);
  await Bun.sleep(0);
  held.splice(0).forEach((release) => release());
  expect(await again).toEqual({ ok: true, value: null });
});

describe("a run token", () => {
  const notes = { name: "notes", operations: ["sh.unset.plugin.profile.read"] } as unknown as Manifest;
  let granted: string[] = ["sh.unset.plugin.profile.read"];
  let clock = 0;
  /** A runner that keeps each run's token, and ends the run when `end` is called. */
  const runs: { token: string; end: () => void }[] = [];
  const ports = (): PluginPorts => ({
    catalog: { list: async () => [{ package: "p", manifest: notes, backend: "b", ui: "u" }] },
    packages: { file: async () => "export default () => null;" },
    store: {
      list: async () => new Map(),
      get: async () => ({ enabled: true, operations: granted as InstallationState["operations"] }),
      save: async () => {},
      remove: async () => {},
    },
    projection: { project: async () => {} },
    runner: {
      timeoutMs: 1_000,
      run: (_plugin, _module, _input, token) =>
        new Promise<RunOutcome>((done) => runs.push({ token, end: () => done({ ok: true, value: null }) })),
    },
    authorizer: { may: async () => "allow", ready: async () => true },
    core: { readProfile: async (member) => ({ did: member }) },
    now: () => clock,
  });
  const read = { ok: true, value: { did: ALICE } } as const;
  const denied = { ok: false, error: "denied" } as const;

  test("names who the plugin acts for, and nothing the caller says does", async () => {
    runs.length = 0;
    const plugins = createPlugins(ports());
    const alice = plugins.invoke(ALICE, "notes", null);
    const bob = plugins.invoke(BOB, "notes", null);
    await Bun.sleep(0);
    const [a, b] = runs;
    if (a === undefined || b === undefined) throw new Error("no runs");
    expect(a.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.token).not.toBe(b.token);
    expect(await plugins.call(a.token, "sh.unset.plugin.profile.read", {})).toEqual(read);
    expect(await plugins.call(b.token, "sh.unset.plugin.profile.read", {})).toEqual({ ok: true, value: { did: BOB } });
    expect(await plugins.call("forged", "sh.unset.plugin.profile.read", {})).toEqual(denied);
    expect(await plugins.call(undefined, "sh.unset.plugin.profile.read", {})).toEqual(denied);
    a.end();
    b.end();
    await Promise.all([alice, bob]);
  });

  test("checks each input against the operation's lexicon, and answers only what this Core serves", async () => {
    runs.length = 0;
    const plugins = createPlugins({ ...ports(), core: { readProfile: async () => null } });
    const run = plugins.invoke(ALICE, "notes", null);
    await Bun.sleep(0);
    const [a] = runs;
    if (a === undefined) throw new Error("no run");
    const call = (operation: string, input: unknown) => plugins.call(a.token, operation, input);
    expect(await call("sh.unset.plugin.profile.read", { did: "not a did" })).toEqual({ ok: false, error: "invalid" });
    expect(await call("sh.unset.plugin.profile.read", { did: BOB })).toEqual({ ok: false, error: "not_found" });
    expect(await call("sh.unset.plugin.notify", { text: "hi" })).toEqual({ ok: false, error: "undeclared" });
    a.end();
    await run;
  });

  test("stops answering when its run ends or its deadline passes", async () => {
    runs.length = 0;
    clock = 0;
    const plugins = createPlugins(ports());
    const first = plugins.invoke(ALICE, "notes", null);
    const second = plugins.invoke(ALICE, "notes", null);
    await Bun.sleep(0);
    const [ended, late] = runs;
    if (ended === undefined || late === undefined) throw new Error("no runs");
    ended.end();
    await first;
    expect(await plugins.call(ended.token, "sh.unset.plugin.profile.read", {})).toEqual(denied);
    clock = 1_000 + RUN_GRACE_MS - 1;
    expect(await plugins.call(late.token, "sh.unset.plugin.profile.read", {})).toEqual(read);
    clock = 1_000 + RUN_GRACE_MS;
    expect(await plugins.call(late.token, "sh.unset.plugin.profile.read", {})).toEqual(denied);
    late.end();
    await second;
  });

  test("stops answering once its run has made MAX_CALLS calls", async () => {
    runs.length = 0;
    clock = 0;
    granted = ["sh.unset.plugin.profile.read"];
    const plugins = createPlugins(ports());
    const pending = plugins.invoke(ALICE, "notes", null);
    await Bun.sleep(0);
    const [run] = runs;
    if (run === undefined) throw new Error("no run");
    for (let i = 0; i < MAX_CALLS; i++)
      expect(await plugins.call(run.token, "sh.unset.plugin.profile.read", {})).toEqual(read);
    expect(await plugins.call(run.token, "sh.unset.plugin.profile.read", {})).toEqual(denied);
    run.end();
    await pending;
  });

  test("covers only the operations granted when its run began", async () => {
    runs.length = 0;
    clock = 0;
    granted = [];
    const plugins = createPlugins(ports());
    const pending = plugins.invoke(ALICE, "notes", null);
    await Bun.sleep(0);
    const [run] = runs;
    if (run === undefined) throw new Error("no run");
    granted = ["sh.unset.plugin.profile.read"];
    expect(await plugins.call(run.token, "sh.unset.plugin.profile.read", {})).toEqual(denied);
    run.end();
    await pending;
  });
});
