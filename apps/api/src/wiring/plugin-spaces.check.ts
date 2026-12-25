// What plugins' stored values rely on in a member's own data server (libs/atproto/pds/plugin-spaces.ts), checked against a real PDS:
// one record key in two plugins' spaces is two values, of two writes built on one read a single one lands, and a write
// that was under way when its plugin's values were deleted is refused. The export and each deletion take values over many
// pages, and say so when they did not. Run as libs/atproto/spaces.check.ts is; it fails, not skips,
// without the PDS.
import { describe, expect, test } from "bun:test";
import { sh } from "@unset-sh/lexicons";
import type { Did } from "../shared/identity/index.ts";
import { asUser } from "../shared/identity/test-user.ts";
import { pluginSpacesOf } from "../modules/account/export.ts";
import { createSpaceValues, spaceKeyOf } from "../modules/plugins/space-values.ts";
import { memoryDeletions } from "../modules/plugins/test-ports.ts";
import { newAccount, PDS, pdsCall } from "../libs/atproto/accounts.check.ts";
import { PLUGIN_SPACE } from "../libs/atproto/oauth/scopes.ts";
import { memberClient } from "../libs/atproto/pds/repo-client.ts";
import { createPluginSpaces } from "../libs/atproto/pds/plugin-spaces.ts";
import { applyWrites, context, spaceRecords } from "../libs/atproto/pds/space-client.ts";
import { createMemberRecordsCleanup, ERASED_SPACES, spaceWrite } from "../libs/atproto/pds/space-repo.ts";

