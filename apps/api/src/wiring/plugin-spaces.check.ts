// What plugins' stored values rely on in a member's own data server (libs/atproto/pds/plugin-spaces.ts), checked against a real PDS:
// one record key in two plugins' spaces is two values, of two writes built on one read a single one lands, and a write
// that was under way when its plugin's values were deleted is refused. Run as libs/atproto/spaces.check.ts is; it fails, not skips,
// without the PDS.
import { expect, test } from "bun:test";
import { sh } from "@unset-sh/lexicons";
import type { Did } from "../shared/identity/index.ts";
import { asUser } from "../shared/identity/test-user.ts";
import { createSpaceValues, spaceKeyOf } from "../modules/plugins/space-values.ts";
import { memoryDeletions } from "../modules/plugins/test-ports.ts";
import { newAccount, PDS, pdsCall } from "../libs/atproto/accounts.check.ts";
import { PLUGIN_SPACE } from "../libs/atproto/oauth/scopes.ts";
import { memberClient } from "../libs/atproto/pds/repo-client.ts";
import { createPluginSpaces } from "../libs/atproto/pds/plugin-spaces.ts";
import { applyWrites, context, spaceRecords } from "../libs/atproto/pds/space-client.ts";
import { createMemberRecordsCleanup, ERASED_SPACES } from "../libs/atproto/pds/space-repo.ts";

