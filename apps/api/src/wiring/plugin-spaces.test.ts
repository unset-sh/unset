// What a member is told of their plugins' stored values while their data server does not say where its list of them
// ends. @atproto/pds 0.6.0 always does: its last page has no cursor (dist/api/com/atproto/space/listRecords.js, shown on
// a real one by ./plugin-spaces.check.ts). Another server's list may end otherwise, and then it is not known to be whole.
import { describe, expect, test } from "bun:test";
import { sh } from "@unset-sh/lexicons";
import { createPdsCall } from "../libs/atproto/pds/pds-call.ts";
import { createPluginSpaces } from "../libs/atproto/pds/plugin-spaces.ts";
import { pluginSpacesOf } from "../modules/account/export.ts";
import { createSpaceValues, spaceKeyOf } from "../modules/plugins/space-values.ts";
import { memoryDeletions } from "../modules/plugins/test-ports.ts";
import type { Did } from "../shared/identity/index.ts";
import { asUser } from "../shared/identity/test-user.ts";
import type { Logger } from "../shared/log/index.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const NOTES = { author: "did:web:example.com", name: "notes" };
const KEY = spaceKeyOf(NOTES) as string;
const SPACE = `at:space/${DID}/sh.unset.space.plugin/${KEY}`;
const VALUE = sh.unset.plugin.value.$type;
const FENCE = sh.unset.fence.$type;
const CID = "bafyreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy";

/** What the page after the last key it names has for a cursor, asked with `cursor`. */
type Ending = (cursor: string | null) => string | undefined;

/**
 * A data server with `named` and `unnamed` stored for one plugin: its list names only the first, and ends with `ending`.
 * With `spaces`, its list of spaces names those many and ends so instead.
 */
function pluginData({
  named,
  unnamed = [],
  ending,
  spaces,
  unfenced = false,
  others = {},
}: {
  named: string[];
  unnamed?: string[];
  ending: Ending;
  spaces?: number;
  unfenced?: boolean;
  /** Records another app wrote, whole; undefined for one that the data server names without its record. */
  others?: Record<string, unknown>;
}) {
  const records = new Map<string, unknown>(unfenced ? [] : [[`${FENCE}/first`, { $type: FENCE }]]);
  for (const key of [...named, ...unnamed]) records.set(`${VALUE}/${key}`, { $type: VALUE, value: { key } });
  for (const [key, record] of Object.entries(others)) records.set(`${VALUE}/${key}`, record);
  /** Set, the list of fence records leaves out those `cut` says yes to, and ends as `ending` says. */
  const fence: { cut?: (rkey: string) => boolean } = {};
  const fetchHandler = (path: string, init: RequestInit): Promise<Response> => {
    const { pathname, searchParams } = new URL(path, "https://pds.example");
    switch (pathname.slice("/xrpc/com.atproto.space.".length)) {
      case "listSpaces":
        return Promise.resolve(
          Response.json({
            spaces: searchParams.has("cursor") ? [] : [{ space: SPACE }].slice(0, spaces),
            cursor: spaces === undefined ? undefined : ending(searchParams.get("cursor")),
          }),
        );
      case "getSpace":
        return Promise.resolve(Response.json({ space: SPACE, policy: { $type: "com.atproto.personalspace.policy" } }));
      case "listRecords": {
        const collection = searchParams.get("collection") as string;
        const cursor = searchParams.get("cursor");
        const listed = [...records].flatMap(([at, value]) => {
          const [type, rkey] = at.split("/") as [string, string];
          const isLeftOut = type === FENCE ? fence.cut?.(rkey) === true : unnamed.includes(rkey);
          return type === collection && !isLeftOut ? [{ collection, rkey, cid: CID, value }] : [];
        });
        const isUnclear = collection === FENCE ? fence.cut !== undefined : spaces === undefined;
        const next = isUnclear ? ending(cursor) : undefined;
        return Promise.resolve(Response.json({ records: cursor === null || isUnclear ? listed : [], cursor: next }));
      }
      case "getRecord": {
        const at = `${searchParams.get("collection")}/${searchParams.get("rkey")}`;
        if (!records.has(at)) return Promise.resolve(Response.json({ error: "RecordNotFound" }, { status: 400 }));
        return Promise.resolve(Response.json({ cid: CID, value: records.get(at) }));
      }
      case "applyWrites": {
        const { writes } = JSON.parse(init.body as string) as {
          writes: { $type: string; collection: string; rkey: string; value?: unknown }[];
        };
        // The whole batch, as a PDS does.
        if (
          writes.some(
            ({ $type, collection, rkey }) => $type.endsWith("#delete") && !records.has(`${collection}/${rkey}`),
          )
        )
          return Promise.resolve(Response.json({ error: "RecordNotFound" }, { status: 400 }));
        for (const { $type, collection, rkey, value } of writes)
          if ($type.endsWith("#delete")) records.delete(`${collection}/${rkey}`);
          else records.set(`${collection}/${rkey}`, value);
        return Promise.resolve(Response.json({ results: [] }));
      }
      default:
        throw new Error(`not asked for here: ${pathname}`);
    }
  };
  const { pdsCall } = createPdsCall({
    client: { restore: () => Promise.resolve({ fetchHandler }) },
    attempt: (use) => use(),
    forgetGrant: () => Promise.resolve(),
    tokenSetRemains: () => Promise.resolve(true),
    log: { warn: () => undefined } as unknown as Logger,
    spaceOpen: () => Promise.resolve(),
  });
  const { marked, deletions } = memoryDeletions();
  const plugins = createPluginSpaces(pdsCall);
  const values = createSpaceValues({
    spaces: plugins,
    deletions,
    countWrite: () => Promise.resolve(true),
  });
  return {
    marked,
    deletions,
    values,
    fence,
    plugins,
    left: () => [...records.keys()].filter((at) => at.startsWith(VALUE)).map((at) => at.slice(VALUE.length + 1)),
    record: (rkey: string) => records.get(`${VALUE}/${rkey}`),
    exported: () => pluginSpacesOf(values.kept, DID),
  };
}