const NOTES = { author: "did:web:example.com", name: "notes" };
const FEED = { author: "did:web:example.com", name: "feed" };
const OTHER = { author: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", name: "notes" };
const spaces = createPluginSpaces(pdsCall);
const keyOf = (plugin: typeof NOTES) => spaceKeyOf(plugin) as string;
const always = () => Promise.resolve(true);

/** The real calls, each answered by `answer`, which may `send` it to the server. */
const answeredBy =
  (answer: (path: string, send: () => Promise<Response>, init: RequestInit) => Promise<Response>): typeof pdsCall =>
  (ctx, member, op, options) =>
    pdsCall(
      ctx,
      member,
      (agent, client) => {
        const fetchHandler = (path: string, init: RequestInit) =>
          answer(path, () => client.agent.fetchHandler(path as `/${string}`, init), init);
        return op(agent, memberClient({ fetchHandler }, member));
      },
      options,
    );

/**
 * The erasure's own calls, cut off for good once the server has answered so many of its deletes in a space. Counted for
 * each space, since it goes through several at once.
 */
async function interruptedErasure(did: Did, after = 1) {
  const deletes = new Map<string, number>();
  const cut = answeredBy(async (path, send, init) => {
    if (!path.includes("com.atproto.space.applyWrites")) return send();
    const { space } = JSON.parse(init.body as string) as { space: string };
    const before = deletes.get(space) ?? 0;
    if (before >= after) throw new Error("the process is gone");
    const response = await send();
    if (response.ok) deletes.set(space, before + 1);
    return response;
  });
  const ended = await createMemberRecordsCleanup(cut, undefined, [PLUGIN_SPACE])(did);
  return { ended, deletes: [...deletes.values()] };
}

function valuesOf(ports = spaces, { marked, deletions } = memoryDeletions()) {
  return { marked, ...createSpaceValues({ spaces: ports, deletions, countWrite: always }) };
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

/** The fence of a plugin's space, made with the space when there is none, whatever values there are. */
async function fenceOf(did: Did, plugin: typeof NOTES) {
  const held = (await spaces.readOne(did, keyOf(plugin), "k")) ?? (await spaces.open(did, keyOf(plugin)));
  if (held.fence === null) throw new Error("no fence");
  return { fence: held.fence };
}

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

// What a deletion and an export take for the whole list (libs/atproto/pds/plugin-spaces.ts `valuePages`).
test("the list of values ends with a page without a cursor, with the values and without, and no cursor comes twice", async () => {
  const { did, bearer } = await newAccount();
  const pages = async (limit: number, excludeValues: boolean) => {
    const found: { readonly keys: number; readonly cursor: string | undefined }[] = [];
    do {
      const query = new URLSearchParams({
        space: `at:space/${did}/${PLUGIN_SPACE}/${keyOf(NOTES)}`,
        repo: did,
        collection: sh.unset.plugin.value.$type,
        limit: String(limit),
        excludeValues: String(excludeValues),
      });
      const cursor = found.at(-1)?.cursor;
      if (cursor !== undefined) query.set("cursor", cursor);
      const answer = await fetch(`${PDS}/xrpc/com.atproto.space.listRecords?${query.toString()}`, {
        headers: { authorization: bearer },
      });
      const body = (await answer.json()) as { records: unknown[]; cursor?: string };
      found.push({ keys: body.records.length, cursor: body.cursor });
    } while (found.at(-1)?.cursor !== undefined && found.length < 9);
    const cursors = found.slice(0, -1).map(({ cursor }) => cursor);
    expect(cursors.every((cursor) => cursor !== "")).toBe(true);
    expect(new Set(cursors).size).toBe(cursors.length);
    expect(found.at(-1)?.cursor).toBeUndefined();
    return found.map(({ keys }) => keys);
  };
  const { fence } = await spaces.open(did, keyOf(NOTES));
  for (const excludeValues of [false, true]) expect(await pages(100, excludeValues)).toEqual([0]);
  const puts = [1, 2, 3].map((n) => ({ op: "put", rkey: `k.${n}`, value: { n }, held: false }) as const);
  expect(await spaces.change(did, keyOf(NOTES), fence, puts)).toBe("made");
  for (const excludeValues of [false, true]) {
    expect(await pages(100, excludeValues)).toEqual([3]);
    // The last page is full: another one, with nothing in it, ends the list.
    expect(await pages(3, excludeValues)).toEqual([3, 0]);
    expect(await pages(1, excludeValues)).toEqual([1, 1, 1, 0]);
  }
}, 60_000);

test("a record another app wrote without its value is told in the export, kept from a write, and deleted by its key", async () => {
  const { did } = await newAccount();
  const values = valuesOf();
  expect(await values.store.write(did, NOTES, "k", { n: 1 }, always)).toBe("ok");
  const space = `at:space/${did}/${PLUGIN_SPACE}/${keyOf(NOTES)}`;
  const collection = sh.unset.plugin.value.$type;
  const odd = { op: "create", collection, rkey: "k.odd", record: { $type: collection } } as const;
  const wrote = await pdsCall(context(), did, (_agent, client) => applyWrites(client, space, [spaceWrite(odd)]), {
    idempotent: false,
  });
  expect(wrote.kind).toBe("ok");
  expect(await pluginSpacesOf(values.kept, did)).toEqual([
    {
      space: `${PLUGIN_SPACE}/${keyOf(NOTES)}`,
      available: true,
      records: [{ collection, rkey: "k.k", value: { n: 1 } }],
    },
    { space: `${PLUGIN_SPACE}/${keyOf(NOTES)}`, available: false },
  ]);
  await expect(values.store.read(did, NOTES, "odd")).rejects.toThrow("without its value");
  await expect(values.store.write(did, NOTES, "odd", { n: 2 }, always)).rejects.toThrow("without its value");
  expect(await values.store.write(did, NOTES, "k", { n: 2 }, always)).toBe("ok");
  expect(await values.delete(asUser(did), keyOf(NOTES))).toBe("deleted");
  expect(await recordsOf(did, keyOf(NOTES), collection)).toMatchObject({ kind: "ok", value: [] });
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
  expect(cut.deletes).toEqual([1]);
  expect(cut.ended).not.toBe("ok");
  expect(await recordsOf(did, keyOf(NOTES), sh.unset.fence.$type)).toMatchObject({ kind: "ok", value: [] });

  // The export (kept) has it, and says that deleting it is unfinished.
  const left = { key: keyOf(NOTES), plugin: NOTES, deleting: true, values: { "k.k": { n: 1 } } };
  expect((await values.kept(did)).kept).toEqual([left]);
  // The member adds the plugin again: it is asked to finish the deletion first, and nothing of it reaches the plugin.
  expect(await values.state(did, NOTES)).toBe("deleting");
  for (const key of ["k", "none"]) await expect(values.store.read(did, NOTES, key)).rejects.toThrow("not all deleted");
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

    const left = { key: keyOf(NOTES), plugin: NOTES, deleting: true, values: {} };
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

describe("values over more pages than one", () => {
  /** A page of a listing holds 100, and a batch takes 200 writes. */
  const MANY = 250;
  const rkeys = Array.from({ length: MANY }, (_, n) => `k.${String(n).padStart(3, "0")}`);
  const valuesFrom = (from: string) => Object.fromEntries(rkeys.map((rkey, n) => [rkey, { from, n }]));
  const recordsFrom = (from: string) =>
    rkeys.map((rkey, n) => ({ collection: sh.unset.plugin.value.$type, rkey, value: { from, n } }));

  /** A member with the same keys in two plugins, each with values of its own. */
  async function filled() {
    const { did } = await newAccount();
    for (const plugin of [NOTES, FEED]) {
      const puts = Object.entries(valuesFrom(plugin.name)).map(
        ([rkey, value]) => ({ op: "put", rkey, value, held: false }) as const,
      );
      for (let at = 0; at < puts.length; at += 100) {
        const { fence } = await spaces.open(did, keyOf(plugin));
        expect(await spaces.change(did, keyOf(plugin), fence, puts.slice(at, at + 100))).toBe("made");
      }
    }
    return { did, ...valuesOf() };
  }
  /** What the member's data export holds, its records in the order of their keys. */
  const exported = async (did: Did, { kept }: Pick<ReturnType<typeof valuesOf>, "kept">) =>
    (await pluginSpacesOf(kept, did))
      .map((held) =>
        held.available ? { ...held, records: held.records.toSorted((a, b) => (a.rkey < b.rkey ? -1 : 1)) } : held,
      )
      .toSorted((a, b) => (a.space < b.space ? -1 : 1));
  const spaceOf = (plugin: typeof NOTES, records = recordsFrom(plugin.name)) => ({
    space: `${PLUGIN_SPACE}/${keyOf(plugin)}`,
    available: true,
    records,
  });
  const late = [{ op: "put", rkey: "k.late", value: {}, held: false }] as const;

  test("are all in the export, those of two plugins with the same keys apart", async () => {
    const { did, ...values } = await filled();
    expect(await exported(did, values)).toEqual([spaceOf(FEED), spaceOf(NOTES)]);
    expect(await values.store.read(did, NOTES, "249")).toEqual({ from: "notes", n: 249 });
    expect(await values.store.read(did, FEED, "249")).toEqual({ from: "feed", n: 249 });
  }, 60_000);

  test("are said to be missing from the export when a page after the first is not answered", async () => {
    const { did } = await filled();
    let pages = 0;
    const cut = answeredBy((path, send) => {
      if (!path.includes("listRecords") || !path.includes("cursor=")) return send();
      pages += 1;
      throw new Error("the server is away");
    });
    expect(await exported(did, valuesOf(createPluginSpaces(cut)))).toEqual([{ space: PLUGIN_SPACE, available: false }]);
    expect(pages).toBeGreaterThan(0);
  }, 60_000);

  test("are said to be missing from the export when they are more than one listing may take", async () => {
    const { did } = await newAccount();
    // Only another app can store this much there. A listing takes 16 MiB (libs/atproto/listing.ts).
    const text = "a".repeat(900_000);
    for (let n = 0; n < 20; n += 1) {
      const { fence } = await fenceOf(did, NOTES);
      const put = { op: "put", rkey: `k.${n}`, value: { text }, held: false } as const;
      expect(await spaces.change(did, keyOf(NOTES), fence, [put])).toBe("made");
    }
    expect(await exported(did, valuesOf())).toEqual([{ space: PLUGIN_SPACE, available: false }]);
    // An erasure of the account keeps no page, so it takes them.
    expect(await createMemberRecordsCleanup(pdsCall, undefined, [PLUGIN_SPACE])(did)).toBe("ok");
    expect(await exported(did, valuesOf())).toEqual([]);
  }, 120_000);

  test("are all deleted for one plugin, and the other's with the same keys stay", async () => {
    const { did, ...values } = await filled();
    const under = await spaces.open(did, keyOf(NOTES));
    expect(await values.delete(asUser(did), keyOf(NOTES))).toBe("deleted");
    expect(await spaces.change(did, keyOf(NOTES), under.fence, late)).toBe("superseded");
    expect(await exported(did, values)).toEqual([spaceOf(FEED)]);
    expect(await values.state(did, NOTES)).toBe("none");
  }, 60_000);

  test("are left by a removal, and a write on its way then does not arrive", async () => {
    const { did, ...values } = await filled();
    let removed = false;
    const removal = async () => {
      if (removed) return false;
      removed = true;
      await values.endWrites(did, NOTES);
      // It was asked before the removal, and answered after.
      return true;
    };
    expect(await values.store.write(did, NOTES, "late", {}, removal)).toBe("denied");
    expect(await exported(did, values)).toEqual([spaceOf(FEED), spaceOf(NOTES)]);
  }, 60_000);

  test("that an erasure stopped among are exported, given to no plugin, and gone after the next try", async () => {
    const { did, ...values } = await filled();
    // Of each space, the fence and two pages.
    let cut: Awaited<ReturnType<typeof interruptedErasure>> | undefined;
    const during = async () => {
      cut ??= await interruptedErasure(did, 3);
      return true;
    };
    // This write read the fence before the erasure began, and is sent after it stopped.
    await expect(values.store.write(did, NOTES, "late", {}, during)).rejects.toThrow("not all deleted");
    expect(cut?.deletes).toEqual([3, 3]);
    expect(cut?.ended).not.toMatch(/^ok/);

    const left = await exported(did, values);
    expect(left).toHaveLength(2);
    expect((await values.kept(did)).kept.map(({ deleting }) => deleting)).toEqual([true, true]);
    for (const [at, plugin] of [FEED, NOTES].entries()) {
      const space = left[at];
      const kept = space?.available === true ? space.records.map(({ rkey }) => rkey) : [];
      expect(kept).toHaveLength(MANY - 200);
      expect(space).toEqual(
        spaceOf(
          plugin,
          recordsFrom(plugin.name).filter(({ rkey }) => kept.includes(rkey)),
        ),
      );
      // A key that is left, and one that is gone already.
      const gone = rkeys.find((rkey) => !kept.includes(rkey)) as string;
      for (const rkey of [kept[0] as string, gone])
        await expect(values.store.read(did, plugin, rkey.slice("k.".length))).rejects.toThrow("not all deleted");
    }

    expect(await createMemberRecordsCleanup(pdsCall, undefined, [PLUGIN_SPACE])(did)).toBe("ok");
    expect(await exported(did, values)).toEqual([]);
    for (const plugin of [NOTES, FEED]) {
      expect(await recordsOf(did, keyOf(plugin), sh.unset.plugin.value.$type)).toMatchObject({ kind: "ok", value: [] });
      expect(await values.state(did, plugin)).toBe("none");
    }
  }, 60_000);

  test("that an erasure stopped among are deleted by the member too", async () => {
    const { did, ...values } = await filled();
    await interruptedErasure(did, 3);
    for (const plugin of [NOTES, FEED]) expect(await values.delete(asUser(did), keyOf(plugin))).toBe("deleted");
    expect(values.marked.size).toBe(0);
    expect(await exported(did, values)).toEqual([]);
    expect(await values.store.write(did, NOTES, "new", { n: 2 }, always)).toBe("ok");
    expect(await values.store.read(did, NOTES, rkeys[0]?.slice("k.".length) as string)).toBeUndefined();
  }, 60_000);
});

describe("values that are more than one listing takes", () => {
  // Only another app can store this much there. A listing takes 16 MiB and 10,000 records (libs/atproto/listing.ts).
  const LARGE = { count: 20, text: "a".repeat(900_000), perBatch: 1 };
  const MANY = { count: 10_100, text: "", perBatch: 190 };
  const key = keyOf(NOTES);
  const late = [{ op: "put", rkey: "k.late", value: {}, held: false }] as const;

  async function full({ count, text, perBatch }: typeof LARGE) {
    const { did } = await newAccount();
    const puts = Array.from(
      { length: count },
      (_, n) => ({ op: "put", rkey: `k.${n}`, value: { text }, held: false }) as const,
    );
    for (let at = 0; at < count; at += perBatch) {
      const { fence } = await fenceOf(did, NOTES);
      expect(await spaces.change(did, key, fence, puts.slice(at, at + perBatch))).toBe("made");
    }
    await expect(spaces.read(did, key)).rejects.toThrow("plugin space");
    return did;
  }
  const left = (did: Did) =>
    pdsCall(
      context(),
      did,
      async (_agent, client) => {
        let records = 0;
        const all = { memory: Infinity, records: 100_000 };
        const space = `at:space/${did}/${PLUGIN_SPACE}/${key}`;
        for await (const page of spaceRecords(client, space, sh.unset.plugin.value.$type, all, true))
          records += page.length;
        return records;
      },
      { idempotent: true },
    );

  test.each([
    ["in bytes", LARGE],
    ["in number", MANY],
  ])(
    "%s are listed, stay when the plugin is removed, and are deleted when the member asks",
    async (_what, much) => {
      const did = await full(much);
      const asked: string[] = [];
      const watched = answeredBy((path, send) => (asked.push(path), send()));
      const values = valuesOf(createPluginSpaces(watched));
      const beforeRemoval = await fenceOf(did, NOTES);
      await values.endWrites(did, NOTES);
      expect(await spaces.change(did, key, beforeRemoval.fence, late)).toBe("superseded");
      expect(await left(did)).toMatchObject({ kind: "ok", value: much.count });
      expect(await values.state(did, NOTES)).toBe("kept");
      expect(await values.listed(did)).toEqual({ listed: [{ key, plugin: NOTES, deleting: false }], next: undefined });

      const beforeDeletion = await fenceOf(did, NOTES);
      expect(await values.delete(asUser(did), key)).toBe("deleted");
      expect(await spaces.change(did, key, beforeDeletion.fence, late)).toBe("superseded");
      expect(await left(did)).toMatchObject({ kind: "ok", value: 0 });
      expect(values.marked.size).toBe(0);
      expect(await values.state(did, NOTES)).toBe("none");
      expect(await values.listed(did)).toEqual({ listed: [], next: undefined });
      const ofValues = asked.filter((path) => path.includes(sh.unset.plugin.value.$type));
      expect(ofValues.length).toBeGreaterThan(0);
      for (const path of ofValues) expect(path).toMatch(/space\.listRecords\?.*excludeValues=true/);
      expect(await values.store.write(did, NOTES, "new", { n: 2 }, always)).toBe("ok");
    },
    240_000,
  );

  test("stay on record as being deleted when a rate limit stops it, and asking again deletes the rest", async () => {
    const did = await full(MANY);
    const deletions = memoryDeletions();
    let batches = 0;
    const limited = answeredBy(async (path, send) => {
      if (!path.includes("applyWrites")) return send();
      batches += 1;
      return batches > 1 ? Response.json({ error: "RateLimitExceeded" }, { status: 429 }) : send();
    });
    const under = await fenceOf(did, NOTES);
    const slowed = valuesOf(createPluginSpaces(limited), deletions);
    await expect(slowed.delete(asUser(did), key)).rejects.toThrow("plugin space");
    expect(batches).toBe(2);

    const values = valuesOf(spaces, deletions);
    expect(await left(did)).toMatchObject({ kind: "ok", value: MANY.count - 190 });
    expect(await values.state(did, NOTES)).toBe("deleting");
    expect(await values.listed(did)).toEqual({ listed: [{ key, plugin: NOTES, deleting: true }], next: undefined });
    await expect(values.store.read(did, NOTES, "0")).rejects.toThrow("being deleted");
    expect(await spaces.change(did, key, under.fence, late)).toBe("superseded");

    expect(await values.delete(asUser(did), key)).toBe("deleted");
    expect(await left(did)).toMatchObject({ kind: "ok", value: 0 });
    expect(deletions.marked.size).toBe(0);
  }, 240_000);
});
