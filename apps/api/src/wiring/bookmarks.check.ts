// Community bookmarks (modules/bookmarks/service.ts) on a real PDS, through the API's own records adapter:
// they stay in the member's private space, a save sent again is one record, and Unsave leaves none. Each protection has
// a case without it, which must show the harm. It runs as libs/atproto/spaces.check.ts does, and fails, not skips,
// without the PDS.
import { describe, expect, test } from "bun:test";
import { agentOf, identity, newAccount, pdsCall } from "../libs/atproto/accounts.check.ts";
import type { PdsCall } from "../libs/atproto/pds/repo-record.ts";
import { memberClient } from "../libs/atproto/pds/repo-client.ts";
import { context, ensureSpace, putRecord } from "../libs/atproto/pds/space-client.ts";
import { createPrivateRecords, newRecordKey, recordKeyAt } from "../libs/atproto/pds/space-repo.ts";
import { createSpaceReader } from "../libs/atproto/space-reader.ts";
import { COMMUNITY_BOOKMARK, createBookmarks } from "../modules/bookmarks/service.ts";
import { parseTarget, type Target } from "../modules/bookmarks/targets.ts";
import type { Did } from "../shared/identity/index.ts";

const own = createPrivateRecords(pdsCall);
const member = async (): Promise<Did> => (await newAccount()).did;

function target(uri: string): Target {
  const parsed = parseTarget(uri);
  if (parsed === null) throw new Error(`not a target: ${uri}`);
  return parsed;
}
const OWNER = `did:plc:${"b".repeat(24)}`;
const CARD = target(`at://${OWNER}/sh.unset.card/3lzy2ji4nxx2k`);
const FRIENDS_CARD = target(`at:space/${OWNER}/sh.unset.space.friends/self/${OWNER}/sh.unset.card/3lzy2ji4nxx2k`);
const LINK = target("https://example.com/a?b=c#d");

type Ports = Parameters<typeof createBookmarks>[0];
/** `createPrivateRecords`, but with saves that end no fence. */
const unfenced = (calls: PdsCall): Ports["own"] => ({
  ...createPrivateRecords(calls),
  put: async (did, collection, rkey, record) => {
    const saved = await calls(
      context(),
      did,
      async (_agent, client) => putRecord(client, await ensureSpace(client, did), { collection, rkey }, record),
      { idempotent: true },
    );
    return saved.kind === "ok" ? { ok: true, value: String(saved.value) } : { ok: false, failure: "pds_unreachable" };
  },
});
/** One member's writes one after another, as the bookmark lock has them in every process. */
function oneByOne(): Ports["serialize"] {
  let last: Promise<unknown> = Promise.resolve();
  return (_member, work) => {
    const next = last.then(work, work);
    last = next;
    return next;
  };
}
const bookmarksWith = (ports: Partial<Ports> = {}) =>
  createBookmarks({
    own,
    now: () => new Date().toISOString(),
    newKey: newRecordKey,
    recordKeyAt,
    pluginLimit: () => Promise.resolve("within"),
    serialize: oneByOne(),
    ...ports,
  });

async function records(did: Did): Promise<readonly { readonly rkey: string; readonly value: unknown }[]> {
  const listed = await own.list(did, COMMUNITY_BOOKMARK);
  if (!listed.ok) throw new Error(listed.failure);
  return listed.value;
}

/** The records of `saved` as the member is shown them. */
async function shown(bookmarks: ReturnType<typeof bookmarksWith>, me: Did, saved: Target) {
  const found = await bookmarks.matching(me, ({ uri }) => uri === saved.uri);
  if (!found.ok) throw new Error(found.failure);
  return found.value.flatMap((bookmark) => bookmark.records);
}

