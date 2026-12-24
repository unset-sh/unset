// What one view of a page shares between its reads of members' servers, and that it ends with the view. The OAuth client
// and the servers are fakes; everything between is real.
import { expect, test } from "bun:test";
import type { Did } from "../../../shared/identity/index.ts";
import { asOneView } from "../../../shared/one-view.ts";
import { createPdsCall } from "./pds-call.ts";
import { readOwnedStores } from "../../../shared/documents/owned-stores.ts";
import { createCardRepo } from "./card-repo.ts";
import type { PdsOperation } from "./repo-record.ts";
import { forReads } from "./view-reads.ts";
import { createPrivatePages, createPrivateRecords, createSpaceCardRepo } from "./space-repo.ts";

const [ONE, TWO] = ["did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb"] as [Did, Did];
const FOLLOW = "sh.unset.graph.follow";
const PAGE = "sh.unset.actor.page";
const space = (did: string, key = "self") => `at:space/${did}/sh.unset.space.private/${key}`;

/** Members' servers, each with a space holding a record of any key, and what was asked of them for whom. */
function servers({
  hasSpace = () => true,
  signedIn = () => true,
  pages,
}: {
  hasSpace?: () => boolean;
  signedIn?: () => boolean;
  /** The page record in each space there is, by the space's key; instead of `hasSpace`. */
  pages?: Map<string, object>;
} = {}) {
  const asked: string[] = [];
  let status = 200;
  const never = () => undefined;
  const { pdsCall } = createPdsCall({
    client: {
      restore: async (did) => {
        asked.push(`${did} session`);
        await Bun.sleep(0);
        if (!signedIn()) throw new Error("no answer");
        return {
          fetchHandler: async (path) => {
            const url = new URL(path, "http://pds.test");
            const method = url.pathname.split(".").at(-1) ?? "";
            asked.push(`${did} ${method}`);
            await Bun.sleep(0);
            if (status !== 200) return Response.json({ error: "InvalidRequest" }, { status });
            if (method === "listSpaces" && pages !== undefined)
              return Response.json({ spaces: [...pages.keys()].map((key) => ({ space: space(did, key) })) });
            if (method === "listSpaces")
              return Response.json({
                spaces: hasSpace() ? [{ space: url.searchParams.get("spaceDid") && space(did) }] : [],
              });
            const [collection, rkey] = [url.searchParams.get("collection"), url.searchParams.get("rkey")];
            const page = pages?.get(url.searchParams.get("space")?.split("/").at(-1) ?? "");
            if (pages !== undefined && page === undefined)
              return Response.json({ error: "RecordNotFound" }, { status: 400 });
            return Response.json({
              uri: `${space(did)}/${did}/${collection}/${rkey}`,
              cid: "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi",
              value: page ?? { $type: collection, of: did },
            });
          },
        };
      },
    },
    attempt: (use) => use(),
    forgetGrant: () => Promise.resolve(),
    tokenSetRemains: () => Promise.resolve(true),
    log: { info: never, warn: never, error: never, logError: never },
  });
  const own = createPrivateRecords(pdsCall);
  return {
    asked,
    pdsCall,
    open: createCardRepo(pdsCall),
    closed: createSpaceCardRepo(pdsCall),
    listed: async (did: Did) =>
      (await createPrivatePages(pdsCall).read(did, () => false)).listed?.map(({ rkey }) => rkey),
    read: (did: Did, rkey: string) => own.get(did, FOLLOW, rkey),
    answer: (next: number) => {
      status = next;
    },
  };
}
const times = (asked: readonly string[], what: string) => asked.filter((each) => each === what).length;

test("reads of one member in one view, also side by side, restore one session and look for the space once", async () => {
  const pds = servers();
  const twice = () => Promise.all([pds.read(ONE, "a"), pds.read(ONE, "b")]);
  const read = await asOneView(async () => [...(await twice()), await pds.read(ONE, "c"), await pds.read(TWO, "a")]);
  expect(read.map((each) => each.ok && (each.value?.value as { of: string }).of)).toEqual([ONE, ONE, ONE, TWO]);
  for (const did of [ONE, TWO]) {
    expect(times(pds.asked, `${did} session`)).toBe(1);
    expect(times(pds.asked, `${did} listSpaces`)).toBe(1);
  }
  // Every record is read, however often it was before.
  expect(times(pds.asked, `${ONE} getRecord`)).toBe(3);
});

test("an owner's view of their own cards restores one session for both stores, and a write in it its own", async () => {
  const pds = servers();
  await asOneView(async () => {
    await readOwnedStores({ public: pds.open, private: pds.closed }, ONE, () => Promise.resolve());
    expect(times(pds.asked, `${ONE} session`)).toBe(1);
    await pds.open.applyWrites(ONE, [], "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi");
    expect(times(pds.asked, `${ONE} session`)).toBe(2);
  });
});