const NOTES = { author: "did:web:example.com", name: "notes" };
const FEED = { author: "did:web:example.com", name: "feed" };
const OTHER = { author: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", name: "notes" };
const spaces = createPluginSpaces(pdsCall);
const keyOf = (plugin: typeof NOTES) => spaceKeyOf(plugin) as string;
const always = () => Promise.resolve(true);

/** The erasure's own calls, cut off for good once the server has answered the first of its deletes. */
async function interruptedErasure(did: Did) {
  let deletes = 0;
  const cut: typeof pdsCall = (ctx, member, op, options) =>
    pdsCall(
      ctx,
      member,
      (agent, client) =>
        op(
          agent,
          memberClient(
            {
              fetchHandler: async (path, init) => {
                if (deletes > 0) throw new Error("the process is gone");
                const response = await client.agent.fetchHandler(path, init);
                if (path.includes("com.atproto.space.applyWrites") && response.ok) deletes += 1;
                return response;
              },
            },
            member,
          ),
        ),
      options,
    );
  const ended = await createMemberRecordsCleanup(cut, undefined, [PLUGIN_SPACE])(did);
  return { ended, deletes };
}

function valuesOf(ports = spaces) {
  const { marked, deletions } = memoryDeletions();
  const installations = { list: () => Promise.resolve(new Map()) };
  return { marked, ...createSpaceValues({ spaces: ports, deletions, installations, countWrite: always }) };
}

const recordsOf = (did: Did, key: string, collection: string) =>
  pdsCall(
    context(),
    did,
    async (_agent, client) => {
      const found: string[] = [];
      for await (const page of spaceRecords(client, `at:space/${did}/${PLUGIN_SPACE}/${key}`, collection))
        found.push(...page.map(({ rkey }) => rkey as string));
      return found;
    },
    { idempotent: true },
  );

test("one key in two plugins, and in two authors' plugins of one name, holds a value for each", async () => {
  const { did } = await newAccount();
  const values = valuesOf();
  for (const plugin of [NOTES, FEED, OTHER])
    expect(await values.store.write(did, plugin, "k", { from: keyOf(plugin) }, always)).toBe("ok");
  expect(await values.store.write(did, NOTES, "k", { from: "again" }, always)).toBe("ok");
  expect(await values.store.read(did, NOTES, "k")).toEqual({ from: "again" });
  expect(await values.store.read(did, FEED, "k")).toEqual({ from: keyOf(FEED) });
  expect(await values.store.read(did, OTHER, "k")).toEqual({ from: keyOf(OTHER) });
  expect(await values.store.read(did, FEED, "other")).toBeUndefined();
  expect((await values.kept(did)).kept.map(({ key }) => key).toSorted()).toEqual(
    [FEED, NOTES, OTHER].map(keyOf).toSorted(),
  );
}, 60_000);

test("of writes that read the same values one lands, and the others are told so", async () => {
  const { did } = await newAccount();
  // The first ones make the space, its fence and the value at the same time.
  const [opened] = await Promise.all([1, 2, 3].map(() => spaces.open(did, keyOf(NOTES))));
  if (opened === undefined) throw new Error("not opened");
  const put = (n: number) =>
    spaces.change(did, keyOf(NOTES), opened.fence, [{ op: "put", rkey: `k.${n}`, value: { n }, held: false }]);
  const said = await Promise.all([put(1), put(2), put(3)]);
  expect(said.toSorted()).toEqual(["made", "superseded", "superseded"]);
  expect((await spaces.read(did, keyOf(NOTES)))?.values.size).toBe(1);
}, 60_000);

test("a write under way when the plugin's values are deleted is refused, and the fence stays", async () => {
  const { did } = await newAccount();
  const values = valuesOf();
  await values.store.write(did, NOTES, "k", { n: 1 }, always);
  await values.store.write(did, FEED, "k", { n: 1 }, always);
  const before = await spaces.open(did, keyOf(NOTES));
  expect(await values.delete(asUser(did), keyOf(NOTES))).toBe("deleted");
  expect(
    await spaces.change(did, keyOf(NOTES), before.fence, [{ op: "put", rkey: "k.late", value: {}, held: false }]),
  ).toBe("superseded");
  expect(values.marked.size).toBe(0);
  expect(await recordsOf(did, keyOf(NOTES), sh.unset.plugin.value.$type)).toMatchObject({ kind: "ok", value: [] });
  const fence = await recordsOf(did, keyOf(NOTES), sh.unset.fence.$type);
  expect(fence.kind === "ok" ? fence.value : []).toContain("first");
  expect((await values.kept(did)).kept.map(({ key }) => key)).toEqual([keyOf(FEED)]);
  expect(await values.delete(asUser(did), "never:did:web:example.com")).toBe("not_found");
}, 60_000);

test("deleting what unset saved empties the plugins' spaces too, once sign-in asks for them", async () => {
  const { did } = await newAccount();
  const values = valuesOf();
  await values.store.write(did, NOTES, "k", { n: 1 }, always);
  expect(await createMemberRecordsCleanup(pdsCall, undefined, [PLUGIN_SPACE])(did)).toBe("ok");
  expect((await values.kept(did)).kept).toEqual([]);
  expect(await recordsOf(did, keyOf(NOTES), sh.unset.fence.$type)).toMatchObject({ kind: "ok" });
}, 60_000);

test("what an erasure that stopped half way left is exported, given to no plugin, and deleted by the next try", async () => {
  const { did } = await newAccount();
  const values = valuesOf();
  await values.store.write(did, NOTES, "k", { n: 1 }, always);
  const under = await spaces.open(did, keyOf(NOTES));
  const cut = await interruptedErasure(did);
  expect(cut.deletes).toBe(1);
  expect(cut.ended).not.toBe("ok");
  expect(await recordsOf(did, keyOf(NOTES), sh.unset.fence.$type)).toMatchObject({ kind: "ok", value: [] });

  // The export (kept) has it, and says that deleting it is unfinished.
  const left = { key: keyOf(NOTES), plugin: NOTES, deleting: true, installed: false, values: { "k.k": { n: 1 } } };
  expect((await values.kept(did)).kept).toEqual([left]);
  // The member adds the plugin again: it is asked to finish the deletion first, and nothing of it reaches the plugin.
  expect(await values.state(did, NOTES)).toBe("deleting");
  await expect(values.store.read(did, NOTES, "k")).rejects.toThrow("not all deleted");
  await expect(values.store.write(did, NOTES, "new", { n: 2 }, always)).rejects.toThrow("not all deleted");
  await expect(spaces.open(did, keyOf(NOTES))).rejects.toThrow("not all deleted");
  expect((await values.kept(did)).kept).toEqual([left]);
  const late = [{ op: "put", rkey: "k.late", value: {}, held: false }] as const;
  expect(await spaces.change(did, keyOf(NOTES), under.fence, late)).toBe("superseded");

  expect(await createMemberRecordsCleanup(pdsCall, undefined, [PLUGIN_SPACE])(did)).toBe("ok");
  expect((await values.kept(did)).kept).toEqual([]);
  expect(await values.state(did, NOTES)).toBe("none");
  expect(await values.store.write(did, NOTES, "new", { n: 2 }, always)).toBe("ok");
  expect(await values.store.read(did, NOTES, "k")).toBeUndefined();
}, 60_000);

test("a member who came back deletes what an interrupted erasure left themselves, and the plugin starts empty", async () => {
  const { did } = await newAccount();
  const values = valuesOf();
  await values.store.write(did, NOTES, "k", { n: 1 }, always);
  const under = await spaces.open(did, keyOf(NOTES));
  await interruptedErasure(did);
  expect(await values.delete(asUser(did), keyOf(NOTES))).toBe("deleted");
  expect(values.marked.size).toBe(0);
  expect((await values.kept(did)).kept).toEqual([]);
  const late = [{ op: "put", rkey: "k.late", value: {}, held: false }] as const;
  expect(await spaces.change(did, keyOf(NOTES), under.fence, late)).toBe("superseded");
  expect(await values.store.write(did, NOTES, "new", { n: 2 }, always)).toBe("ok");
  expect((await values.kept(did)).kept.map((kept) => kept.values)).toEqual([{ "k.new": { n: 2 } }]);
}, 60_000);

/** What takes a plugin's values and its fence besides the plugin's own deletion. */
const OTHER_WAYS = {
  // As when the account's deletion then stops: the account, and what is on record about it, stays.
  "an erasure that stopped at a later space": async (did: Did) => {
    let emptied = false;
    const cut: typeof pdsCall = (ctx, member, op, options) =>
      pdsCall(
        ctx,
        member,
        (agent, client) =>
          op(
            agent,
            memberClient(
              {
                fetchHandler: (path, init) => {
                  const listed = path.includes("listSpaces") ? decodeURIComponent(path) : undefined;
                  if (emptied && listed?.includes(PLUGIN_SPACE) === false) throw new Error("the server is away");
                  emptied ||= listed?.includes(PLUGIN_SPACE) === true;
                  return client.agent.fetchHandler(path, init);
                },
              },
              member,
            ),
          ),
        options,
      );
    const types: typeof ERASED_SPACES = [PLUGIN_SPACE, ...ERASED_SPACES.filter((type) => type !== PLUGIN_SPACE)];
    expect(await createMemberRecordsCleanup(cut, undefined, types)(did)).toBe("failed");
  },
  "another app that deleted the records": async (did: Did) => {
    const space = `at:space/${did}/${PLUGIN_SPACE}/${keyOf(NOTES)}`;
    for (const collection of [sh.unset.fence.$type, sh.unset.plugin.value.$type]) {
      const found = await recordsOf(did, keyOf(NOTES), collection);
      const writes = (found.kind === "ok" ? found.value : []).map((rkey) => ({
        $type: "com.atproto.space.applyWrites#delete",
        collection,
        rkey,
      }));
      const sent = await pdsCall(context(), did, (_agent, client) => applyWrites(client, space, writes as never), {
        idempotent: false,
      });
      expect(sent.kind).toBe("ok");
    }
  },
  "another app that deleted the space": async (did: Did) => {
    const { bearer } = tokens.get(did) as { bearer: string };
    const answer = await fetch(`${PDS}/xrpc/com.atproto.space.deleteSpace`, {
      method: "POST",
      headers: { authorization: bearer, "content-type": "application/json" },
      body: JSON.stringify({ space: `at:space/${did}/${PLUGIN_SPACE}/${keyOf(NOTES)}` }),
    });
    expect(answer.status).toBe(200);
  },
};
const tokens = new Map<Did, { readonly bearer: string }>();

test.each(Object.entries(OTHER_WAYS))(
  "a deletion that stopped is finished by asking again after %s",
  async (_what, empty) => {
    const account = await newAccount();
    const { did } = account;
    tokens.set(did, account);
    const values = valuesOf();
    await values.store.write(did, NOTES, "k", { n: 1 }, always);
    const under = await spaces.open(did, keyOf(NOTES));
    const answers = [true, false];
    const stopped = values.delete(asUser(did), keyOf(NOTES), () => Promise.resolve(answers.shift() === true));
    await expect(stopped).rejects.toThrow("not deleted in time");
    await empty(did);
    expect(await spaces.read(did, keyOf(NOTES))).toBeNull();
    expect(await values.state(did, NOTES)).toBe("deleting");

    const left = { key: keyOf(NOTES), plugin: NOTES, deleting: true, installed: false, values: {} };
    expect((await values.kept(did)).kept).toEqual([left]);
    expect(await values.delete(asUser(did), keyOf(NOTES))).toBe("deleted");
    expect(values.marked.size).toBe(0);
    expect((await values.kept(did)).kept).toEqual([]);
    expect(await values.state(did, NOTES)).toBe("none");
    const late = [{ op: "put", rkey: "k.late", value: {}, held: false }] as const;
    expect(await spaces.change(did, keyOf(NOTES), under.fence, late)).toBe("superseded");
    expect(await values.store.write(did, NOTES, "new", { n: 2 }, always)).toBe("ok");
    expect((await values.kept(did)).kept.map((kept) => kept.values)).toEqual([{ "k.new": { n: 2 } }]);
  },
  60_000,
);

test("a deletion that a later one overtook leaves what the plugin stored since", async () => {
  const { did } = await newAccount();
  let overtake: (() => Promise<void>) | undefined;
  const values = valuesOf({
    ...spaces,
    change: async (...args) => {
      const first = overtake;
      overtake = undefined;
      await first?.();
      return spaces.change(...args);
    },
  });
  await values.store.write(did, NOTES, "k", { n: 1 }, always);
  overtake = async () => {
    expect(await values.delete(asUser(did), keyOf(NOTES))).toBe("deleted");
    expect(await values.store.write(did, NOTES, "new", { n: 2 }, always)).toBe("ok");
  };
  expect(await values.delete(asUser(did), keyOf(NOTES))).toBe("deleted");
  expect(values.marked.size).toBe(0);
  expect((await values.kept(did)).kept.map((kept) => kept.values)).toEqual([{ "k.new": { n: 2 } }]);
}, 60_000);
