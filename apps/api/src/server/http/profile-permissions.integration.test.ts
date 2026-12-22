// Who sees what of a member's page, and who may use a member's own routes, through the internal API: real sessions and
// the AppView index in Postgres, OpenFGA's decisions, and the pages the real publishing leaves in each space. Only the
// network stands in: the DID directory, the owner's PDS, and the space hosts, which admit whoever `ADMITTED` names.
// Fails, never skips, without Postgres and OpenFGA.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Authorizer } from "../../domains/authz/index.ts";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import type { CardRepo } from "../../domains/page/card-repo.ts";
import { CARD_COLLECTION, publicPage, type PublicRecordRead } from "../../domains/page/public-page.ts";
import {
  authzLevel,
  MAIN_PAGE,
  PAGE_COLLECTION,
  readVisibility,
  VISIBILITIES,
  type Visibility,
} from "../../domains/page/visibility.ts";
import { personOf } from "../../domains/profile/people.ts";
import { type Audience, publishAudience } from "../../domains/profile/audience.ts";
import { createAudiencePages } from "../../libs/atproto/audience-pages.ts";
import { createPublicProfiles } from "../../libs/atproto/public-profile.ts";
import { startTestMembers } from "../../libs/auth/test-members.ts";
import { startTestOpenFga } from "../../libs/openfga/test-store.ts";
import { createAppviewIndex } from "../../libs/postgres/appview-index.ts";
import { createMembers } from "../../libs/postgres/members.ts";
import type { Pool } from "../../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../../libs/postgres/test-database.ts";
import { internalApi } from "./internal-api.ts";
import { testDeps, WEB_ORIGIN } from "./test-deps/index.ts";

const did = (name: string) => parseDid(`did:plc:${name.padEnd(24, "a")}`) as Did;

/** One card for each level, named after it, as the owner marked it. A page's own level still bounds each. */
const CARDS = ["public", "signed-in", "followers", "friends", "chosen", "only-me"] as const;
type Card = (typeof CARDS)[number];

/** Everyone who looks. `blocked` holds every audience as well, so only the block can keep them out. */
const VIEWERS = {
  stranger: did("stranger"),
  follower: did("follower"),
  friend: did("friend"),
  chosen: did("chosen"),
  blocked: did("blocked"),
} as const;
type Viewer = "owner" | "visitor" | keyof typeof VIEWERS;

/** Whom the owners' space hosts let in, and whose own side of the relationship says accepted. */
const ADMITTED: Record<Audience, readonly Did[]> = {
  followers: [VIEWERS.follower, VIEWERS.blocked],
  friends: [VIEWERS.friend, VIEWERS.blocked],
  chosen: [VIEWERS.chosen, VIEWERS.blocked],
};

const NOTHING = "restricted";
const MEMBERS: readonly Card[] = ["public", "signed-in"];
const FOLLOWERS: readonly Card[] = [...MEMBERS, "followers"];
const FRIENDS: readonly Card[] = [...FOLLOWERS, "friends"];
const CHOSEN: readonly Card[] = [...FRIENDS, "chosen"];
type Seen = readonly Card[] | typeof NOTHING;

/** The cards each viewer gets from a page at each level, or that the page is kept from them. */
const SEEN: Record<Visibility | "a level unset does not know", Record<Viewer, Seen>> = {
  public: {
    owner: CARDS,
    visitor: ["public"],
    stranger: MEMBERS,
    follower: FOLLOWERS,
    friend: FRIENDS,
    chosen: CHOSEN,
    blocked: ["public"],
  },
  "signed-in": {
    owner: CARDS,
    visitor: NOTHING,
    stranger: MEMBERS,
    follower: FOLLOWERS,
    friend: FRIENDS,
    chosen: CHOSEN,
    blocked: NOTHING,
  },
  followers: {
    owner: CARDS,
    visitor: NOTHING,
    stranger: NOTHING,
    follower: FOLLOWERS,
    friend: FRIENDS,
    chosen: CHOSEN,
    blocked: NOTHING,
  },
  friends: {
    owner: CARDS,
    visitor: NOTHING,
    stranger: NOTHING,
    follower: NOTHING,
    friend: FRIENDS,
    chosen: CHOSEN,
    blocked: NOTHING,
  },
  chosen: {
    owner: CARDS,
    visitor: NOTHING,
    stranger: NOTHING,
    follower: NOTHING,
    friend: NOTHING,
    chosen: CHOSEN,
    blocked: NOTHING,
  },
  "only-me": {
    owner: CARDS,
    visitor: NOTHING,
    stranger: NOTHING,
    follower: NOTHING,
    friend: NOTHING,
    chosen: NOTHING,
    blocked: NOTHING,
  },
  "owner-only": {
    owner: CARDS,
    visitor: NOTHING,
    stranger: NOTHING,
    follower: NOTHING,
    friend: NOTHING,
    chosen: NOTHING,
    blocked: NOTHING,
  },
  "a level unset does not know": {
    owner: CARDS,
    visitor: NOTHING,
    stranger: NOTHING,
    follower: NOTHING,
    friend: NOTHING,
    chosen: NOTHING,
    blocked: NOTHING,
  },
};
const LEVELS = Object.keys(SEEN) as (keyof typeof SEEN)[];