test("the next view, and a read in none, share nothing", async () => {
  const pds = servers();
  await asOneView(() => pds.read(ONE, "a"));
  await asOneView(() => pds.read(ONE, "a"));
  await Promise.all([pds.read(ONE, "a"), pds.read(ONE, "a")]);
  expect(times(pds.asked, `${ONE} session`)).toBe(4);
  expect(times(pds.asked, `${ONE} listSpaces`)).toBe(4);
});

test("a space made during the view is found", async () => {
  let there = false;
  const pds = servers({ hasSpace: () => there });
  await asOneView(async () => {
    expect(await pds.read(ONE, "a")).toEqual({ ok: true, value: null });
    there = true;
    expect(await pds.read(ONE, "a")).toMatchObject({ ok: true, value: { value: { of: ONE } } });
  });
});

// A deleted space takes its records with it, and reading one answers RecordNotFound, also at an address remembered from
// before (@atproto/pds 0.6.0: dist/actor-store/space/transactor.js deleteSpace, dist/api/com/atproto/space/getRecord.js).
// One made anew under the same key has the same address. While both are there, the remembered one is read as it is now.
test.each([
  ["not made again", []],
  ["made again", [["self", { $type: PAGE, cards: [] }]]],
  ["made again under another key", [["3lzy2ji4nxx2k", { $type: PAGE, cards: [] }]]],
] as const)(
  "a private page whose space is deleted during the view, and %s, names no card from before",
  async (_, made) => {
    const card = { uri: `at://${ONE}/sh.unset.card/3lzy2ji4nxx2k`, visibility: "friends" };
    const pages = new Map<string, object>([["self", { $type: PAGE, cards: [card] }]]);
    const pds = servers({ pages });
    await asOneView(async () => {
      expect(await pds.listed(ONE)).toEqual(["3lzy2ji4nxx2k"]);
      pages.clear();
      for (const [key, page] of made) pages.set(key, page);
      expect(await pds.listed(ONE)).toEqual([]);
    });
    expect(times(pds.asked, `${ONE} listSpaces`)).toBe(1);
  },
);

test("a read of a view takes no limit, stop or lease, which it would not keep to", async () => {
  const read = forReads(async () => ({ kind: "ok", value: null as never }));
  const op = () => Promise.resolve(null);
  expect((await read(null, ONE, op, { idempotent: true })).kind).toBe("ok");
  // @ts-expect-error a time of its own
  await read(null, ONE, op, { idempotent: true, timeoutMs: 1 });
  // @ts-expect-error a signal that stops it
  await read(null, ONE, op, { idempotent: true, stop: new AbortController().signal });
});

test("a call that only reads sends nothing that writes, in a view and outside one", async () => {
  const pds = servers();
  const write: PdsOperation<unknown> = (xrpc) => xrpc.com.atproto.server.requestEmailUpdate();
  const wrong = async () => (await forReads(pds.pdsCall)(null, ONE, write, { idempotent: true })).kind;
  expect(await wrong()).toBe("transient");
  expect(await asOneView(wrong)).toBe("transient");
  expect(pds.asked).toEqual([`${ONE} session`, `${ONE} session`]);
});

test("a read whose server refuses it leaves the others of its view as they are", async () => {
  const pds = servers();
  await asOneView(async () => {
    pds.answer(400);
    expect(await Promise.all([pds.read(ONE, "a"), pds.read(ONE, "b")])).toMatchObject([{ ok: false }, { ok: false }]);
    pds.answer(200);
    expect(await pds.read(ONE, "a")).toMatchObject({ ok: true });
  });
  expect(times(pds.asked, `${ONE} session`)).toBe(1);
});

test("a session that cannot be restored is tried once for all reads of a view, and again by the next", async () => {
  let up = false;
  const away = servers({ signedIn: () => up });
  const eight = Array.from("abcdefgh");
  await asOneView(async () => {
    const reads = await Promise.all(eight.map((rkey) => away.read(ONE, rkey)));
    expect(reads).toEqual(eight.map(() => ({ ok: false, failure: "pds_unreachable" })));
    up = true;
    expect(await away.read(ONE, "a")).toEqual({ ok: false, failure: "pds_unreachable" });
    expect(times(away.asked, `${ONE} session`)).toBe(1);
    // Another member's session is another try.
    expect(await away.read(TWO, "a")).toMatchObject({ ok: true });
  });
  expect(await asOneView(() => away.read(ONE, "a"))).toMatchObject({ ok: true });
});
