import { expect, test } from "bun:test";
import { type Did, parseDid } from "../identity/index.ts";
import { createPlugins, MAX_RUNS_PER_MEMBER, type Manifest, type RunOutcome } from "./index.ts";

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
    runner: { run: () => new Promise<RunOutcome>((done) => held.push(() => done({ ok: true, value: null }))) },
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
