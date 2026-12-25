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

/** A data server with `named` and `unnamed` stored for one plugin: its list names only the first. */
function pluginData({ named, unnamed = [], ending }: { named: string[]; unnamed?: string[]; ending: Ending }) {
  const records = new Map<string, unknown>([[`${FENCE}/first`, { $type: FENCE }]]);
  for (const key of [...named, ...unnamed]) records.set(`${VALUE}/${key}`, { $type: VALUE, value: { key } });
  const fetchHandler = (path: string, init: RequestInit): Promise<Response> => {
    const { pathname, searchParams } = new URL(path, "https://pds.example");
    switch (pathname.slice("/xrpc/com.atproto.space.".length)) {
      case "listSpaces":
        return Promise.resolve(Response.json({ spaces: [{ space: SPACE }] }));
      case "listRecords": {
        const collection = searchParams.get("collection") as string;
        const cursor = searchParams.get("cursor");
        const listed = [...records].flatMap(([at, value]) => {
          const [type, rkey] = at.split("/") as [string, string];
          return type === collection && !unnamed.includes(rkey) ? [{ collection, rkey, cid: CID, value }] : [];
        });
        const next = collection === VALUE ? ending(cursor) : undefined;
        return Promise.resolve(Response.json({ records: cursor === null ? listed : [], cursor: next }));
      }
      case "applyWrites": {
        const { writes } = JSON.parse(init.body as string) as {
          writes: { $type: string; collection: string; rkey: string; value?: unknown }[];
        };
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
  const values = createSpaceValues({
    spaces: createPluginSpaces(pdsCall),
    deletions,
    countWrite: () => Promise.resolve(true),
  });
  return {
    marked,
    deletions,
    values,
    left: () => [...records.keys()].filter((at) => at.startsWith(VALUE)).map((at) => at.slice(VALUE.length + 1)),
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

    test("their export says that something is missing", async () => {
      expect(await pluginData({ named: ["k.a"], unnamed: ["k.unnamed"], ending }).exported()).toEqual(NOT_ALL);
      expect(await pluginData({ named: [], unnamed: ["k.unnamed"], ending }).exported()).toEqual(NOT_ALL);
    });

    test("one that is named is enough to know that there are some", async () => {
      const held = pluginData({ named: ["k.a"], ending });
      expect(await held.values.listed(DID)).toMatchObject({ listed: [{ key: KEY }], more: false });
    });
  });
});