test("a bookmark is in the member's private space: not in their public repository, and refused to anyone else", async () => {
  const [me, other] = [await member(), await member()];
  const bookmarks = bookmarksWith();
  for (const saved of [CARD, FRIENDS_CARD, LINK]) expect((await bookmarks.save(me, saved)).ok, saved.uri).toBe(true);
  const listed = await bookmarks.list(me, 30);
  expect(listed.ok && listed.value.bookmarks.map((bookmark) => bookmark.target)).toEqual([LINK, FRIENDS_CARD, CARD]);

  const repo = await agentOf(me).com.atproto.repo.listRecords({ repo: me, collection: COMMUNITY_BOOKMARK });
  expect(repo.data.records).toEqual([]);
  const [first] = await records(me);
  const reader = createSpaceReader({ pdsCall, fetch: (input, init) => fetch(input, init), identity });
  const space = `at:space/${me}/sh.unset.space.private/self`;
  const read = await reader.read(other, space, me, COMMUNITY_BOOKMARK, first?.rkey ?? "");
  expect(read.ok ? "read" : read.reason).toMatch(/^(forbidden|not_found)$/);
}, 60_000);

describe("a write that is still on its way when a later one is made", () => {
  /** An API process whose first write is answered as lost, and reaches the PDS only when `land` is called. */
  function losingTheFirst(records: (calls: PdsCall) => Ports["own"] = createPrivateRecords) {
    let held: (() => Promise<Response>) | undefined;
    let lost = false;
    const calls = (async (_context, did, op) => {
      const real = agentOf(did);
      const fetchHandler = async (path: `/${string}`, init: RequestInit) => {
        if (lost || !/^\/xrpc\/com\.atproto\.space\.(applyWrites|putRecord)/.test(path))
          return real.fetchHandler(path, init);
        lost = true;
        held = () => real.fetchHandler(path, init);
        throw new Error("no answer");
      };
      try {
        const agent = Object.assign(Object.create(real) as typeof real, { fetchHandler });
        return { kind: "ok", value: await op(agent, memberClient(agent, did)) };
      } catch {
        return { kind: "transient", code: "pds_unavailable" };
      }
    }) as PdsCall;
    return {
      own: records(calls),
      land: async () => (await held?.())?.status,
    };
  }

  test.each([
    ["is one record under the key both carry", newRecordKey(), createPrivateRecords, 400, 1],
    ["is one record under two keys as well", undefined, createPrivateRecords, 400, 1],
    ["would be two then without the fence", undefined, unfenced, 200, 2],
  ] as const)(
    "a save sent again %s",
    async (_what, key, keeping, status, kept) => {
      const me = await member();
      const { own: losing, land } = losingTheFirst(keeping);
      const bookmarks = bookmarksWith({ own: losing });
      expect((await bookmarks.save(me, CARD, key)).ok).toBe(false);
      expect((await bookmarks.save(me, CARD, key)).ok).toBe(true);
      expect(await land()).toBe(status);
      expect(await records(me)).toHaveLength(kept);
    },
    60_000,
  );

  test("a removal of a process that lost its turn leaves what another saved since", async () => {
    const me = await member();
    const [key, there] = [newRecordKey(), bookmarksWith()];
    const saved = await there.save(me, CARD, key);
    if (!saved.ok) throw new Error(saved.failure);
    const { own: losing, land } = losingTheFirst();
    expect((await bookmarksWith({ own: losing }).unsave(me, saved.value.records)).ok).toBe(false);
    expect((await there.unsave(me, saved.value.records)).ok).toBe(true);
    expect((await there.save(me, CARD, key)).ok).toBe(true);
    expect(await land()).toBe(400);
    expect((await records(me)).map(({ rkey }) => rkey)).toEqual([key]);
  }, 60_000);

  test("a save of a process that lost its turn brings back nothing that another removed", async () => {
    const me = await member();
    const [key, there] = [newRecordKey(), bookmarksWith()];
    const { own: losing, land } = losingTheFirst();
    const saved = await there.save(me, CARD, key);
    if (!saved.ok) throw new Error(saved.failure);
    expect((await bookmarksWith({ own: losing }).save(me, LINK)).ok).toBe(false);
    expect((await there.unsave(me, saved.value.records)).ok).toBe(true);
    expect(await land()).toBe(400);
    expect(await records(me)).toEqual([]);
  }, 60_000);
});