const NOT_ALL: Awaited<ReturnType<typeof pluginSpacesOf>> = [{ space: "sh.unset.space.plugin", available: false }];

describe("a plugin's stored values", () => {
  test("are deleted and exported whole where the list ends without a cursor", async () => {
    const held = pluginData({ named: ["k.a", "k.b"], ending: () => undefined });
    expect(await held.exported()).toMatchObject([{ available: true, records: [{ rkey: "k.a" }, { rkey: "k.b" }] }]);
    expect(await held.values.delete(asUser(DID), KEY)).toBe("deleted");
    expect([held.left(), held.marked.size]).toEqual([[], 0]);
    expect(await held.exported()).toEqual([]);
  });

  describe.each<[string, unknown]>([
    ["has no value in it", { $type: VALUE }],
    ["is no object", "text"],
    ["the data server names without its content", undefined],
  ])("beside a record of another app that %s", (_what, odd) => {
    const space = `sh.unset.space.plugin/${KEY}`;
    const some = { space, available: false } as const;
    const beside = (named: string[], more = {}) =>
      pluginData({ named, others: { "k.odd": odd }, ending: () => undefined, ...more });

    test("are exported, and some of that plugin's are said to be missing", async () => {
      const records = [{ collection: VALUE, rkey: "k.a", value: { key: "k.a" } }];
      expect(await beside(["k.a"]).exported()).toEqual([{ space, available: true, records }, some]);
      expect(await beside([]).exported()).toEqual([some]);
      expect(await beside([], { unfenced: true }).exported()).toEqual([some]);
    });

    test("are read and written, and that one is neither said to be empty nor written over", async () => {
      const held = beside(["k.a"]);
      const { store } = held.values;
      const always = () => Promise.resolve(true);
      expect(await store.read(DID, NOTES, "a")).toEqual({ key: "k.a" });
      expect(await store.write(DID, NOTES, "a", { n: 2 }, always)).toBe("ok");
      await expect(store.read(DID, NOTES, "odd")).rejects.toThrow("plugin space");
      await expect(store.write(DID, NOTES, "odd", { n: 2 }, always)).rejects.toThrow("plugin space");
      expect(held.record("k.odd")).toEqual(odd);
    });

    test("are listed and deleted with it", async () => {
      const held = beside(["k.a"]);
      expect(await held.values.listed(DID)).toMatchObject({ listed: [{ key: KEY, deleting: false }] });
      expect(await held.values.delete(asUser(DID), KEY)).toBe("deleted");
      expect([held.left(), await held.exported()]).toEqual([[], []]);
    });
  });

  test("one that is null is a value, and is exported as that", async () => {
    const held = pluginData({
      named: [],
      others: { "k.null": { $type: VALUE, value: null } },
      ending: () => undefined,
    });
    expect(await held.exported()).toEqual([
      {
        space: `sh.unset.space.plugin/${KEY}`,
        available: true,
        records: [{ collection: VALUE, rkey: "k.null", value: null }],
      },
    ]);
  });

  describe.each<[string, Ending]>([
    ["an empty cursor", () => ""],
    ["the cursor it was asked with", () => "again"],
  ])("where the list ends with %s", (_what, ending) => {
    test("their deletion is unfinished and stays on record", async () => {
      const held = pluginData({ named: ["k.a"], unnamed: ["k.unnamed"], ending });
      await expect(held.values.delete(asUser(DID), KEY)).rejects.toThrow("plugin space: transient");
      expect(held.marked.size).toBe(1);
      expect(await held.values.state(DID, NOTES)).toBe("deleting");
      expect(held.left()).toContain("k.unnamed");
    });

    test("a deletion that began before is not finished by a list that names nothing", async () => {
      const held = pluginData({ named: [], unnamed: ["k.unnamed"], ending });
      await held.deletions.begin(asUser(DID), KEY);
      await expect(held.values.delete(asUser(DID), KEY)).rejects.toThrow("plugin space: transient");
      expect(await held.values.state(DID, NOTES)).toBe("deleting");
      expect(held.left()).toEqual(["k.unnamed"]);
    });

    test("their export has each that was named once, and says that some of that plugin's may be missing", async () => {
      const space = `sh.unset.space.plugin/${KEY}`;
      const some = { space, available: false } as const;
      const held = pluginData({ named: ["k.a", "k.b"], unnamed: ["k.unnamed"], ending });
      const records = ["k.a", "k.b"].map((rkey) => ({ collection: VALUE, rkey, value: { key: rkey } }));
      expect(await held.exported()).toEqual([{ space, available: true, records }, some]);
      expect(await pluginData({ named: [], unnamed: ["k.unnamed"], ending }).exported()).toEqual([some]);
      // Also where the space has no fence, and so may be one with nothing in it.
      const unfenced = pluginData({ named: [], unnamed: ["k.unnamed"], ending, unfenced: true });
      expect(await unfenced.exported()).toEqual([some]);
    });

    test("none is written, as what is not named would count as not there", async () => {
      const held = pluginData({ named: ["k.a"], unnamed: ["k.unnamed"], ending });
      const writing = held.values.store.write(DID, NOTES, "a", { n: 2 }, () => Promise.resolve(true));
      await expect(writing).rejects.toThrow("plugin space: transient");
      expect(held.left()).toEqual(["k.a", "k.unnamed"]);
    });

    test.each([0, 1])(
      "nothing is listed or exported for whole where the list of spaces does, naming %i",
      async (spaces) => {
        const held = pluginData({ named: ["k.a"], ending, spaces });
        await expect(held.values.listed(DID)).rejects.toThrow("plugin space: transient");
        expect(await held.exported()).toEqual(NOT_ALL);
      },
    );

    test.each([
      ["all of them", () => true],
      ["the newest", (rkey: string) => rkey !== "first"],
    ])(
      "a write under way is not said to have ended where the fence's own list does, without %s",
      async (_left, cut) => {
        const { plugins, values, fence } = pluginData({
          // One is enough for the list of values, which then need not end.
          named: ["k.a"],
          ending: (cursor) => (fence.cut ? ending(cursor) : undefined),
        });
        const put = { op: "put", rkey: "k.late", value: {}, held: false } as const;
        const { fence: made } = await plugins.open(DID, KEY);
        expect(await plugins.change(DID, KEY, made, [])).toBe("made");
        const late = await plugins.open(DID, KEY);
        fence.cut = cut;
        const said = await values.endWrites(DID, NOTES).then(
          () => "ended",
          () => "not known",
        );
        delete fence.cut;
        // It was not ended, so nobody may have been told that it was.
        expect([said, await plugins.change(DID, KEY, late.fence, [put])]).toEqual(["not known", "made"]);
        await values.endWrites(DID, NOTES);
        expect(await plugins.change(DID, KEY, late.fence, [put])).toBe("superseded");
      },
    );

    test("one that is named is enough to know that there are some", async () => {
      const held = pluginData({ named: ["k.a"], ending });
      expect(await held.values.listed(DID)).toMatchObject({ listed: [{ key: KEY }], next: undefined });
    });
  });
});
