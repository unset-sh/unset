// How a member's spaces come to be, over a fake PDS that keys, lists and refuses them as @atproto/pds 0.6.0 does
// (dist/api/com/atproto/space/createSpace.js and listSpaces.js). ../spaces.check.ts asks a real one.
import { describe, expect, test } from "bun:test";
import type { Agent } from "@atproto/api";
import type { Did } from "../../../shared/identity/index.ts";
import { memberClient } from "./repo-client.ts";
import type { PdsCall } from "./repo-record.ts";
import { createMemberLists, createPrivateRecords, createSpaceFinder } from "./space-repo.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const NOTE = "sh.unset.test.note";
const spaceAt = (type: string, key: string) => `at:space/${DID}/${type}/${key}`;
const PRIVATE = "sh.unset.space.private";
const FRIENDS = "sh.unset.space.friends";

/** A PDS holding `spaces`; `listing` answers a request for them in place of the usual. */
function pds(
  spaces: string[] = [],
  listing?: (usual: () => Response, cursor: string | undefined) => Promise<Response> | Response,
) {
  const records = new Map<string, unknown>();
  let made = 0;
  const refused = (error: string) => Response.json({ error, message: error }, { status: 400 });
  const fetchHandler = async (path: string, init: RequestInit): Promise<Response> => {
    const url = new URL(path, "https://pds.example");
    const asked = Object.fromEntries(url.searchParams);
    const body = (init.body === undefined ? asked : JSON.parse(init.body as string)) as Record<string, unknown>;
    const at = [body.space, body.collection, body.rkey].join("/");
    switch (url.pathname) {
      case "/xrpc/com.atproto.space.listSpaces": {
        const usual = () =>
          Response.json({
            spaces: spaces
              .filter((space) => space.startsWith(spaceAt(asked.spaceType ?? "", "")))
              .toSorted()
              .map((space) => ({ space })),
          });
        return listing === undefined ? usual() : listing(usual, asked.cursor);
      }
      case "/xrpc/com.atproto.space.createSpace": {
        const space = spaceAt(body.spaceType as string, (body.skey as string | undefined) ?? `3n5bbh3xzpk2${++made}`);
        if (spaces.includes(space)) return refused("SpaceAlreadyExists");
        spaces.push(space);
        return Response.json({ space });
      }
      case "/xrpc/com.atproto.space.putRecord":
        records.set(at, body.record);
        return Response.json({ uri: at, cid: "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi" });
      case "/xrpc/com.atproto.space.getRecord":
        return records.has(at)
          ? Response.json({
              value: records.get(at),
              cid: "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi",
            })
          : refused("RecordNotFound");
      default:
        return refused("MethodNotImplemented");
    }
  };
  const pdsCall = (async (_ctx, _did, op) => {
    try {
      return { kind: "ok", value: await op({ fetchHandler } as unknown as Agent, memberClient({ fetchHandler }, DID)) };
    } catch (error) {
      return { kind: "rejected", xrpcError: (error as { error?: string }).error ?? "rejected", status: 400 };
    }
  }) as PdsCall;
  return {
    spaces,
    own: createPrivateRecords(pdsCall),
    lists: createMemberLists(pdsCall, { warn: () => undefined }),
    find: createSpaceFinder(pdsCall),
  };
}

/** Answers the first two listings only once both are asked, so two first writes each find no space. */
function bothFindNone() {
  const { promise, resolve } = Promise.withResolvers<undefined>();
  let asked = 0;
  return async (usual: () => Response) => {
    asked += 1;
    if (asked > 2) return usual();
    const answer = usual();
    if (asked === 2) resolve(undefined);
    await promise;
    return answer;
  };
}

const note = (text: string) => ({ $type: NOTE, text });