describe("two saves of one target at the same moment", () => {
  /** Both have read the member's bookmarks before either writes. */
  function bothRead(): Ports["own"] {
    let waiting = 2;
    const both = Promise.withResolvers<void>();
    return {
      ...own,
      list: async (did, collection) => {
        const listed = await own.list(did, collection);
        waiting -= 1;
        if (waiting === 0) both.resolve();
        await both.promise;
        return listed;
      },
    };
  }

  test("are one record under the member's lock", async () => {
    const me = await member();
    const bookmarks = bookmarksWith();
    const saved = await Promise.all([bookmarks.save(me, CARD), bookmarks.save(me, CARD)]);
    expect(saved[0]).toMatchObject({ ok: true });
    expect(saved[1]).toEqual(saved[0]);
    expect(await records(me)).toHaveLength(1);
  }, 60_000);

  test("would be two without it", async () => {
    const me = await member();
    const bookmarks = bookmarksWith({ own: bothRead(), serialize: (_member, work) => work() });
    await Promise.all([bookmarks.save(me, CARD), bookmarks.save(me, CARD)]);
    expect(await records(me)).toHaveLength(2);
  }, 60_000);
});

test("a removal sent again after the address was saved again leaves the new bookmark, and one of a save's own answer works", async () => {
  const me = await member();
  const bookmarks = bookmarksWith();
  const saved = await bookmarks.save(me, CARD, newRecordKey());
  if (!saved.ok) throw new Error(saved.failure);
  // The version the PDS answers a write with is the one it lists.
  expect(await shown(bookmarks, me, CARD)).toEqual([...saved.value.records]);
  expect((await bookmarks.unsave(me, saved.value.records)).ok).toBe(true);
  expect(await records(me)).toEqual([]);
  const again = await bookmarks.save(me, CARD, newRecordKey());
  expect((await bookmarks.unsave(me, saved.value.records)).ok).toBe(true);
  expect((await records(me)).map(({ rkey }) => rkey)).toEqual([again.ok ? again.value.key : ""]);
}, 60_000);

test("Unsave removes every record of the target, and only those", async () => {
  const me = await member();
  const bookmarks = bookmarksWith();
  for (const createdAt of ["2026-01-02T00:00:00Z", "2026-01-01T00:00:00Z"])
    await own.put(me, COMMUNITY_BOOKMARK, newRecordKey(), {
      $type: COMMUNITY_BOOKMARK,
      subject: CARD.uri,
      createdAt,
      tags: ["another app"],
    });
  await bookmarks.save(me, LINK);
  expect(await bookmarks.list(me, 30)).toMatchObject({
    ok: true,
    value: { bookmarks: [{ target: LINK }, { target: CARD, createdAt: "2026-01-01T00:00:00Z" }] },
  });
  expect((await bookmarks.unsave(me, await shown(bookmarks, me, CARD))).ok).toBe(true);
  expect((await records(me)).map(({ value }) => (value as { subject: string }).subject)).toEqual([LINK.uri]);
}, 60_000);

test("Unsave leaves a record another app pointed elsewhere after it was read", async () => {
  const me = await member();
  const key = newRecordKey();
  const bookmark = (subject: string) => ({ $type: COMMUNITY_BOOKMARK, subject, createdAt: "2026-01-01T00:00:00Z" });
  await own.put(me, COMMUNITY_BOOKMARK, key, bookmark(CARD.uri));
  const bookmarks = bookmarksWith({
    own: {
      ...own,
      removeVersion: async (did, collection, rkey, cid) => {
        await own.put(did, collection, rkey, bookmark(LINK.uri));
        return own.removeVersion(did, collection, rkey, cid);
      },
    },
  });
  expect(await bookmarks.unsave(me, await shown(bookmarks, me, CARD))).toEqual({ ok: false, failure: "changed" });
  expect((await records(me)).map(({ value }) => (value as { subject: string }).subject)).toEqual([LINK.uri]);
}, 60_000);

test("more bookmarks than the PDS lists at once are all found", async () => {
  const me = await member();
  const bookmarks = bookmarksWith();
  for (let n = 0; n < 120; n++) await bookmarks.save(me, target(`https://example.com/${n}`));
  const seen: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await bookmarks.list(me, 50, cursor);
    if (!page.ok) throw new Error(page.failure);
    seen.push(...page.value.bookmarks.map((bookmark) => bookmark.target.uri));
    ({ cursor } = page.value);
  } while (cursor !== undefined);
  expect(seen).toHaveLength(120);
  expect(new Set(seen).size).toBe(120);
}, 120_000);