/** The owner of a page at each level, and the members whose page is a case of its own. */
const OWNERS = Object.fromEntries(LEVELS.map((level, i) => [level, did(`owner${"bcdefghi"[i] ?? ""}`)])) as Record<
  (typeof LEVELS)[number],
  Did
>;
/** Signed in and saved a profile, but no page. */
const NO_PAGE = did("nopage");
/** Saved a page that names no level. */
const NO_LEVEL = did("nolevel");
/** Has a page for signed-in members, but nothing says who owns it. */
const UNOWNED = did("unowned");
/** Had a public page, then deleted their account. Their records are still on their PDS and in the index. */
const ERASED = did("erased");

/** One repo or space, in memory: the records the real publishing and readers write and read. */
function memoryRepo(owner: Did, records = new Map<string, unknown>()) {
  const read = async (collection: string, rkey: string): Promise<PublicRecordRead> =>
    records.has(`${collection}/${rkey}`)
      ? { ok: true, value: records.get(`${collection}/${rkey}`) }
      : { ok: false, reason: "not_found" };
  const repo: CardRepo = {
    ...testDeps().cards,
    latestCommit: async () => ({ ok: true, cid: "head" }),
    loadPage: async () => ({ ok: true, value: records.get(`${PAGE_COLLECTION}/${MAIN_PAGE}`) ?? null }),
    loadCard: async (_did, rkey) => ({ ok: true, value: records.get(`${CARD_COLLECTION}/${rkey}`), cid: "cid" }),
    applyWrites: async (_did, writes) => {
      for (const write of writes) {
        if (write.op === "delete") records.delete(`${write.collection}/${write.rkey}`);
        else records.set(`${write.collection}/${write.rkey}`, write.record);
      }
      return { ok: true, records: [] };
    },
  };
  const fill = (visibility: string | undefined, cards: readonly Card[]) => {
    const createdAt = "2026-12-01T12:00:00.000Z";
    for (const card of cards) {
      records.set(`${CARD_COLLECTION}/${card}`, {
        $type: CARD_COLLECTION,
        content: { $type: "sh.unset.md.defs#document", text: card },
      });
    }
    records.set(`${PAGE_COLLECTION}/${MAIN_PAGE}`, {
      $type: PAGE_COLLECTION,
      createdAt,
      visibility,
      cards: cards.map((card) => ({ uri: `at://${owner}/${CARD_COLLECTION}/${card}`, visibility: card })),
    });
  };
  return { read, repo, records, fill };
}

const personal = new Map<Did, ReturnType<typeof memoryRepo>>();
const audiences = new Map<Did, Record<Audience, ReturnType<typeof memoryRepo>>>();

let postgres: TestPostgres;
let members: Awaited<ReturnType<typeof startTestMembers>>;
let fga: Awaited<ReturnType<typeof startTestOpenFga>>;
let pool: Pool;
let index: ReturnType<typeof createAppviewIndex>;
const tokens = new Map<Did, string>();
const sql = { run: async (_text: string): Promise<unknown> => undefined };

const indexed = (owner: Did, collection: string, value: unknown, rkey = MAIN_PAGE) =>
  sql.run(`INSERT INTO appview.record (did, collection, rkey, cid, rev, value)
    VALUES ('${owner}', '${collection}', '${rkey}', 'bafy', '3n3pfgfshrz2d', '${JSON.stringify(value)}')`);