describe("a member's first write to a space", () => {
  test("two at once share one private space, and both records read back", async () => {
    const { spaces, own } = pds([], bothFindNone());
    const saved = await Promise.all(["a", "b"].map((key) => own.put(DID, NOTE, key, note(key))));
    expect(saved.map(({ ok }) => ok)).toEqual([true, true]);
    expect(spaces).toEqual([spaceAt(PRIVATE, "self")]);
    for (const key of ["a", "b"])
      expect(await own.get(DID, NOTE, key)).toMatchObject({ ok: true, value: { value: { text: key } } });
  });

  test("two at once to an audience both get its space", async () => {
    const { spaces, lists } = pds([], bothFindNone());
    const friends = { ok: true, value: spaceAt(FRIENDS, "self") } as const;
    expect(await Promise.all([lists.ensure(DID, FRIENDS), lists.ensure(DID, FRIENDS)])).toEqual([friends, friends]);
    expect(spaces).toEqual([friends.value]);
  });

  test("a private space with another key is kept, and no second one is made", async () => {
    const older = spaceAt(PRIVATE, "3n3nuu23k2l2d");
    const { spaces, own } = pds([older]);
    expect((await own.put(DID, NOTE, "a", note("a"))).ok).toBe(true);
    expect(spaces).toEqual([older]);
    expect(await own.get(DID, NOTE, "a")).toMatchObject({ ok: true, value: { value: { text: "a" } } });
  });

  test("a second space another app made never takes the place of unset's own", async () => {
    // Both sort before `self`, as a PDS lists them.
    const others = [spaceAt(PRIVATE, "3n3nuu23k2l2d"), spaceAt(FRIENDS, "3n3nuu23k2l2d")];
    const { spaces, own, lists } = pds([spaceAt(PRIVATE, "self"), spaceAt(FRIENDS, "self")]);
    expect((await own.put(DID, NOTE, "a", note("a"))).ok).toBe(true);
    spaces.push(...others);
    expect(await own.get(DID, NOTE, "a")).toMatchObject({ ok: true, value: { value: { text: "a" } } });
    expect(await lists.ensure(DID, FRIENDS)).toEqual({ ok: true, value: spaceAt(FRIENDS, "self") });
  });

  test("unset's own space is found behind another app's on an earlier page", async () => {
    const other = { spaces: [{ space: spaceAt(PRIVATE, "3n3nuu23k2l2d") }], cursor: "more" };
    let removed = false;
    const { own } = pds([spaceAt(PRIVATE, "self")], (usual, cursor) =>
      cursor === undefined && !removed ? Response.json(other) : usual(),
    );
    expect((await own.put(DID, NOTE, "a", note("a"))).ok).toBe(true);
    // Only a record written to `self` is still there once the other space is gone.
    removed = true;
    expect(await own.get(DID, NOTE, "a")).toMatchObject({ ok: true, value: { value: { text: "a" } } });
  });

  test.each([
    ["no list", {}],
    ["an entry without an address", { spaces: [{}] }],
    ["an entry that is nothing", { spaces: [null] }],
    ["an address of another type", { spaces: [{ space: spaceAt(FRIENDS, "self") }] }],
    ["an address without a key", { spaces: [{ space: spaceAt(PRIVATE, "") }] }],
    ["a cursor that is a number", { spaces: [], cursor: 2 }],
    ["a usable address beside one that is not", { spaces: [{ space: spaceAt(PRIVATE, "3n3nuu23k2l2d") }, {}] }],
  ])("a listing with %s makes no space and stores nothing", async (_name, answer) => {
    const { spaces, own } = pds([], () => Response.json(answer));
    expect((await own.put(DID, NOTE, "a", note("a"))).ok).toBe(false);
    expect(spaces).toEqual([]);
  });

  test("a space named on a later page is found, and no second one is made", async () => {
    const older = spaceAt(PRIVATE, "3n3nuu23k2l2d");
    const paged = (usual: () => Response, cursor: string | undefined) =>
      cursor === undefined ? Response.json({ spaces: [], cursor: "more" }) : usual();
    const { spaces, own } = pds([older], paged);
    expect((await own.put(DID, NOTE, "a", note("a"))).ok).toBe(true);
    expect(spaces).toEqual([older]);
    expect(await own.get(DID, NOTE, "a")).toMatchObject({ ok: true, value: { value: { text: "a" } } });
  });

  test("pages of spaces that never end make no space", async () => {
    let page = 0;
    const { spaces, own } = pds([], () => Response.json({ spaces: [], cursor: String((page += 1)) }));
    expect((await own.put(DID, NOTE, "a", note("a"))).ok).toBe(false);
    expect(spaces).toEqual([]);
  });
});

describe("the space an export reads", () => {
  test("is the one of its type, or none", async () => {
    expect(await pds([spaceAt(PRIVATE, "self")]).find(DID, PRIVATE)).toBe(spaceAt(PRIVATE, "self"));
    expect(await pds([]).find(DID, PRIVATE)).toBeUndefined();
  });

  test("cannot be told when there are two, so neither is taken for all", async () => {
    const two = [spaceAt(PRIVATE, "3n3nuu23k2l2d"), spaceAt(PRIVATE, "self")];
    expect(await pds(two).find(DID, PRIVATE)).toBeNull();
  });
});
