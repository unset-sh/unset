// How a member's spaces come to be, over a fake PDS that keys, lists and refuses them as @atproto/pds 0.6.0 does
// (dist/api/com/atproto/space/createSpace.js and listSpaces.js). ../spaces.check.ts asks a real one.
import { describe, expect, spyOn, test } from "bun:test";
import type { Did } from "../../../shared/identity/index.ts";
import type { Logger } from "../../../shared/log/index.ts";
import { createPdsCall } from "./pds-call.ts";
import { createPluginSpaces } from "./plugin-spaces.ts";
import {
  createMemberLists,
  createPrivateRecords,
  createSpaceCardRepo,
  createSpaceCheck,
  createSpaceFinder,
  SPACE_POLICIES,
  type SpaceType,
} from "./space-repo.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const NOTE = "sh.unset.test.note";
const spaceAt = (type: string, key: string) => `at:space/${DID}/${type}/${key}`;
const PRIVATE = "sh.unset.space.private";
const FRIENDS = "sh.unset.space.friends";
type Policy = Readonly<Record<string, unknown>> & { readonly $type: string };
const MEMBERS = "com.atproto.memberspace.policy";
const PERSONAL = "com.atproto.personalspace.policy";
const OPEN: Policy = { $type: MEMBERS, publicRead: true };

type Options = {
  /** The rules a space has that another app made or changed; any other has unset's. */
  readonly rules?: Readonly<Record<string, Policy>>;
  /** What an `updateSpace` is answered with in place of being carried out; undefined carries it out. */
  readonly update?: (policy: Policy, set: (policy: Policy) => void) => Response | undefined;
  /** The collection of one record the member has in a space, by the space's address. */
  readonly holds?: Readonly<Record<string, string>>;
  /** Runs as a member is told of a space of theirs. */
  readonly telling?: () => void;
};