/** Saves `owner`'s page at `level`, or naming none, with every card, where the real publishing puts each. */
async function savePage(owner: Did, level: string | undefined): Promise<void> {
  const visibility = readVisibility({ visibility: level });
  // Only a public card on a public page is in the public repo; the rest are in the personal space.
  const open: readonly Card[] = visibility === "public" ? ["public"] : [];
  const repo = memoryRepo(owner);
  repo.fill(level, open);
  await indexed(owner, "sh.unset.actor.profile", { $type: "sh.unset.actor.profile", displayName: "Owner" });
  for (const [path, value] of repo.records) await indexed(owner, path.split("/")[0] ?? "", value, path.split("/")[1]);
  const own = memoryRepo(owner);
  own.fill(
    level,
    CARDS.filter((card) => !open.includes(card)),
  );
  personal.set(owner, own);
  const spaces = { followers: memoryRepo(owner), friends: memoryRepo(owner), chosen: memoryRepo(owner) };
  audiences.set(owner, spaces);
  const published = await publishAudience(owner, visibility, {
    private: own.repo,
    audiences: { followers: spaces.followers.repo, friends: spaces.friends.repo, chosen: spaces.chosen.repo },
  });
  if (!published) throw new Error(`the page for ${level} was not published`);
}

/** What stands behind the API for one test: an outage of the authorizer, the viewer's own grant, or the blocks. */
type Outage = { authorizer?: boolean; viewerGrant?: boolean; blocks?: boolean };

function api(outage: Outage = {}) {
  const authorizer: Authorizer = outage.authorizer ? fga.down.authorizer : fga.access.authorizer;
  const { sessions } = members;
  return internalApi(
    testDeps({
      sessions: { current: (headers) => sessions.current(headers) },
      authorizer,
      publicProfiles: createPublicProfiles({
        plcUrl: new URL("https://plc.test"),
        dnsTimeoutMs: 100,
        index,
        // The directory knows every DID; the PDS holds nothing the index does not.
        fetch: async (input) => {
          const url = new URL(input instanceof Request ? input.url : String(input));
          if (url.host !== "plc.test") return Response.json({ error: "RecordNotFound" }, { status: 400 });
          return Response.json({
            "@context": ["https://www.w3.org/ns/did/v1"],
            id: decodeURIComponent(url.pathname.slice(1)),
            alsoKnownAs: [],
            service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: "https://pds.test" }],
          });
        },
      }),
      discoverability: { get: async () => ({ searchEngines: false, aiSearch: false }) as never },
      members: createMembers(pool),
      searchPeople: async (words, excluded) => ({
        people: (await index.people(words, 50, excluded)).map(personOf),
        more: false,
      }),
      privatePages: {
        read: async (owner, keep) => {
          const page = await publicPage(owner, personal.get(owner)?.read ?? memoryRepo(owner).read, keep);
          return page.ok ? page : { ok: false };
        },
      },
      audiencePages: createAudiencePages({
        read: async (viewer, space, owner, collection, rkey) => {
          if (outage.viewerGrant) return { ok: false, reason: "unavailable" };
          const audience = space.split("/")[2]?.replace("sh.unset.space.", "") as Audience;
          if (!ADMITTED[audience].includes(viewer)) return { ok: false, reason: "forbidden" };
          const found = await (audiences.get(owner)?.[audience] ?? memoryRepo(owner)).read(collection, rkey);
          return found.ok ? { ok: true, value: found.value, cid: null } : { ok: false, reason: "not_found" };
        },
      }),
      graph: {
        ...testDeps().graph,
        safety: async (_owner, viewer) =>
          outage.blocks
            ? { ok: false, failure: "pds_unreachable" }
            : { ok: true, value: { blocked: viewer === VIEWERS.blocked, muted: false } },
        side: async (viewer, _owner, kind) => ({
          ok: true,
          value: ADMITTED[kind === "follow" ? "followers" : "friends"].includes(viewer) ? "accepted" : "none",
        }),
      },
    }),
  );
}

const ask = async (path: string, viewer: Did | null, outage: Outage = {}, init: RequestInit = {}) => {
  const token = viewer === null ? undefined : tokens.get(viewer);
  const response = await api(outage).handle(
    new Request(`http://backend${path}`, {
      ...init,
      headers: {
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      },
    }),
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
};

/** What a request for `owner`'s page shows `viewer`: its cards by name, that it is kept from them, or the refusal. */
async function seen(owner: Did, viewer: Did | null, outage: Outage = {}, query = "") {
  const { status, body } = await ask(`/users/${owner}/profile${query}`, viewer, outage);
  if (status !== 200) return `${status} ${String(body.code)}`;
  const cards = (body.cards as { text: string }[]).map((card) => card.text).toSorted();
  return body.restricted === true && cards.length === 0 ? NOTHING : cards;
}
const sorted = (what: Seen) => (what === NOTHING ? what : what.toSorted());

beforeAll(async () => {
  postgres = await startTestPostgres();
  const database = await postgres.migratedDatabase();
  sql.run = (text) => postgres.sql(database, text);
  pool = await postgres.connectAs(database, "backend");
  index = createAppviewIndex(pool);
  members = await startTestMembers(postgres, database, WEB_ORIGIN);
  fga = await startTestOpenFga(fetch);
  const { facts } = fga.access;
  for (const member of [...Object.values(VIEWERS), ...Object.values(OWNERS), NO_PAGE, ERASED]) {
    tokens.set(member, await members.signIn(member));
    await facts.recordProfileOwner(member);
    await facts.recordAccountOwner(member);
  }
  for (const level of LEVELS) {
    const stored = level === "a level unset does not know" ? "everyone" : level;
    await savePage(OWNERS[level], stored);
    await facts.recordProfileVisibility(OWNERS[level], authzLevel(readVisibility({ visibility: stored })));
  }
  await indexed(NO_PAGE, "sh.unset.actor.profile", { $type: "sh.unset.actor.profile", displayName: "New" });
  tokens.set(UNOWNED, await members.signIn(UNOWNED));
  await savePage(UNOWNED, "signed-in");
  await savePage(NO_LEVEL, undefined);
  await facts.recordProfileVisibility(NO_LEVEL, authzLevel(readVisibility({})));
  await savePage(ERASED, "public");
  await facts.recordProfileVisibility(ERASED, "public");
  await facts.forgetMember(ERASED);
  await sql.run(`INSERT INTO app.erased_member (did) VALUES ('${ERASED}');
    DELETE FROM app.oauth_session WHERE did = '${ERASED}'`);
}, 60_000);

afterAll(async () => {
  await members?.close();
  await postgres?.stop();
});

const viewerDid = (viewer: Viewer, owner: Did): Did | null =>
  viewer === "visitor" ? null : viewer === "owner" ? owner : VIEWERS[viewer];

describe("a member's page and each of its cards", () => {
  test("the table has all seven levels, and the owners a page each", () => {
    expect(new Set<string>(LEVELS)).toEqual(new Set([...VISIBILITIES, "a level unset does not know"]));
    expect(new Set(Object.values(OWNERS)).size).toBe(LEVELS.length);
  });

  test.each(
    LEVELS.flatMap((level) =>
      (Object.entries(SEEN[level]) as [Viewer, Seen][]).map(([viewer, expected]) => [level, viewer, expected] as const),
    ),
  )("a page for %s, seen by %s", async (level, viewer, expected) => {
    const owner = OWNERS[level];
    expect(await seen(owner, viewerDid(viewer, owner))).toEqual(sorted(expected));
  });

  test.each(["visitor", "stranger", "follower", "blocked"] as const)(
    "asking to preview as another audience changes nothing for a %s",
    async (viewer) => {
      const owner = OWNERS.friends;
      expect(await seen(owner, viewerDid(viewer, owner), {}, "?as=chosen")).toBe(NOTHING);
    },
  );
});

describe("a page with something missing", () => {
  test("a member who saved no page has an empty one, kept from everyone else", async () => {
    expect(await seen(NO_PAGE, NO_PAGE)).toEqual([]);
    for (const viewer of [null, VIEWERS.stranger, VIEWERS.follower]) expect(await seen(NO_PAGE, viewer)).toBe(NOTHING);
  });

  test("a page that names no level is a public one, on which only its public cards are open to all", async () => {
    expect(await seen(NO_LEVEL, null)).toEqual(sorted(SEEN.public.visitor));
    expect(await seen(NO_LEVEL, VIEWERS.stranger)).toEqual(sorted(SEEN.public.stranger));
  });

  test("a page for signed-in members whose level was never recorded is kept from them", async () => {
    expect(await seen(UNOWNED, VIEWERS.stranger)).toBe(NOTHING);
    expect(await seen(UNOWNED, null)).toBe(NOTHING);
  });

  test("an erased member has no page for anyone, though their records are still indexed", async () => {
    for (const viewer of [null, VIEWERS.stranger, VIEWERS.follower, ERASED])
      expect(await seen(ERASED, viewer)).toBe("404 not_found");
  });

  test("a caller whose session ended with their account, or ran out, sees what a visitor sees", async () => {
    const expired = did("expired");
    tokens.set(expired, await members.signIn(expired));
    expect(await seen(OWNERS["signed-in"], ERASED)).toBe(NOTHING);
    await sql.run(`UPDATE auth."session" SET "expiresAt" = now() - interval '1 second' WHERE did = '${expired}'`);
    expect(await seen(OWNERS["signed-in"], expired)).toBe(NOTHING);
    expect(await seen(OWNERS.public, expired)).toEqual(["public"]);
  });
});

describe("people search and membership", () => {
  const found = async (viewer: Did | null) => {
    const { status, body } = await ask("/search/people", viewer);
    expect(status).toBe(200);
    return (body.data as { did: Did }[]).map(({ did: person }) => person);
  };

  test("a page is listed at the levels others can see, and never for an erased member or an unknown level", async () => {
    const listed = [
      ...(["public", "signed-in", "followers", "friends", "chosen"] as const).map((level) => OWNERS[level]),
      NO_PAGE,
      NO_LEVEL,
      UNOWNED,
    ];
    expect((await found(null)).toSorted()).toEqual(listed.toSorted());
  });

  test("a member with nothing saved has a bare page, a stranger to unset none, and an erased one none", async () => {
    expect(await ask(`/users/${VIEWERS.stranger}/profile`, null)).toMatchObject({
      status: 200,
      body: { did: VIEWERS.stranger, restricted: true, cards: [] },
    });
    expect(await seen(did("nobody"), VIEWERS.stranger)).toBe("404 not_found");
    expect(await seen(ERASED, VIEWERS.stranger)).toBe("404 not_found");
  });
});

describe("when a decision cannot be had", () => {
  const CASES: readonly {
    without: string;
    outage: Outage;
    level: Visibility;
    viewer: keyof typeof VIEWERS;
    shows: string | readonly Card[];
  }[] = [
    { without: "OpenFGA", outage: { authorizer: true }, level: "public", viewer: "stranger", shows: ["public"] },
    {
      without: "OpenFGA",
      outage: { authorizer: true },
      level: "signed-in",
      viewer: "stranger",
      shows: "503 authorization_unavailable",
    },
    { without: "OpenFGA", outage: { authorizer: true }, level: "only-me", viewer: "stranger", shows: NOTHING },
    {
      without: "the viewer's grant",
      outage: { viewerGrant: true },
      level: "public",
      viewer: "follower",
      shows: MEMBERS,
    },
    {
      without: "the viewer's grant",
      outage: { viewerGrant: true },
      level: "followers",
      viewer: "follower",
      shows: "503 pds_unreachable",
    },
    {
      without: "the viewer's grant",
      outage: { viewerGrant: true },
      level: "chosen",
      viewer: "chosen",
      shows: "503 pds_unreachable",
    },
    {
      without: "the viewer's grant",
      outage: { viewerGrant: true },
      level: "only-me",
      viewer: "chosen",
      shows: NOTHING,
    },
    { without: "the owner's blocks", outage: { blocks: true }, level: "public", viewer: "follower", shows: ["public"] },
    { without: "the owner's blocks", outage: { blocks: true }, level: "followers", viewer: "follower", shows: NOTHING },
  ];

  test.each(CASES)("without $without, a page for $level seen by $viewer", async ({ outage, level, viewer, shows }) => {
    const shown = await seen(OWNERS[level], VIEWERS[viewer], outage);
    expect(shown).toEqual(typeof shows === "string" ? shows : shows.toSorted());
  });
});

/** One route for each thing a route can need (route-policies.test.ts lists every route with its need). */
const OWN_ROUTES: readonly [need: string, route: string, body: unknown][] = [
  ["profile read", "GET /me/profile", undefined],
  ["profile update", "PATCH /me/page", { visibility: "public" }],
  ["account manage_security", "GET /me/passkeys", undefined],
  ["account read_notifications", "GET /me/notifications", undefined],
  ["account manage_notifications", "POST /me/notifications/seen", { upTo: "00000000-0000-4000-8000-000000000001" }],
  ["account delete", "GET /me/account/deletion-request", undefined],
  ["account export", "GET /me/export", undefined],
];

describe("a member's own routes", () => {
  /** The guard's refusal, or `through`: past it, the first port the route calls is not there (test-deps), a 500. */
  const guard = async (route: string, body: unknown, caller: Did | null, outage: Outage = {}) => {
    const [method = "", path = ""] = route.split(" ");
    const { status, body: answer } = await ask(path, caller, outage, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const answered = `${status} ${String(answer.code)}`;
    return answered === "500 failed" ? "through" : answered;
  };

  test.each(OWN_ROUTES)("%s: %s lets through only a member recorded as the owner", async (_need, route, body) => {
    expect(await guard(route, body, VIEWERS.stranger)).toBe("through");
    expect(await guard(route, body, UNOWNED)).toBe("403 forbidden");
    expect(await guard(route, body, null)).toBe("401 no_session");
    expect(await guard(route, body, ERASED)).toBe("401 no_session");
    expect(await guard(route, body, VIEWERS.stranger, { authorizer: true })).toBe("503 authorization_unavailable");
  });
});