/** A PDS holding `spaces`; `listing` answers a request for them in place of the usual. */
function pds(
  spaces: string[] = [],
  listing?: (usual: () => Response, cursor: string | undefined) => Promise<Response> | Response,
  { rules = {}, update, holds = {}, telling }: Options = {},
) {
  const records = new Map<string, unknown>();
  const policies = new Map<string, Policy>(Object.entries(rules));
  const policyOf = (space: string): Policy => {
    const held = policies.get(space) ?? SPACE_POLICIES[space.split("/")[2] as SpaceType] ?? { $type: PERSONAL };
    // As space-policy/policy.js fills them in.
    const off = { publicRead: false, publicWrite: false, publishPolicy: false, publishMembers: false };
    return held.$type === MEMBERS ? { ...off, ...held } : held;
  };
  const asked: string[] = [];
  const listed: Record<string, unknown>[] = [];
  const told: string[] = [];
  let made = 0;
  const refused = (error: string) => Response.json({ error, message: error }, { status: 400 });
  const fetchHandler = async (path: string, init: RequestInit): Promise<Response> => {
    const url = new URL(path, "https://pds.example");
    const query = Object.fromEntries(url.searchParams);
    asked.push(url.pathname.slice(url.pathname.lastIndexOf(".") + 1));
    const body = (init.body === undefined ? query : JSON.parse(init.body as string)) as Record<string, unknown>;
    const at = [body.space, body.collection, body.rkey].join("/");
    switch (url.pathname) {
      case "/xrpc/com.atproto.space.listSpaces": {
        const usual = () =>
          Response.json({
            spaces: spaces
              .filter((space) => space.startsWith(spaceAt(query.spaceType ?? "", "")))
              .toSorted()
              .map((space) => ({ space })),
          });
        return listing === undefined ? usual() : listing(usual, query.cursor);
      }
      case "/xrpc/com.atproto.space.createSpace": {
        const space = spaceAt(body.spaceType as string, (body.skey as string | undefined) ?? `3n5bbh3xzpk2${++made}`);
        if (spaces.includes(space)) return refused("SpaceAlreadyExists");
        spaces.push(space);
        policies.set(space, body.policy as Policy);
        return Response.json({ space });
      }
      case "/xrpc/com.atproto.space.getSpace":
        return Response.json({ space: body.space, policy: policyOf(body.space as string) });
      case "/xrpc/com.atproto.space.updateSpace":
        {
          const set = (policy: Policy) => void policies.set(body.space as string, policy);
          const said = update?.(body.policy as Policy, set);
          if (said !== undefined) return said;
          set(body.policy as Policy);
        }
        return Response.json({});
      case "/xrpc/com.atproto.memberspace.putMembers":
        return Response.json({});
      case "/xrpc/com.atproto.space.getLatestCommit":
        return refused("RepoNotFound");
      case "/xrpc/com.atproto.space.listRecords": {
        listed.push(query);
        const from = `${query.space}/${query.collection}/`;
        const kept = [...records].filter(([key]) => key.startsWith(from));
        return Response.json({
          records:
            holds[body.space as string] === undefined
              ? kept.map(([key, value]) => ({
                  collection: query.collection,
                  rkey: key.slice(from.length),
                  cid: "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi",
                  ...(query.excludeValues === "true" ? {} : { value }),
                }))
              : [
                  {
                    collection: holds[body.space as string],
                    rkey: "a",
                    cid: "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi",
                    value: {},
                  },
                ],
        });
      }
      case "/xrpc/com.atproto.space.applyWrites":
        for (const write of body.writes as { $type: string; collection: string; rkey: string; value?: unknown }[]) {
          const each = [body.space, write.collection, write.rkey].join("/");
          if (write.$type.endsWith("#delete")) records.delete(each);
          else records.set(each, write.value);
        }
        return Response.json({
          results: (body.writes as { collection: string; rkey: string }[]).map(({ collection, rkey }) => ({
            uri: `${body.space as string}/${DID}/${collection}/${rkey}`,
            cid: "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi",
          })),
        });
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
  const { pdsCall } = createPdsCall({
    client: { restore: () => Promise.resolve({ fetchHandler }) },
    attempt: (use) => use(),
    forgetGrant: () => Promise.resolve(),
    tokenSetRemains: () => Promise.resolve(true),
    log: { warn: () => undefined } as unknown as Logger,
    spaceOpen: (_did, type, state) => {
      telling?.();
      told.push(`${type} ${state}`);
      return Promise.resolve();
    },
  });
  return {
    spaces,
    records,
    asked,
    listed,
    told,
    policyOf,
    /** Another app changes the rules of `space`. */
    change: (space: string, policy: Policy) => void policies.set(space, policy),
    own: createPrivateRecords(pdsCall),
    cards: createSpaceCardRepo(pdsCall),
    check: createSpaceCheck(pdsCall, (_did, type) => Promise.resolve(void told.push(`${type} limited`))),
    lists: createMemberLists(pdsCall, { warn: () => undefined }),
    find: createSpaceFinder(pdsCall),
    plugins: createPluginSpaces(pdsCall),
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

describe("the spaces an export reads", () => {
  const two = [spaceAt(PRIVATE, "3n3nuu23k2l2d"), spaceAt(PRIVATE, "self")];

  test("are all of a type, whoever made them, and none where there is none", async () => {
    expect(await pds([...two, spaceAt(FRIENDS, "self")]).find(DID, PRIVATE)).toEqual({ spaces: two, whole: true });
    expect(await pds([]).find(DID, PRIVATE)).toEqual({ spaces: [], whole: true });
  });

  test("are those named before the list broke off, which says it is not whole", async () => {
    const [first, second] = two;
    const { find } = pds([], (_usual, cursor) => {
      if (cursor === undefined) return Response.json({ spaces: [{ space: first }], cursor: "2" });
      if (cursor === "2") return Response.json({ spaces: [{ space: second }], cursor: "3" });
      return Response.json({ spaces: [{}] });
    });
    expect(await find(DID, PRIVATE)).toEqual({ spaces: two, whole: false });
  });
});

describe("a space with other rules than unset gave it", () => {
  const space = spaceAt(PRIVATE, "self");
  const friends = spaceAt(FRIENDS, "self");
  const inbox = spaceAt("sh.unset.space.inbox", "self");
  const missing = () => Response.json({ error: "ScopeMissingError", message: "missing" }, { status: 403 });

  test("is closed before anything is written, and the member is told of both", async () => {
    const member = pds([space], undefined, { rules: { [space]: OPEN } });
    expect((await member.own.put(DID, NOTE, "a", note("a"))).ok).toBe(true);
    expect(member.policyOf(space)).toEqual({ $type: PERSONAL });
    expect(member.asked.indexOf("updateSpace")).toBeLessThan(member.asked.indexOf("applyWrites"));
    // Read again after the change, not taken from its answer.
    expect(member.asked.slice(member.asked.indexOf("updateSpace"))).toContain("getSpace");
    expect(member.told).toEqual([`${PRIVATE} open`, `${PRIVATE} closed`]);
  });

  test("that the grant cannot close takes nothing, and the member is told it is open", async () => {
    const member = pds([space], undefined, { rules: { [space]: OPEN }, update: missing });
    expect(await member.own.put(DID, NOTE, "a", note("a"))).toEqual({ ok: false, failure: "failed" });
    expect(member.records.size).toBe(0);
    expect(member.told).toEqual([`${PRIVATE} open`]);
  });

  test("that stays open after the change was answered takes nothing", async () => {
    const member = pds([space], undefined, { rules: { [space]: OPEN }, update: () => Response.json({}) });
    expect((await member.own.put(DID, NOTE, "a", note("a"))).ok).toBe(false);
    expect(member.records.size).toBe(0);
    expect(member.told).toEqual([`${PRIVATE} open`]);
  });

  test("is not closed while the member cannot be told, and takes nothing", async () => {
    const telling = () => {
      throw new Error("no database");
    };
    const member = pds([space], undefined, { rules: { [space]: OPEN }, telling });
    expect((await member.own.put(DID, NOTE, "a", note("a"))).ok).toBe(false);
    expect(member.records.size).toBe(0);
    expect(member.asked).not.toContain("updateSpace");
  });

  test.each<[string, Policy, boolean]>([
    ["closed to all but some apps", { $type: MEMBERS, allowedApps: ["https://other.example/client.json"] }, true],
    ["limited to some apps, and still open", { ...OPEN, allowedApps: ["https://other.example/client.json"] }, false],
  ])("that another app has %s since it was read keeps the other app's rules", async (_name, rule, closed) => {
    let changes = 1;
    const telling = () => {
      if (changes-- > 0) member.change(friends, rule);
    };
    const member = pds([friends], undefined, { rules: { [friends]: OPEN }, telling });
    expect((await member.lists.add(DID, FRIENDS, [])).ok).toBe(closed);
    expect(member.policyOf(friends)).toMatchObject(rule);
    expect(member.asked).not.toContain("updateSpace");
    // The next one starts from what it is by then.
    expect((await member.lists.add(DID, FRIENDS, [])).ok).toBe(true);
    expect(member.policyOf(friends)).toMatchObject({ publicRead: false, allowedApps: rule.allowedApps });
  });

  // An update replaces the policy whole and takes no condition (@atproto/pds 0.6.0 dist/space-policy/manager.js).
  const SOME_APPS = { $type: MEMBERS, allowedApps: ["https://other.example/client.json"] };
  test("that another app limits as unset's update leaves is never more open than unset's own rules", async () => {
    const update = (_policy: Policy, set: (policy: Policy) => void) => void set(SOME_APPS);
    const member = pds([friends], undefined, { rules: { [friends]: OPEN }, update });
    expect((await member.lists.add(DID, FRIENDS, [])).ok).toBe(true);
    expect(member.policyOf(friends)).toEqual(pds([friends]).policyOf(friends));
    expect(member.told).toEqual([`${FRIENDS} open`, `${FRIENDS} closed`]);
  });

  test("that another app limits right after unset's update keeps that", async () => {
    const update = (policy: Policy, set: (policy: Policy) => void) => {
      set(policy);
      set(SOME_APPS);
      return Response.json({});
    };
    const member = pds([friends], undefined, { rules: { [friends]: OPEN }, update });
    expect((await member.lists.add(DID, FRIENDS, [])).ok).toBe(true);
    expect(member.policyOf(friends)).toMatchObject(SOME_APPS);
  });

  test.each<[string, SpaceType, Policy, string[]]>([
    ["people on a list in the private space", PRIVATE, { $type: MEMBERS }, ["open", "closed"]],
    ["another app deciding who reads", PRIVATE, { $type: "com.atproto.managedspace.policy" }, ["open", "closed"]],
    ["a policy no one knows", FRIENDS, { $type: "org.example.policy" }, ["open", "closed"]],
    ["anyone reading", FRIENDS, OPEN, ["open", "closed"]],
    ["the list shown to anyone", FRIENDS, { $type: MEMBERS, publishMembers: true }, ["open", "closed"]],
    ["anyone writing", FRIENDS, { $type: MEMBERS, publicWrite: true }, []],
    ["the policy shown to anyone", FRIENDS, { $type: MEMBERS, publishPolicy: true }, []],
  ])(
    "with %s is given unset's rules, and the member is told when others could read",
    async (_name, type, rule, told) => {
      const at = spaceAt(type, "self");
      const member = pds([at], undefined, { rules: { [at]: rule } });
      expect(await member.check(DID)).toBe(true);
      expect(member.policyOf(at)).toEqual(pds([at]).policyOf(at));
      expect(member.told).toEqual(told.map((state) => `${type} ${state}`));
    },
  );

  test.each<[string, SpaceType, Policy]>([
    ["the owner alone in a list space", FRIENDS, { $type: PERSONAL }],
    ["only some apps", FRIENDS, { $type: MEMBERS, allowedApps: ["https://other.example/client.json"] }],
    ["nobody writing to the inbox", "sh.unset.space.inbox", { $type: MEMBERS }],
  ])(
    "with %s, which lets in fewer, stays so, takes writes, and the member is told what it stops",
    async (_n, type, rule) => {
      const at = spaceAt(type, "self");
      const member = pds([at], undefined, { rules: { [at]: rule } });
      expect(await member.check(DID)).toBe(true);
      expect((await member.lists.bar(DID, [])).ok && (await member.lists.add(DID, type as typeof FRIENDS, [])).ok).toBe(
        true,
      );
      expect(member.policyOf(at)).toMatchObject(rule);
      expect(member.asked).not.toContain("updateSpace");
      expect(member.told).toEqual([`${type} limited`]);
    },
  );

  test("that others can read is closed without letting in an app or a writer it kept out", async () => {
    const some = { ...OPEN, allowedApps: ["https://other.example/client.json"] };
    const member = pds([friends, inbox], undefined, { rules: { [friends]: some, [inbox]: OPEN } });
    expect(await member.check(DID)).toBe(true);
    expect(member.policyOf(friends)).toMatchObject({ publicRead: false, allowedApps: some.allowedApps });
    expect(member.policyOf(inbox)).toMatchObject({ publicRead: false, publicWrite: false });
  });

  const second = spaceAt(PRIVATE, "3n3nuu23k2l2d");
  test("that unset does not use, but that holds something of the member's, is told of and left as it is", async () => {
    const member = pds([second, space], undefined, { rules: { [second]: OPEN }, holds: { [second]: "sh.unset.card" } });
    expect(await member.check(DID)).toBe(true);
    expect(member.told).toEqual([`${PRIVATE} open`]);
    expect(member.asked).not.toContain("updateSpace");
    // What unset does use is in order, so it takes writes.
    expect((await member.own.put(DID, NOTE, "a", note("a"))).ok).toBe(true);
  });

  test.each([
    ["holds nothing", undefined, OPEN],
    ["holds only a mark of the order of writes", "sh.unset.fence", OPEN],
    ["is the owner's alone", "sh.unset.card", { $type: PERSONAL }],
  ])("that unset does not use is not told of when it %s", async (_name, collection, rule) => {
    const holds = collection === undefined ? {} : { [second]: collection };
    const member = pds([second, space], undefined, { rules: { [second]: rule }, holds });
    expect(await member.check(DID)).toBe(true);
    expect(member.told).toEqual([]);
  });

  test("still lets the member take out what is in it", async () => {
    const member = pds([space], undefined, { rules: { [space]: OPEN }, update: missing });
    const head = await member.cards.latestCommit(DID);
    if (!head.ok) throw new Error("no head");
    const gone = { op: "delete", collection: "sh.unset.card", rkey: "3jzfcijpj2z2a" } as const;
    expect((await member.cards.applyWrites(DID, [gone], head.cid)).ok).toBe(true);
  });

  test("lets nobody onto its list before it is closed", async () => {
    const member = pds([friends], undefined, { rules: { [friends]: OPEN }, update: missing });
    expect((await member.lists.add(DID, FRIENDS, ["did:plc:bbbbbbbbbbbbbbbbbbbbbbbb"])).ok).toBe(false);
    expect(member.asked).not.toContain("putMembers");
  });

  test("another first write made is looked at too", async () => {
    let asked = 0;
    const member = pds([space], (usual) => ((asked += 1) === 1 ? Response.json({ spaces: [] }) : usual()), {
      rules: { [space]: OPEN },
      update: missing,
    });
    expect((await member.own.put(DID, NOTE, "a", note("a"))).ok).toBe(false);
    expect(member.records.size).toBe(0);
  });

  test("found by an earlier read of the same turn takes no page", async () => {
    const member = pds([space], undefined, { rules: { [space]: OPEN }, update: missing });
    const saved = await member.cards.asOne(async () => {
      const head = await member.cards.latestCommit(DID);
      if (!head.ok) throw new Error("no head");
      const card = { op: "create", collection: "sh.unset.card", rkey: "3jzfcijpj2z2a", record: note("a") } as const;
      return member.cards.applyWrites(DID, [card], head.cid);
    });
    expect(saved).toEqual({ ok: false, failure: "failed" });
    expect(member.asked).not.toContain("applyWrites");
  });

  test("is looked for in each of the member's spaces, and those with unset's rules are left as they are", async () => {
    const member = pds([space, friends, inbox]);
    expect(await member.check(DID)).toBe(true);
    expect(member.asked.filter((method) => method === "getSpace")).toHaveLength(3);
    expect(member.asked).not.toContain("updateSpace");
    expect(member.asked).not.toContain("createSpace");
    expect(member.told).toEqual([]);
  });
});

describe("a plugin's space", () => {
  const PLUGIN = "sh.unset.space.plugin";
  const KEY = "notes:did:web:example.com";
  const space = spaceAt(PLUGIN, KEY);
  const fence = { begun: true, newest: "3jzfcijpj2z2a" };
  const put = { op: "put", rkey: "k.a", value: { n: 1 }, held: false } as const;
  const gone = { op: "delete", rkey: "k.a" } as const;
  const refusal = () => Response.json({ error: "ScopeMissingError", message: "no" }, { status: 403 });

  describe("read for one value", () => {
    const VALUE = "sh.unset.plugin.value";
    /** The space with `values` in it, and its fence unless an erasure took that. */
    const holding = (values: Readonly<Record<string, unknown>>, fenced = true) => {
      const server = pds([space]);
      for (const [rkey, value] of Object.entries(values))
        server.records.set(`${space}/${VALUE}/${rkey}`, { $type: VALUE, value });
      if (fenced) for (const rkey of ["first", fence.newest]) server.records.set(`${space}/sh.unset.fence/${rkey}`, {});
      return server;
    };

    test("asks for that record and the fence, and for no other value", async () => {
      const { plugins, asked, listed } = holding({ "k.a": { n: 1 }, "k.b": { n: 2 } });
      expect(await plugins.readOne(DID, KEY, "k.a")).toEqual({ fence, value: { n: 1 } });
      expect(await plugins.readOne(DID, KEY, "k.none")).toEqual({ fence, value: undefined });
      expect(asked).toEqual(["getRecord", "listRecords", "getRecord", "listRecords"]);
      expect(listed.map(({ collection }) => collection)).toEqual(["sh.unset.fence", "sh.unset.fence"]);
    });

    test("says that the space has values without a fence, for a key with a value and one without", async () => {
      const { plugins, listed } = holding({ "k.a": { n: 1 } }, false);
      expect(await plugins.readOne(DID, KEY, "k.a")).toEqual({ fence: null, value: { n: 1 } });
      expect(await plugins.readOne(DID, KEY, "k.none")).toEqual({ fence: null, value: undefined });
      // Only whether there are any is asked, never what they are.
      expect(listed.filter(({ collection }) => collection === VALUE).map((query) => query.excludeValues)).toEqual([
        "true",
      ]);
    });

    test("whose erasure took the fence after the value was read says so", async () => {
      const server = holding({ "k.a": { n: 1 } });
      const { records } = server;
      const value = records.get(`${space}/${VALUE}/k.a`);
      spyOn(records, "get").mockImplementation(() => {
        for (const rkey of ["first", fence.newest]) records.delete(`${space}/sh.unset.fence/${rkey}`);
        return value;
      });
      expect(await server.plugins.readOne(DID, KEY, "k.a")).toEqual({ fence: null, value: { n: 1 } });
    });

    test("is null with neither a value nor a fence", async () => {
      expect(await holding({}, false).plugins.readOne(DID, KEY, "k.a")).toBeNull();
    });
  });

  test("under unset's rules takes a value, and nobody is told anything", async () => {
    const { plugins, asked, told } = pds([space]);
    expect(await plugins.change(DID, KEY, fence, [put])).toBe("made");
    expect(asked).toEqual(["getSpace", "applyWrites"]);
    expect(told).toEqual([]);
  });

  test("opened by another app takes no value, and the member is told", async () => {
    const { plugins, asked, told, policyOf } = pds([space], undefined, { rules: { [space]: OPEN }, update: refusal });
    await expect(plugins.change(DID, KEY, fence, [gone, put])).rejects.toThrow("plugin space: rejected");
    expect(asked).not.toContain("applyWrites");
    expect(told).toEqual([`${PLUGIN} open`]);
    expect(policyOf(space)).toMatchObject(OPEN);
  });

  test("is closed first where the sign-in may do that", async () => {
    const { plugins, told, policyOf } = pds([space], undefined, { rules: { [space]: OPEN } });
    expect(await plugins.change(DID, KEY, fence, [put])).toBe("made");
    expect(policyOf(space)).toEqual({ $type: PERSONAL });
    expect(told).toEqual([`${PLUGIN} open`, `${PLUGIN} closed`]);
  });

  test("opened by another app still lets values be deleted, and late writes be ended", async () => {
    const { plugins, told } = pds([space], undefined, { rules: { [space]: OPEN }, update: refusal });
    expect(await plugins.change(DID, KEY, fence, [gone])).toBe("made");
    expect(await plugins.change(DID, KEY, fence, [])).toBe("made");
    expect(told).toEqual([]);
  });

  test("is looked at every day, each one, and only told of", async () => {
    const other = spaceAt(PLUGIN, "feed:did:web:example.com");
    const { check, told, policyOf } = pds([other, space], undefined, {
      rules: { [space]: OPEN },
      holds: { [space]: "sh.unset.plugin.value", [other]: "sh.unset.plugin.value" },
    });
    expect(await check(DID)).toBe(true);
    expect(told).toEqual([`${PLUGIN} open`]);
    expect(policyOf(space)).toMatchObject(OPEN);
  });

  test("with nothing in it is not told of", async () => {
    const { check, told } = pds([space], undefined, {
      rules: { [space]: OPEN },
      holds: { [space]: "sh.unset.fence" },
    });
    expect(await check(DID)).toBe(true);
    expect(told).toEqual([]);
  });
});
