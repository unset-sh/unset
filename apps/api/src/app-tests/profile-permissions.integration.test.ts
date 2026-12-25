// Who sees what of a member's page, and who may use a member's own routes, through the internal API: real sessions and
// the AppView index in Postgres, the decisions made there, and the pages the real publishing leaves in each space. Only the network stands in: the DID
// directory, the owner's PDS, and the space hosts, which admit whoever `ADMITTED` names. Fails, never skips, without
// Postgres.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { type Authorizer, principalOf, type ProfileVisibility } from "../shared/authz/index.ts";
import { createPublicPages, type PublicPages } from "../shared/authz/public-page.ts";
import { type Did, parseDid } from "../shared/identity/index.ts";
import { asUser } from "../shared/identity/test-user.ts";
import { routeAuthz } from "../shared/http/route-guards.ts";
import type { CardRepo } from "../shared/documents/card-repo.ts";
import { setCardVisibility } from "../modules/page/card-visibility.ts";
import { CARD_COLLECTION, type CardRef, publicPage, type PublicRecordRead } from "../shared/documents/public-page.ts";
import {
  authzLevel,
  MAIN_PAGE,
  PAGE_COLLECTION,
  readVisibility,
  VISIBILITIES,
  type Visibility,
} from "../shared/documents/visibility.ts";
import { createDiscoverability } from "../modules/profile/discoverability/discoverability.ts";
import { personOf } from "../modules/search/people.ts";
import { type Audience } from "../shared/records/audience.ts";
import { publishAudience } from "../modules/page/audience-copies.ts";
import { createAudiencePages } from "../libs/atproto/audience-pages.ts";
import { didDocument, online } from "../libs/atproto/identity.fake.ts";
import { memberClient } from "../libs/atproto/pds/repo-client.ts";
import { spaceHost } from "../libs/atproto/space-host.fake.ts";
import { createSpaceReader, type SpaceReaderOptions } from "../libs/atproto/space-reader.ts";
import { createPublicProfiles } from "../libs/atproto/public-profile.ts";
import { startTestMembers } from "../libs/auth/test-members.ts";
import { createAppviewIndex } from "../libs/postgres/appview-index.ts";
import { createErasedMembers } from "../libs/postgres/erased-members.ts";
import { createDiscoverabilityStore } from "../libs/postgres/discoverability-store.ts";
import { createPictureServers } from "../libs/postgres/picture-servers.ts";
import { createNotificationStore } from "../libs/postgres/notification-store.ts";
import { createPageNarrowings } from "../libs/postgres/page-narrowings.ts";
import { createPostgresAuthorizer, createProfileLevels, createStandings } from "../libs/postgres/authorizer.ts";
import { createPool, type Pool } from "../libs/postgres/pool.ts";
import { nothingHidden } from "../libs/postgres/test-choices.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { createNotifications } from "../modules/notifications/service.ts";
import { createLogger } from "../shared/log/index.ts";
import { internalApi } from "../app.ts";
import { testDeps, WEB_ORIGIN } from "./test-deps/index.ts";
import { OPEN_WHILE_INACTIVE } from "./test-deps/inactive-routes.ts";
import { sampleOf } from "./test-deps/route-samples.ts";
import { silent } from "../libs/postgres/test-log.ts";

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

/** Their own side of both relationships still says accepted, but the owners' space hosts let them in no longer. */
const REVOKED = did("revoked");
/** The hosts still let them into both spaces, but their own side of both relationships has ended. */
const ENDED = did("ended");

/**
 * Inactive accounts, by the status the index holds. Their records are in the index, their PDS still serves them, and
 * the owners' spaces would still let them in.
 */
const INACTIVE = { suspended: did("suspended"), deactivated: did("deactivated") } as const;
/** Whom the owners' space hosts let in. */
const ADMITTED: Record<Audience, readonly Did[]> = {
  followers: [VIEWERS.follower, VIEWERS.blocked, ENDED, ...Object.values(INACTIVE)],
  friends: [VIEWERS.friend, VIEWERS.blocked, ENDED, ...Object.values(INACTIVE)],
  chosen: [VIEWERS.chosen, VIEWERS.blocked, ...Object.values(INACTIVE)],
};
/** Whose own side of the relationship says accepted. */
const ACCEPTED: Record<"follow" | "friend", readonly Did[]> = {
  follow: [VIEWERS.follower, VIEWERS.blocked, REVOKED, ...Object.values(INACTIVE)],
  friend: [VIEWERS.friend, VIEWERS.blocked, REVOKED, ...Object.values(INACTIVE)],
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
/** Had a page kept from everyone, or from some, and deleted its record with another app; their cards are still there. */
const DELETED = {
  "signed-in": did("gonesigned"),
  followers: did("gonefollow"),
  friends: did("gonefriend"),
  chosen: did("gonechosen"),
  "only-me": did("goneonly"),
} as const;
/** The same, and then another app wrote a new page that names no level, with one public card. */
const REMADE = {
  "signed-in": did("remadesigned"),
  followers: did("remadefollow"),
  friends: did("remadefriend"),
  chosen: did("remadechosen"),
  "only-me": did("remadeonly"),
} as const;
/** Saved a page that names no level. */
const NO_LEVEL = did("nolevel");
/** Has a session and a page for signed-in members, but nothing says who owns either. */
const UNOWNED = did("unowned");
/** Has a public page and a public level on record, but no account here to own them. */
const UNCLAIMED = did("unclaimed");
/** Never signed in to unset.sh; another app wrote their public page. */
const OUTSIDER = did("outsider");
/** Had a public page, then deleted their account. Their records are still on their PDS and in the index. */
const ERASED = did("erased");
/** Erased as well, and then a level was recorded by work that began before the erasure. */
const ERASED_LATE = did("erasedlate");
/** Erased and back, by what their page's record still says, which was held for them before it. */
const RETURNED = {
  public: did("backpublic"),
  "signed-in": did("backsigned"),
  followers: did("backfollow"),
  friends: did("backfriend"),
  chosen: did("backchosen"),
} as const;
/** Public pages for which the authorizer holds a stricter level, or none, as while a narrowing is under way. */
const STRICTER = {
  "owner-only": did("strictowner"),
  "signed-in": did("strictsigned"),
  none: did("strictnone"),
} as const;
/** A public page whose public record lists cards for fewer people, one at a level unset does not know. */
const MISPLACED = did("misplaced");
/** Made their public card private, but it could not be taken out of the public repo. */
const HALF_MOVED = did("halfmoved");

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
    loadCard: async (_did, rkey) => {
      const value = records.get(`${CARD_COLLECTION}/${rkey}`);
      return value === undefined ? { ok: false, failure: "not_found" } : { ok: true, value, cid: "cid" };
    },
    listRecords: async (_did, collection) => ({
      ok: true,
      records: [...records]
        .filter(([path]) => path.startsWith(`${collection}/`))
        .map(([path, value]) => ({ rkey: path.slice(collection.length + 1), cid: "cid", value })),
    }),
    applyWrites: async (_did, writes) => {
      for (const write of writes) {
        if (write.op === "delete") records.delete(`${write.collection}/${write.rkey}`);
        else records.set(`${write.collection}/${write.rkey}`, write.record);
      }
      return { ok: true, records: [] };
    },
  };
  const fill = (visibility: string | undefined, cards: readonly string[]) => {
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

/** The level each owner's own page record says. */
const LEVEL_ON_RECORD = new Map<Did, Visibility>();
/** What each owner's PDS holds in their public repo, and in their personal space. */
const inRepo = new Map<Did, CardRepo>();
const personal = new Map<Did, ReturnType<typeof memoryRepo>>();
const audiences = new Map<Did, Record<Audience, ReturnType<typeof memoryRepo>>>();

let postgres: TestPostgres;
let members: Awaited<ReturnType<typeof startTestMembers>>;
let pool: Pool;
/** A database nothing answers for. */
let unreachable: Pool;
let index: ReturnType<typeof createAppviewIndex>;

type Deciding = { readonly authorizer: Authorizer; readonly publicPages: PublicPages };
/** Who decides: Postgres; without the authorizer's answers alone; or with the whole database away. */
let deciding: Record<"up" | "no decision" | "down", Deciding>;
const tokens = new Map<Did, string>();
/** The records a member's PDS serves, by path; it answers for no other member. */
const served = new Map<Did, ReadonlyMap<string, unknown>>();
/** The revision the index has every record from, and the one a member's PDS is at, unless `heads` says another. */
const REV = "3n3pfgfshrz2d";
const COMMIT = "bafyreiclp443lavogvhj3d2ob2cxbfuscni2k5jk7bebjzg7khl3esabwq";
const heads = new Map<Did, string>();
/** What a member's PDS says of the account when it is asked: active, unless it is named here. */
const hosted = new Map<Did, "inactive" | "no answer">();
/** The accounts whose PDS was asked whether it serves them, in turn. */
const statusAsked: string[] = [];
const sql = { run: async (_text: string): Promise<unknown> => undefined };

const indexed = (owner: Did, collection: string, value: unknown, rkey = MAIN_PAGE) =>
  sql.run(`INSERT INTO appview.record (did, collection, rkey, cid, rev, value)
    VALUES ('${owner}', '${collection}', '${rkey}', 'bafy', '${REV}', '${JSON.stringify(value)}')`);

const PROFILE = { $type: "sh.unset.actor.profile", displayName: "Owner" };

/** Saves `owner`'s page at `level`, or naming none, with every card, where the real publishing puts each. */
async function savePage(owner: Did, level: string | undefined): Promise<void> {
  const visibility = readVisibility({ visibility: level });
  LEVEL_ON_RECORD.set(owner, visibility);
  // Only a public card on a public page is in the public repo; the rest are in the personal space.
  const open: readonly Card[] = visibility === "public" ? ["public"] : [];
  const repo = memoryRepo(owner);
  repo.fill(level, open);
  inRepo.set(owner, repo.repo);
  await indexRepo(owner, repo.records);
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

/** Puts what `owner`'s public repo holds in the index, and a profile beside it. */
async function indexRepo(owner: Did, records: ReadonlyMap<string, unknown>): Promise<void> {
  await indexed(owner, "sh.unset.actor.profile", PROFILE);
  for (const [path, value] of records) await indexed(owner, path.split("/")[0] ?? "", value, path.split("/")[1]);
}

/** What stands behind the API for one test, by what is away: the database decisions are made from, the viewer's own grant, or the blocks. */
type Outage = { authorizer?: boolean; viewerGrant?: boolean; blocks?: boolean };

/** The public pages as their members' own repos and the index of them give them. */
const profilesOnRecord = () =>
  createPublicProfiles(
    online({
      index,
      covers: () => true,
      narrowings: createPageNarrowings(pool),
      // The directory knows every DID; the PDS holds only what `served` says.
      fetch: async (input) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.pathname === "/xrpc/com.atproto.sync.getRepoStatus") {
          const who = url.searchParams.get("did") as Did;
          statusAsked.push(who);
          const says = hosted.get(who);
          return says === "no answer"
            ? Response.json({ error: "InternalServerError" }, { status: 503 })
            : Response.json({ did: who, active: says === undefined, ...(says && { status: "deactivated" }) });
        }
        if (url.pathname === "/xrpc/com.atproto.sync.getLatestCommit") {
          const head = heads.get(url.searchParams.get("did") as Did) ?? REV;
          return head === "no answer"
            ? Response.json({ error: "InternalServerError" }, { status: 503 })
            : Response.json({ cid: COMMIT, rev: head });
        }
        if (url.host !== "plc.test") {
          const [repo, path] = [
            url.searchParams.get("repo"),
            `${url.searchParams.get("collection")}/${url.searchParams.get("rkey")}`,
          ];
          const value = served.get(repo as Did)?.get(path);
          return value === undefined
            ? Response.json({ error: "RecordNotFound" }, { status: 400 })
            : Response.json({ uri: `at://${repo}/${path}`, value });
        }
        return Response.json({
          "@context": ["https://www.w3.org/ns/did/v1"],
          id: decodeURIComponent(url.pathname.slice(1)),
          alsoKnownAs: [],
          service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: "https://pds.test" }],
        });
      },
    }),
  );

function api(outage: Outage = {}, ports: Parameters<typeof testDeps>[0] = {}) {
  const { authorizer, publicPages } = deciding[outage.authorizer ? "down" : "up"];
  const { sessions } = members;
  return internalApi(
    testDeps({
      sessions: { current: (headers) => sessions.current(headers), list: (headers) => sessions.list(headers) },
      authorizer,
      publicPages,
      publicProfiles: profilesOnRecord(),
      discoverability: { get: async () => ({ searchEngines: false, aiSearch: false }) as never },
      pictureServers: createPictureServers(pool, () => Promise.resolve(true)),
      searchPeople: async (words, excluded) => ({
        people: (await index.people(words, 50, excluded)).map((row) => personOf(row, { status: "invalid" })),
        more: false,
      }),
      cards: {
        loadPage: (did) => (inRepo.get(did) ?? memoryRepo(did).repo).loadPage(did),
        listRecords: (did, collection) => (inRepo.get(did) ?? memoryRepo(did).repo).listRecords(did, collection),
      },
      privateCards: {
        loadPage: (did) => (personal.get(did) ?? memoryRepo(did)).repo.loadPage(did),
        listRecords: (did, collection) => (personal.get(did) ?? memoryRepo(did)).repo.listRecords(did, collection),
      },
      privatePages: {
        read: async (owner, keep) => {
          const listed: CardRef[] = [];
          const page = await publicPage(owner, personal.get(owner)?.read ?? memoryRepo(owner).read, (ref) => {
            listed.push(ref);
            return keep(ref);
          });
          return page.ok ? { ...page, listed } : { ok: false, listed };
        },
      },
      audiencePages: createAudiencePages(() => ({
        read: async (viewer, space, owner, collection, rkey) => {
          if (outage.viewerGrant) return { ok: false, reason: "unavailable" };
          const audience = space.split("/")[2]?.replace("sh.unset.space.", "") as Audience;
          if (!ADMITTED[audience].includes(viewer)) return { ok: false, reason: "forbidden" };
          const found = await (audiences.get(owner)?.[audience] ?? memoryRepo(owner)).read(collection, rkey);
          return found.ok ? { ok: true, value: found.value, cid: null } : { ok: false, reason: "not_found" };
        },
      })),
      graph: {
        ...testDeps().graph,
        safety: async (_owner, viewer) =>
          outage.blocks
            ? { ok: false, failure: "pds_unreachable" }
            : { ok: true, value: { blocked: viewer === VIEWERS.blocked, muted: false } },
        side: async (viewer, _owner, kind) => ({
          ok: true,
          value: ACCEPTED[kind].includes(viewer) ? "accepted" : "none",
        }),
      },
      ...ports,
    }),
  );
}

const ask = async (
  path: string,
  viewer: Did | null,
  outage: Outage = {},
  init: RequestInit = {},
  ports: Parameters<typeof testDeps>[0] = {},
) => {
  const token = viewer === null ? undefined : tokens.get(viewer);
  const response = await api(outage, ports).handle(
    new Request(`http://backend${path}`, {
      ...init,
      headers: {
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      },
    }),
  );
  const body = response.status === 204 ? {} : ((await response.json()) as Record<string, unknown>);
  return { status: response.status, body };
};

/** What a request for `owner`'s page shows `viewer`: its cards by name, that it is kept from them, or the refusal. */
async function seen(
  owner: Did,
  viewer: Did | null,
  outage: Outage = {},
  query = "",
  ports: Parameters<typeof testDeps>[0] = {},
) {
  const { status, body } = await ask(`/users/${owner}/profile${query}`, viewer, outage, {}, ports);
  if (status !== 200) return `${status} ${String(body.code)}`;
  const cards = (body.cards as { text: string }[]).map((card) => card.text).toSorted();
  return body.restricted === true && cards.length === 0 ? NOTHING : cards;
}
const sorted = (what: Seen) => (what === NOTHING ? what : what.toSorted());

/**
 * A reader over an owner's host that is as a PDS is: it looks at its list when it gives a credential, and not when it
 * answers with one. `answers` is waited for before each record of `collection`; `asked` are the records asked for.
 */
async function hostWithList(
  viewer: Did,
  records: ReadonlyMap<string, unknown>,
  answers: (collection: string | null) => Promise<void> = async () => {},
) {
  const list = new Set<string>([viewer]);
  const asked: string[] = [];
  const host = await spaceHost();
  const session = (by: Did) => ({ fetchHandler: async () => Response.json({ token: `${by} ${host.delegation()}` }) });
  const reading = online<SpaceReaderOptions>({
    pdsCall: async (_context, by, op) => ({
      kind: "ok",
      value: await op(session(by) as never, memberClient(session(by), by)),
    }),
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.host === "plc.test") {
        const asked = decodeURIComponent(url.pathname.slice(1));
        return Response.json({
          ...didDocument(asked, "https://pds.test"),
          verificationMethod: [host.verificationMethod(asked)],
        });
      }
      if (url.pathname.endsWith("authorizeSpaceSync")) {
        const request = input instanceof Request ? new Request(input, init) : new Request(String(input), init);
        const { delegationToken } = (await request.clone().json()) as { delegationToken: string };
        return list.has(delegationToken.split(" ")[0] ?? "")
          ? host.credential({ input: request })
          : Response.json({ error: "NotAuthorized", message: "not on the list" }, { status: 403 });
      }
      // As a request goes: one whose time is over already is not sent.
      (init?.signal ?? (input instanceof Request ? input.signal : undefined))?.throwIfAborted();
      asked.push(url.searchParams.get("rkey") ?? "");
      await answers(url.searchParams.get("collection"));
      const value = records.get(`${url.searchParams.get("collection")}/${url.searchParams.get("rkey")}`);
      return value === undefined
        ? Response.json({ error: "RecordNotFound", message: "none" }, { status: 400 })
        : host.record({ input, init }, value as object);
    },
  });
  return { reading, list, asked };
}

beforeAll(async () => {
  postgres = await startTestPostgres();
  const database = await postgres.migratedDatabase();
  sql.run = (text) => postgres.sql(database, text);
  pool = await postgres.connectAs(database, "backend");
  index = createAppviewIndex(pool);
  members = await startTestMembers(postgres, database, WEB_ORIGIN);
  const log = createLogger({ service: "backend", commit: "0".repeat(40), env: "test", write: () => undefined });
  unreachable = createPool({
    connection: { ...(await postgres.connectionAs(database, "backend")), port: 9 },
    service: "test",
    max: 1,
    connectTimeoutS: 1,
    log: silent,
  });
  /** As wiring/authz.ts puts them together. */
  const together = (authorizer: Authorizer, database: Pool): Deciding => ({
    authorizer,
    publicPages: createPublicPages({ authorizer, standings: createStandings(database, 2_000) }),
  });
  const away = createPostgresAuthorizer({ pool: unreachable, log });
  deciding = {
    up: together(createPostgresAuthorizer({ pool, log, timeoutMs: 2_000 }), pool),
    "no decision": together(away, pool),
    down: together(away, unreachable),
  };
  const levels = createProfileLevels(pool);
  const recordLevel = async (owner: Did, level: ProfileVisibility) =>
    levels.record(owner, level, await levels.readingNow());
  const signedIn = [
    ...[...Object.values(VIEWERS), ...Object.values(OWNERS), REVOKED, ENDED],
    ...[NO_PAGE, NO_LEVEL, ERASED, ERASED_LATE, ...Object.values(RETURNED), ...Object.values(DELETED)],
    ...Object.values(REMADE),
    ...[...Object.values(STRICTER), MISPLACED, HALF_MOVED, ...Object.values(INACTIVE)],
  ];
  for (const member of signedIn) tokens.set(member, await members.signIn(member));
  for (const level of LEVELS) {
    const stored = level === "a level unset does not know" ? "everyone" : level;
    await savePage(OWNERS[level], stored);
    await recordLevel(OWNERS[level], authzLevel(readVisibility({ visibility: stored })));
  }
  for (const [level, owner] of Object.entries(DELETED)) {
    await savePage(owner, level);
    await sql.run(`DELETE FROM appview.record WHERE did = '${owner}' AND collection = '${PAGE_COLLECTION}'`);
    inRepo.delete(owner);
    // What the worker records when it finds no page.
    await recordLevel(owner, authzLevel(readVisibility(null)));
  }
  for (const [level, owner] of Object.entries(REMADE)) {
    await savePage(owner, level);
    await sql.run(`DELETE FROM appview.record WHERE did = '${owner}'`);
    const repo = memoryRepo(owner);
    repo.fill(undefined, ["public"]);
    inRepo.set(owner, repo.repo);
    // A profile with no name, so that people search, which answers 50 at most, stays about the others.
    await indexed(owner, "sh.unset.actor.profile", { $type: "sh.unset.actor.profile" });
    for (const [path, value] of repo.records) await indexed(owner, path.split("/")[0] ?? "", value, path.split("/")[1]);
    // What the worker records when it reads the new page.
    await recordLevel(owner, authzLevel(readVisibility({})));
  }
  await indexed(NO_PAGE, "sh.unset.actor.profile", { $type: "sh.unset.actor.profile", displayName: "New" });
  tokens.set(UNOWNED, await members.signIn(UNOWNED));
  await sql.run(`DELETE FROM auth.account WHERE "accountId" = '${UNOWNED}'`);
  await savePage(UNOWNED, "signed-in");
  await savePage(OUTSIDER, "public");
  await savePage(UNCLAIMED, "public");
  await recordLevel(UNCLAIMED, "public");
  await savePage(NO_LEVEL, undefined);
  await recordLevel(NO_LEVEL, authzLevel(readVisibility({})));
  for (const erased of [ERASED, ERASED_LATE]) {
    await savePage(erased, "public");
    await recordLevel(erased, "public");
    await sql.run(`INSERT INTO app.erased_member (did) VALUES ('${erased}');
      DELETE FROM auth.session WHERE did = '${erased}';
      DELETE FROM app.oauth_session WHERE did = '${erased}'`);
    await levels.forgetMember(erased);
  }
  await recordLevel(ERASED_LATE, "public");
  const erasures = createErasedMembers(pool, { pool, log }, (_did, work) => work(new AbortController().signal));
  for (const [name, back] of Object.entries(RETURNED)) {
    await savePage(back, name);
    await recordLevel(back, authzLevel(readVisibility({ visibility: name })));
    await sql.run(`INSERT INTO app.erased_member (did) VALUES ('${back}')`);
    await levels.forgetMember(back);
    await erasures.returned(back, false);
    await sql.run(`SELECT app.come_back('${back}')`);
  }
  // Their PDS ended unset's grant with the account, so only their records can still show them.
  for (const owner of Object.values(INACTIVE)) await sql.run(`DELETE FROM app.oauth_session WHERE did = '${owner}'`);
  for (const [level, owner] of Object.entries(STRICTER)) {
    await savePage(owner, "public");
    if (level !== "none") await recordLevel(owner, authzLevel(readVisibility({ visibility: level })));
  }
  for (const owner of [MISPLACED, HALF_MOVED, ...Object.values(INACTIVE)]) await recordLevel(owner, "public");
}, 60_000);

afterAll(async () => {
  await unreachable?.close();
  await members?.close();
  await postgres?.stop();
});

/** Runs `work` with `owner`'s page read again since they came back, at `level`. */
async function whileRead(owner: Did, level: string, work: () => Promise<void>): Promise<void> {
  const levels = createProfileLevels(pool);
  await levels.record(owner, authzLevel(readVisibility({ visibility: level })), await levels.readingNow());
  try {
    await work();
  } finally {
    await sql.run(`UPDATE app.profile_level SET verified = false WHERE did = '${owner}'`);
  }
}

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

  test.each(Object.entries(DELETED))(
    "a page for %s whose record was deleted elsewhere shows its cards to its owner alone",
    async (_level, owner) => {
      for (const viewer of [null, ...Object.values(VIEWERS)]) expect(await seen(owner, viewer)).toBe(NOTHING);
      expect(await seen(owner, owner)).toEqual(sorted(CARDS));
      for (const audience of ["public", "followers", "friends", "chosen"])
        expect(await seen(owner, owner, {}, `?as=${audience}`)).toBe(NOTHING);
    },
  );

  test.each([
    ["at a later revision than the index knows", "3n3pfgfshrz2e", NOTHING],
    ["behind what the index knows", "3n3pfgfshrz2c", "503 pds_unreachable"],
    ["not saying where it is", "no answer", "503 pds_unreachable"],
  ])("a page that is not there, with its member's server %s", async (_where, head, answer) => {
    // Only a server that is not behind can say that there is no page: an older state may be from before it was made.
    for (const owner of [NO_PAGE, ...Object.values(DELETED)]) {
      heads.set(owner, head);
      try {
        for (const viewer of [null, VIEWERS.stranger, VIEWERS.follower]) expect(await seen(owner, viewer)).toBe(answer);
        expect(await seen(owner, owner)).toEqual(owner === NO_PAGE ? [] : sorted(CARDS));
      } finally {
        heads.delete(owner);
      }
    }
  });

  test.each([...Object.entries(REMADE), ["no one in particular", NO_LEVEL]] as const)(
    "a page for %s, made again with no level, shows others only the cards in its public repo",
    async (_level, owner) => {
      for (const viewer of [null, ...Object.values(VIEWERS)]) expect(await seen(owner, viewer)).toEqual(["public"]);
      expect(await seen(owner, owner)).toEqual(sorted(CARDS));
      for (const audience of ["public", "followers", "friends", "chosen"])
        expect(await seen(owner, owner, {}, `?as=${audience}`)).toEqual(["public"]);
      expect(await seen(owner, VIEWERS.stranger, { authorizer: true })).toBe("503 authorization_unavailable");
    },
  );

  test("a page for signed-in members whose level was never recorded is kept from them", async () => {
    expect(await seen(UNOWNED, VIEWERS.stranger)).toBe(NOTHING);
    expect(await seen(UNOWNED, null)).toBe(NOTHING);
  });

  test("someone who never signed in here has the public page their records say, and no more", async () => {
    for (const viewer of [null, VIEWERS.stranger, VIEWERS.blocked]) {
      expect(await seen(OUTSIDER, viewer)).toEqual(["public"]);
      expect(await seen(OUTSIDER, viewer, { authorizer: true })).toBe("503 authorization_unavailable");
    }
  });

  test.each([
    ["a public page nobody here owns", UNCLAIMED, NOTHING],
    ["an erased member's page, its level recorded late", ERASED_LATE, "404 not_found"],
  ] as const)("%s reaches nobody", async (_what, owner, answer) => {
    const resource = { kind: "profile", id: owner } as const;
    for (const viewer of [null, ...Object.values(VIEWERS)]) {
      const asker = principalOf(viewer === null ? null : { did: viewer });
      expect(await deciding.up.authorizer.may(asker, "read", resource)).toBe("deny");
      expect(await seen(owner, viewer)).toBe(answer);
    }
  });

  test("an erased member has no page for anyone, though their records are still indexed", async () => {
    for (const viewer of [null, VIEWERS.stranger, VIEWERS.follower, ERASED]) {
      expect(await seen(ERASED, viewer)).toBe("404 not_found");
      expect(await seen(ERASED_LATE, viewer)).toBe("404 not_found");
    }
  });

  test.each([
    ["public", "someone signed out", null, ["public"]],
    ["public", "a member", VIEWERS.stranger, MEMBERS],
    ["public", "someone they blocked", VIEWERS.blocked, ["public"]],
    ["public", "a follower", VIEWERS.follower, FOLLOWERS],
    ["signed-in", "a member", VIEWERS.stranger, MEMBERS],
    ["signed-in", "a friend", VIEWERS.friend, FRIENDS],
    ["followers", "a follower", VIEWERS.follower, FOLLOWERS],
    ["friends", "a friend", VIEWERS.friend, FRIENDS],
    ["chosen", "someone they chose", VIEWERS.chosen, CHOSEN],
  ] as const)(
    "a member back from an erasure has their %s page kept from %s until it is read again",
    async (level, _who, viewer, then) => {
      const owner = RETURNED[level];
      expect(await seen(owner, viewer)).toBe(NOTHING);
      await whileRead(owner, level, async () => expect(await seen(owner, viewer)).toEqual(sorted(then)));
    },
  );

  test("people search lists a member back from an erasure only once their page is read again", async () => {
    const listed = async () => {
      const { body } = await ask("/search/people", null);
      return (body.data as { did: Did }[]).map((person) => person.did);
    };
    for (const [level, owner] of Object.entries(RETURNED)) {
      expect({ level, listed: (await listed()).includes(owner) }).toEqual({ level, listed: false });
      await whileRead(owner, level, async () => expect(await listed()).toContain(owner));
    }
  });

  test("a picture on a card for followers is kept from a follower until the page is read again", async () => {
    const owner = RETURNED.followers;
    const [rkey, cid] = ["3n3pfgfshrz2d", "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy"];
    const uri = `at://${owner}/sh.unset.embed.image/${rkey}`;
    const spaces = audiences.get(owner);
    const path = `${CARD_COLLECTION}/followers`;
    const text = spaces?.followers.records.get(path);
    spaces?.followers.records.set(path, {
      $type: CARD_COLLECTION,
      content: { $type: "sh.unset.card.pictures", images: [{ image: { uri, cid }, alt: "" }] },
    });
    const picture = async () => {
      const response = await api(
        {},
        {
          libraryImages: { read: async () => ({ ok: false, reason: "not_found" }) },
          privateImages: { read: async () => ({ ok: true, bytes: new Uint8Array([1]) }) },
        },
      ).handle(
        new Request(`http://backend/users/${owner}/images/${rkey}/${cid}`, {
          headers: { authorization: `Bearer ${tokens.get(VIEWERS.follower)}` },
        }),
      );
      return response.status;
    };
    try {
      expect(await picture()).toBe(404);
      await whileRead(owner, "followers", async () => expect(await picture()).toBe(200));
    } finally {
      spaces?.followers.records.set(path, text);
    }
  });

  test("a picture on a card for followers is refused to someone taken off the list on their next request", async () => {
    const owner = OWNERS.followers;
    const viewer = VIEWERS.follower;
    const [rkey, cid] = ["3n3pfgfshrz2d", "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy"];
    const records = new Map(audiences.get(owner)?.followers.records);
    const uri = `at://${owner}/sh.unset.embed.image/${rkey}`;
    records.set(`${CARD_COLLECTION}/followers`, {
      $type: CARD_COLLECTION,
      content: { $type: "sh.unset.card.pictures", images: [{ image: { uri, cid }, alt: "" }] },
    });
    const { reading, list } = await hostWithList(viewer, records);
    const served = api(
      {},
      {
        audiencePages: createAudiencePages(() => createSpaceReader(reading)),
        libraryImages: { read: async () => ({ ok: false, reason: "not_found" }) },
        privateImages: { read: async () => ({ ok: true, bytes: new Uint8Array([1]) }) },
      },
    );
    const picture = async () => {
      const response = await served.handle(
        new Request(`http://backend/users/${owner}/images/${rkey}/${cid}`, {
          headers: { authorization: `Bearer ${tokens.get(viewer)}` },
        }),
      );
      return response.status;
    };
    expect(await picture()).toBe(200);
    list.delete(viewer);
    expect(await picture()).toBe(404);
  });

  test("someone taken off the list while the page's cards are read gets nothing once the read's time is over", async () => {
    const owner = OWNERS.followers;
    const viewer = VIEWERS.follower;
    const names = Array.from({ length: 24 }, (_, at) => `card${at}`);
    const records = new Map<string, object>([
      [
        `${PAGE_COLLECTION}/${MAIN_PAGE}`,
        {
          $type: PAGE_COLLECTION,
          visibility: "followers",
          cards: names.map((name) => ({ uri: `at://${owner}/${CARD_COLLECTION}/${name}`, visibility: "followers" })),
        },
      ],
      ...names.map(
        (name) =>
          [
            `${CARD_COLLECTION}/${name}`,
            { $type: CARD_COLLECTION, content: { $type: "sh.unset.md.defs#document", text: name } },
          ] as const,
      ),
    ]);
    // The host answers one card, and the others once the test lets it.
    const [held, rest] = [Promise.withResolvers<"held">(), Promise.withResolvers<void>()];
    let holds = false;
    let answered = false;
    const { reading, list, asked } = await hostWithList(viewer, records, async (collection) => {
      if (!holds || collection !== CARD_COLLECTION) return;
      if (!answered) {
        answered = true;
        return;
      }
      held.resolve("held");
      await rest.promise;
    });
    const reads: Promise<unknown>[] = [];
    const pages = createAudiencePages(() => createSpaceReader(reading));
    const audiencePages: typeof pages = {
      ...pages,
      read: (...what) => {
        const found = pages.read(...what);
        reads.push(found);
        return found;
      },
    };
    const read = (readMs: number) =>
      seen(owner, viewer, {}, "", {
        readMs,
        audiencePages,
        privatePages: {
          read: async (_owner, keep) => {
            const listed = names.map((rkey) => ({
              uri: `at://${owner}/${CARD_COLLECTION}/${rkey}`,
              rkey,
              visibility: "followers",
            })) as unknown as CardRef[];
            return { ok: true, cards: [], listed: listed.filter((ref) => keep(ref) || true) };
          },
        },
      });
    const whole = await read(60_000);
    expect(whole).toEqual(names.toSorted());

    // Each audience's space is asked for its copy.
    const all = asked.splice(0).length;
    // `readMs` is what one read may take in all, begun as `AbortSignal.timeout(readMs)` (shared/change-time.ts), and no
    // call in it is given this number. So the first signal asked for with it is the read's time, which is over when the
    // test says so. Any other, and each call's own, ends by the clock, long after the test.
    const READ = 61_000;
    const over = new AbortController();
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    let begun = false;
    const timed = spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      if (ms !== READ || begun) return timeout(ms);
      begun = true;
      return over.signal;
    });
    try {
      holds = true;
      const under = read(READ);
      // The read's own answer, should it need no second card request.
      expect(await Promise.race([held.promise, under])).toBe("held");
      // The host gave them a credential, and does not look at its list again for the cards.
      list.delete(viewer);
      const sent = asked.length;
      over.abort();
      rest.resolve();
      expect(await under).toBe("503 pds_unreachable");
      await Promise.allSettled(reads);
      expect(asked).toHaveLength(sent);
      expect(sent).toBeLessThan(all);
    } finally {
      timed.mockRestore();
    }
  });

  test("a reader whose account's deletion begins while the page is read gets nothing of it", async () => {
    const owner = OWNERS.followers;
    const viewer = did("leaving");
    tokens.set(viewer, await members.signIn(viewer));
    const follows = {
      ...testDeps().graph,
      safety: async () => ({ ok: true as const, value: { blocked: false, muted: false } }),
      side: async () => ({ ok: true as const, value: "accepted" as const }),
    };
    const uri = `at://${owner}/${CARD_COLLECTION}/one`;
    const records = new Map<string, object>([
      [
        `${PAGE_COLLECTION}/${MAIN_PAGE}`,
        { $type: PAGE_COLLECTION, visibility: "followers", cards: [{ uri, visibility: "followers" }] },
      ],
      [
        `${CARD_COLLECTION}/one`,
        { $type: CARD_COLLECTION, content: { $type: "sh.unset.md.defs#document", text: "one" } },
      ],
    ]);
    let leaves = false;
    const { reading } = await hostWithList(viewer, records, async () => {
      if (!leaves) return;
      await sql.run(`INSERT INTO app.erasure_pending (did, next_at, kind) VALUES ('${viewer}', now(), 'deletion')
        ON CONFLICT DO NOTHING`);
    });
    const listed = [{ uri, rkey: "one", visibility: "followers" }] as unknown as CardRef[];
    const read = () =>
      seen(owner, viewer, {}, "", {
        narrowings: createPageNarrowings(pool),
        graph: follows,
        audiencePages: createAudiencePages(() => createSpaceReader(reading)),
        privatePages: {
          read: async (_owner, keep) => ({ ok: true, cards: [], listed: listed.filter((ref) => keep(ref) || true) }),
        },
      });
    expect(await read()).toEqual(["one"]);
    leaves = true;
    expect(await read()).toBe(NOTHING);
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

describe("a public page and the authorizer disagree", () => {
  // The stricter of the two holds (packages/authz/AGENTS.md), for whoever has no session or is blocked as well.
  test.each([
    ["for its owner only", STRICTER["owner-only"], NOTHING, NOTHING],
    ["for signed-in members", STRICTER["signed-in"], NOTHING, MEMBERS],
    ["at no level", STRICTER.none, NOTHING, NOTHING],
  ] as const)("a public page the authorizer holds %s", async (_what, owner, open, member) => {
    expect(await seen(owner, null)).toEqual(open);
    expect(await seen(owner, VIEWERS.blocked)).toEqual(open);
    expect(await seen(owner, VIEWERS.stranger)).toEqual(sorted(member));
    expect(await seen(owner, owner)).toEqual(sorted(CARDS));
  });
});

describe("what a reader can bookmark a protected page or card by", () => {
  /** Each card's address by its name, and the page's own; null where the answer gives none. */
  const addresses = async (owner: Did, viewer: Did | null) => {
    const { body } = await ask(`/users/${owner}/profile`, viewer);
    const cards = body.cards as { text: string; address?: string; rkey?: string }[];
    return {
      page: body.address ?? null,
      cards: Object.fromEntries(cards.map((card) => [card.text, card.address ?? null])),
    };
  };
  const inSpace = (owner: Did, audience: Audience, record: string) =>
    `at:space/${owner}/sh.unset.space.${audience}/self/${owner}/${record}`;

  test("is the card's address in the space of its own level, whichever space the reader got it from", async () => {
    const owner = OWNERS.public;
    const card = (level: Audience) => inSpace(owner, level, `${CARD_COLLECTION}/${level}`);
    expect((await addresses(owner, VIEWERS.follower)).cards).toMatchObject({ followers: card("followers") });
    expect((await addresses(owner, VIEWERS.chosen)).cards).toMatchObject({
      followers: card("followers"),
      friends: card("friends"),
      chosen: card("chosen"),
    });
  });

  test("is the same for the owner, who has none for a card only they see", async () => {
    const owner = OWNERS.public;
    const card = (level: Audience) => inSpace(owner, level, `${CARD_COLLECTION}/${level}`);
    expect((await addresses(owner, owner)).cards).toEqual({
      public: null,
      "signed-in": null,
      followers: card("followers"),
      friends: card("friends"),
      chosen: card("chosen"),
      "only-me": null,
    });
    expect((await addresses(OWNERS.followers, OWNERS.followers)).page).toBe(
      inSpace(OWNERS.followers, "followers", "sh.unset.actor.page/self"),
    );
  });

  test("is not there for a public or signed-in card, nor for what the reader is not shown", async () => {
    const { page, cards } = await addresses(OWNERS.public, VIEWERS.stranger);
    expect(page).toBeNull();
    expect(cards).toEqual({ public: null, "signed-in": null });
    expect(await addresses(OWNERS.followers, VIEWERS.stranger)).toEqual({ page: null, cards: {} });
    expect(await addresses(OWNERS.followers, null)).toEqual({ page: null, cards: {} });
  });

  test("is there for the page itself while it is for people the reader is one of", async () => {
    const page = `sh.unset.actor.page/self`;
    expect((await addresses(OWNERS.followers, VIEWERS.follower)).page).toBe(
      inSpace(OWNERS.followers, "followers", page),
    );
    expect((await addresses(OWNERS.friends, VIEWERS.friend)).page).toBe(inSpace(OWNERS.friends, "friends", page));
  });
});

describe("a relationship and the space behind it disagree", () => {
  const levels = ["public", "signed-in", "followers", "friends"] as const;
  test.each(levels)("accepted, but let into no space: a page for %s is a stranger's", async (level) => {
    expect(await seen(OWNERS[level], REVOKED)).toEqual(sorted(SEEN[level].stranger));
  });
  test.each(levels)("ended, but still let into the space: a page for %s is a stranger's", async (level) => {
    expect(await seen(OWNERS[level], ENDED)).toEqual(sorted(SEEN[level].stranger));
  });
});

describe("cards the public repo holds for fewer people", () => {
  beforeAll(async () => {
    const misplaced = memoryRepo(MISPLACED);
    misplaced.fill("public", [...CARDS, "everyone"]);
    inRepo.set(MISPLACED, misplaced.repo);
    await indexRepo(MISPLACED, misplaced.records);

    // The real move, whose last step, the commit that takes the card out of the public repo, does not land.
    const [open, own] = [memoryRepo(HALF_MOVED), memoryRepo(HALF_MOVED)];
    open.fill("public", ["public"]);
    const publicRepo: CardRepo = {
      ...open.repo,
      applyWrites: async () => ({ ok: false, failure: "pds_unreachable" }),
    };
    const moved = await setCardVisibility(
      {
        stores: { public: publicRepo, private: own.repo },
        files: { read: async () => undefined },
        narrowings: createPageNarrowings(pool),
        withdraw: async () => true,
        expect: async () => true,
        now: () => "2026-12-02T12:00:00.000Z",
        held: () => true,
      },
      HALF_MOVED,
      "public",
      "cid",
      "only-me",
    );
    expect(moved).toEqual({ ok: false, reason: "pds_unreachable" });
    personal.set(HALF_MOVED, own);
    inRepo.set(HALF_MOVED, open.repo);
    await indexRepo(HALF_MOVED, open.records);
  });

  test.each(["visitor", "stranger", "follower", "friend", "blocked"] as const)(
    "a %s is shown only the public ones, whatever the public page lists",
    async (viewer) => {
      expect(await seen(MISPLACED, viewer === "visitor" ? null : VIEWERS[viewer])).toEqual(["public"]);
    },
  );

  test.each(["visitor", "stranger", "follower", "friend", "blocked"] as const)(
    "a %s is not shown a card made private whose public copy could not be removed",
    async (viewer) => {
      expect(await seen(HALF_MOVED, viewer === "visitor" ? null : VIEWERS[viewer])).toEqual([]);
    },
  );

  test("the member sees each of them once", async () => {
    expect(await seen(MISPLACED, MISPLACED)).toEqual([...CARDS, "everyone"].toSorted());
    expect(await seen(HALF_MOVED, HALF_MOVED)).toEqual(["public"]);
  });
});

describe("a member's pictures, by what is known of the account here", () => {
  /** On a server the index never hears of: signed in here, and no row of theirs is indexed. */
  const ELSEWHERE = did("elsewhere");
  /** Signed in here, and made no profile. */
  const BARE = did("bareaccount");
  const NOBODY = did("nobody");
  const [rkey, cid] = ["3n3pfgfshrz2d", "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy"];
  const pictureCard = (owner: Did) => ({
    $type: CARD_COLLECTION,
    content: {
      $type: "sh.unset.card.pictures",
      images: [{ image: { uri: `at://${owner}/sh.unset.embed.image/${rkey}`, cid }, alt: "" }],
    },
  });
  const page = (owner: Did, level: string) => ({
    $type: PAGE_COLLECTION,
    visibility: level,
    cards: [{ uri: `at://${owner}/${CARD_COLLECTION}/${rkey}` }],
  });
  const serve = (owner: Did, level = "public", profile: object | null = PROFILE) =>
    served.set(
      owner,
      new Map<string, unknown>([
        ...(profile === null ? [] : [["sh.unset.actor.profile/self", profile] as const]),
        [`${PAGE_COLLECTION}/${MAIN_PAGE}`, page(owner, level)],
        [`${CARD_COLLECTION}/${rkey}`, pictureCard(owner)],
      ]),
    );
  /** The status of `owner`'s card picture and avatar for `viewer`, and which files were asked for, and where. */
  const pictures = async (owner: Did, viewer: Did | null, community = false) => {
    const asked: string[] = [];
    const file = (from: string) => async () => {
      asked.push(from);
      return { ok: true as const, bytes: new Uint8Array([1]) };
    };
    const ports = {
      libraryImages: {
        read: file("repo"),
        // As the real one: the profile names the avatar.
        readAvatar: async (whose: string) =>
          served.get(whose as Did)?.has("sh.unset.actor.profile/self")
            ? file("avatar")()
            : { ok: false as const, reason: "not_found" as const },
      },
      ...(community ? { communityImages: file("community"), communityAvatars: file("community avatar") } : {}),
    };
    const headers = viewer === null ? {} : { authorization: `Bearer ${tokens.get(viewer)}` };
    const statuses: number[] = [];
    for (const path of [`images/${rkey}/${cid}`, "avatar"])
      statuses.push(
        (await api({}, ports).handle(new Request(`http://backend/users/${owner}/${path}`, { headers }))).status,
      );
    return { statuses, asked };
  };

  beforeAll(async () => {
    for (const owner of [ELSEWHERE, BARE]) tokens.set(owner, await members.signIn(owner));
    serve(ELSEWHERE);
    // What the worker records when it reads the page, whichever server it is on.
    const levels = createProfileLevels(pool);
    await levels.record(ELSEWHERE, "public", await levels.readingNow());
  });
  afterAll(() => {
    for (const owner of [ELSEWHERE, BARE, NOBODY]) served.delete(owner);
  });

  test("a member the index knows nothing of keeps theirs for others, also signed out", async () => {
    await sql.run(`DELETE FROM app.oauth_session WHERE did = '${ELSEWHERE}'`);
    for (const viewer of [null, VIEWERS.stranger])
      expect(await pictures(ELSEWHERE, viewer)).toEqual({ statuses: [200, 200], asked: ["repo", "avatar"] });
  });

  describe.each([
    ["the index knows nothing of", async (): Promise<void> => undefined],
    [
      "the index has the records of, and not the account",
      async (): Promise<void> => {
        await indexed(ELSEWHERE, "sh.unset.actor.profile", PROFILE);
        for (const [path, value] of served.get(ELSEWHERE) ?? [])
          if (!path.startsWith("sh.unset.actor.profile"))
            await indexed(ELSEWHERE, path.split("/")[0] ?? "", value, path.split("/")[1]);
      },
    ],
  ] as const)("a member %s", (_what, before) => {
    beforeAll(before);
    afterAll(() => sql.run(`DELETE FROM appview.record WHERE did = '${ELSEWHERE}'`));
    afterEach(() => void hosted.delete(ELSEWHERE));

    test("has no picture here while their server says it does not serve them", async () => {
      hosted.set(ELSEWHERE, "inactive");
      for (const viewer of [null, VIEWERS.stranger])
        expect(await pictures(ELSEWHERE, viewer)).toEqual({ statuses: [404, 404], asked: [] });
    });

    test("has none for now while their server does not say", async () => {
      hosted.set(ELSEWHERE, "no answer");
      for (const viewer of [null, VIEWERS.stranger])
        expect(await pictures(ELSEWHERE, viewer)).toEqual({ statuses: [503, 503], asked: [] });
    });

    test("keeps their own to see, whatever their server says", async () => {
      tokens.set(ELSEWHERE, await members.signIn(ELSEWHERE));
      for (const says of ["inactive", "no answer"] as const) {
        hosted.set(ELSEWHERE, says);
        expect(await pictures(ELSEWHERE, ELSEWHERE)).toEqual({ statuses: [200, 200], asked: ["repo", "avatar"] });
      }
    });

    test("has them once it says that it does, asked once for each", async () => {
      statusAsked.length = 0;
      expect(await pictures(ELSEWHERE, null)).toEqual({ statuses: [200, 200], asked: ["repo", "avatar"] });
      expect(statusAsked).toEqual([ELSEWHERE, ELSEWHERE]);
    });

    test("is not asked about at all once the account is recorded here", async () => {
      await sql.run(
        `INSERT INTO appview.account (did, active, status, updated_at) VALUES ('${ELSEWHERE}', true, 'active', now())`,
      );
      statusAsked.length = 0;
      expect(await pictures(ELSEWHERE, null)).toEqual({ statuses: [200, 200], asked: ["repo", "avatar"] });
      expect(statusAsked).toEqual([]);
      await sql.run(`DELETE FROM appview.account WHERE did = '${ELSEWHERE}'`);
    });
  });

  test("being known here shows nobody a picture that the page keeps from them", async () => {
    serve(ELSEWHERE, "only-me");
    for (const viewer of [null, VIEWERS.stranger])
      expect(await pictures(ELSEWHERE, viewer)).toEqual({ statuses: [404, 200], asked: ["avatar"] });
    serve(ELSEWHERE);
  });

  test("a profile nobody confirmed shows nobody a picture that the page keeps from them", async () => {
    await sql.run(`INSERT INTO appview.record (did, collection, rkey, cid, rev, value, unconfirmed)
      VALUES ('${NOBODY}', 'sh.unset.actor.profile', 'self', 'bafy', '${REV}', '{}', true)`);
    serve(NOBODY);
    expect((await pictures(NOBODY, null)).statuses).toEqual([200, 200]);
    serve(NOBODY, "only-me");
    expect(await pictures(NOBODY, null)).toEqual({ statuses: [404, 200], asked: ["avatar"] });
    await sql.run(`DELETE FROM appview.record WHERE did = '${NOBODY}'`);
  });

  test("someone signed in here without a profile has no avatar and no page for a picture to be on", async () => {
    expect(await pictures(BARE, VIEWERS.stranger)).toEqual({ statuses: [404, 404], asked: [] });
    serve(BARE, "public", null);
    expect(await pictures(BARE, VIEWERS.stranger)).toEqual({ statuses: [404, 404], asked: [] });
  });

  test("an address nobody here knows has none, and nothing is asked of its server", async () => {
    serve(NOBODY);
    expect(await pictures(NOBODY, VIEWERS.stranger)).toEqual({ statuses: [404, 404], asked: [] });
    // Unless it is a community on the group host, which answers for itself.
    expect(await pictures(NOBODY, null, true)).toEqual({
      statuses: [200, 200],
      asked: ["community", "community avatar"],
    });
  });

  test.each([
    ["erased", "app.erased_member", "(did) VALUES ("],
    ["being erased", "app.erasure_pending", "(next_at, did) VALUES (now(), "],
    ["not served by their host", "appview.account", "(active, status, did) VALUES (false, 'suspended', "],
  ] as const)("a member who is %s has none for others, whatever is left of them here", async (_what, table, values) => {
    tokens.set(ELSEWHERE, await members.signIn(ELSEWHERE));
    await sql.run(`INSERT INTO ${table} ${values}'${ELSEWHERE}')`);
    await indexed(ELSEWHERE, "sh.unset.actor.profile", PROFILE);
    try {
      for (const viewer of [null, VIEWERS.stranger])
        expect(await pictures(ELSEWHERE, viewer, true)).toEqual({ statuses: [404, 404], asked: [] });
      // Their own page still shows to a member who is only inactive, and so do its pictures.
      expect(await pictures(ELSEWHERE, ELSEWHERE, true)).toEqual(
        table === "appview.account"
          ? { statuses: [200, 200], asked: ["repo", "avatar"] }
          : { statuses: [404, 404], asked: [] },
      );
    } finally {
      await sql.run(`DELETE FROM ${table} WHERE did = '${ELSEWHERE}'`);
      await sql.run(`DELETE FROM appview.record WHERE did = '${ELSEWHERE}'`);
    }
  });
});

describe("an account its host does not serve", () => {
  beforeAll(async () => {
    for (const [status, owner] of Object.entries(INACTIVE)) {
      const repo = memoryRepo(owner);
      repo.fill("public", ["public"]);
      inRepo.set(owner, repo.repo);
      await indexRepo(owner, repo.records);
      served.set(owner, new Map([["sh.unset.actor.profile/self", PROFILE], ...repo.records]));
      await sql.run(`INSERT INTO appview.account (did, handle, active, status, updated_at)
        VALUES ('${owner}', '${status}.test', false, '${status}', now())`);
    }
  });

  test.each(
    Object.entries(INACTIVE).flatMap(([status, owner]) =>
      (["visitor", "stranger", "blocked"] as const).map((viewer) => [status, viewer, owner] as const),
    ),
  )("a %s member has no page for a %s while their PDS still serves it", async (_status, viewer, owner) => {
    expect(await seen(owner, viewer === "visitor" ? null : VIEWERS[viewer])).toBe("404 not_found");
  });

  test("the member still sees their own page once signed in again", async () => {
    for (const owner of Object.values(INACTIVE)) {
      await sql.run(
        `DELETE FROM auth."user" WHERE id IN (SELECT "userId" FROM auth.account WHERE "accountId" = '${owner}')`,
      );
      tokens.set(owner, await members.signIn(owner));
      expect(await seen(owner, owner)).toEqual(["public"]);
    }
  });

  test.each(Object.entries(INACTIVE))(
    "signed in, a %s member reaches only the routes named as open to them",
    async (_status, owner) => {
      const app = api();
      const open: string[] = [];
      // Once for all routes: had one ended the session, those after it would answer 401 and count as open.
      tokens.set(owner, await members.signIn(owner));
      for (const [route, policy] of Object.entries(routeAuthz(app))) {
        if (policy === "public" || route.startsWith("GET /openapi")) continue;
        const { path, init } = sampleOf(route);
        const headers = { ...init.headers, authorization: `Bearer ${tokens.get(owner)}` };
        const response = await app.handle(new Request(`http://backend${path}`, { ...init, headers }));
        const body = await response.text();
        if (response.status !== 403 || !body.includes('"forbidden"')) open.push(route);
      }
      expect(open.toSorted()).toEqual(Object.values(OPEN_WHILE_INACTIVE).flat().toSorted());
    },
  );

  test("signed in, they see of another member's page what a visitor sees", async () => {
    for (const reader of Object.values(INACTIVE)) tokens.set(reader, await members.signIn(reader));
    for (const reader of Object.values(INACTIVE))
      for (const level of LEVELS)
        expect({ level, sees: await seen(OWNERS[level], reader) }).toEqual({
          level,
          sees: await seen(OWNERS[level], null),
        });
  });

  test("they are in no people search, and have no bare page once their records are gone", async () => {
    const { body } = await ask("/search/people", null);
    const listed = (body.data as { did: Did }[]).map((person) => person.did);
    for (const owner of Object.values(INACTIVE)) {
      expect(listed).not.toContain(owner);
      const records = served.get(owner);
      served.delete(owner);
      await sql.run(`DELETE FROM appview.record WHERE did = '${owner}'`);
      expect(await seen(owner, null)).toBe("404 not_found");
      if (records !== undefined) served.set(owner, records);
    }
  });
});

describe("the pages search engines are told of", () => {
  test("only public pages a visitor may read are listed, and none while it cannot be decided", async () => {
    const optedIn = [...Object.values(OWNERS), ...Object.values(STRICTER), NO_LEVEL];
    const store = createDiscoverabilityStore(pool);
    for (const owner of optedIn)
      await store.save(asUser(owner), { searchEngines: true, aiSearch: false, title: "", description: "" });
    // The store saves none for an erased member or for someone with no account; one left behind counts only as far as
    // the page may be read.
    for (const owner of [ERASED, ERASED_LATE, UNOWNED, OUTSIDER])
      await sql.run(
        `INSERT INTO app.discoverability (did, search_engines, ai_search, updated_at) VALUES ('${owner}', true, false, now())`,
      );
    const listed = async (by: keyof typeof deciding) => {
      const { publicPages } = deciding[by];
      const discoverability = createDiscoverability({
        store,
        // The records themselves, which an erased member's PDS still serves.
        pageVisibility: async (owner) => LEVEL_ON_RECORD.get(owner),
        hasProfile: async () => "yes",
        openToVisitors: (owners) => publicPages.openToVisitors(owners),
        handleOf: async () => ({ status: "invalid" }),
      });
      const path = "/discoverable-profiles?for=search-engines";
      const { status, body } = await ask(path, null, {}, {}, { discoverability });
      expect(status).toBe(200);
      return (body.data as { did: Did }[]).map((each) => each.did);
    };
    expect(await listed("up")).toEqual([OWNERS.public, NO_LEVEL, OUTSIDER].toSorted());
    // Someone unset knows nothing about needs no decision, only their standing.
    expect(await listed("no decision")).toEqual([OUTSIDER]);
    expect(await listed("down")).toEqual([]);
  });

  test("a member who deleted only their profile has no page, so is not listed until it is back", async () => {
    const owner = OWNERS.public;
    await createDiscoverabilityStore(pool).save(asUser(owner), {
      searchEngines: true,
      aiSearch: true,
      title: "",
      description: "",
    });
    const profiles = profilesOnRecord();
    const discoverability = createDiscoverability({
      store: createDiscoverabilityStore(pool),
      pageVisibility: (did) => profiles.pageVisibility(did),
      hasProfile: (did) => profiles.hasProfile(did),
      openToVisitors: (owners) => deciding.up.publicPages.openToVisitors(owners),
      handleOf: async () => ({ status: "invalid" }),
    });
    /** Whether the sitemap's and the AI listing name them. */
    const named = () =>
      Promise.all(
        ["search-engines", "ai-search"].map(async (kind) => {
          const { status, body } = await ask(`/discoverable-profiles?for=${kind}`, null, {}, {}, { discoverability });
          expect(status).toBe(200);
          return (body.data as { did: Did }[]).some((each) => each.did === owner);
        }),
      );
    expect(await named()).toEqual([true, true]);
    await sql.run(`DELETE FROM appview.record WHERE did = '${owner}' AND collection = 'sh.unset.actor.profile'`);
    try {
      expect(await seen(owner, null)).toBe("404 not_found");
      expect(await named()).toEqual([false, false]);
      // Their server does not say whether it is behind, so nobody knows that the profile is gone.
      heads.set(owner, "no answer");
      expect(await named()).toEqual([false, false]);
    } finally {
      heads.delete(owner);
      await indexed(owner, "sh.unset.actor.profile", PROFILE);
    }
    expect(await named()).toEqual([true, true]);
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
    const looked = new Set([...Object.values(OWNERS), NO_PAGE, NO_LEVEL, UNOWNED, ERASED, ERASED_LATE]);
    expect((await found(null)).filter((person) => looked.has(person)).toSorted()).toEqual(listed.toSorted());
  });

  test("someone signed in here without a profile has no page, as a stranger to unset and an erased member have none", async () => {
    expect(await seen(VIEWERS.stranger, null)).toBe("404 not_found");
    expect(await seen(VIEWERS.stranger, VIEWERS.follower)).toBe("404 not_found");
    expect(await seen(did("nobody"), VIEWERS.stranger)).toBe("404 not_found");
    expect(await seen(ERASED, VIEWERS.stranger)).toBe("404 not_found");
  });
});

describe("when a decision cannot be had", () => {
  const CASES: readonly {
    without: string;
    outage: Outage;
    level: Visibility;
    viewer: Viewer;
    shows: string | readonly Card[];
  }[] = [
    ...(["visitor", "stranger", "blocked"] as const).map((viewer) => ({
      without: "the authorizer",
      outage: { authorizer: true },
      level: "public" as const,
      viewer,
      shows: "503 authorization_unavailable",
    })),
    { without: "the authorizer", outage: { authorizer: true }, level: "public", viewer: "owner", shows: CARDS },
    {
      without: "the authorizer",
      outage: { authorizer: true },
      level: "signed-in",
      viewer: "stranger",
      shows: "503 authorization_unavailable",
    },
    { without: "the authorizer", outage: { authorizer: true }, level: "signed-in", viewer: "visitor", shows: NOTHING },
    { without: "the authorizer", outage: { authorizer: true }, level: "only-me", viewer: "stranger", shows: NOTHING },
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
    const shown = await seen(OWNERS[level], viewerDid(viewer, OWNERS[level]), outage);
    expect(shown).toEqual(typeof shows === "string" ? shows : shows.toSorted());
  });
});

test("a page for followers needs no decision, only to know from Postgres that it is not closed", async () => {
  const undecided = deciding["no decision"];
  expect(await seen(OWNERS.followers, VIEWERS.follower, {}, "", undecided)).toEqual(sorted(FOLLOWERS));
  expect(await seen(OWNERS.followers, VIEWERS.follower, { authorizer: true })).toBe("503 authorization_unavailable");
});

/** The members each protected operation was reached for, in order. */
let reached: (Did | undefined)[] = [];
/** An operation that is told its member, or finds them by the request's session, and answers `answer`. */
const forMember =
  <T>(answer: T) =>
  async (member: Did): Promise<T> => {
    reached.push(member);
    return answer;
  };
const forSession =
  <T>(answer: T) =>
  async (headers: Headers): Promise<T> => {
    reached.push((await members.sessions.current(headers))?.did);
    return answer;
  };

/**
 * One route for each thing a route can need (route-policies.test.ts lists every route with its need), and the status
 * it gives once its operation, a stand-in here, has answered.
 */
const OWN_ROUTES: readonly [need: string, route: string, body: unknown, done: number][] = [
  ["profile read", "GET /me/profile", undefined, 502],
  ["profile update", "PATCH /me/page", { visibility: "public" }, 502],
  ["account manage_security", "GET /me/passkeys", undefined, 200],
  ["account read_notifications", "GET /me/notifications", undefined, 200],
  [
    "account manage_notifications",
    "POST /me/notifications/seen",
    { upTo: "00000000-0000-4000-8000-000000000001" },
    204,
  ],
  ["account delete", "GET /me/account/deletion-request", undefined, 200],
  ["account export", "POST /me/export", undefined, 403],
];
const OPERATIONS: Parameters<typeof testDeps>[0] = {
  profiles: { get: forMember({ ok: false, reason: "failed" }) },
  pages: { set: forMember({ ok: false, reason: "failed" }) },
  passkeys: {
    list: forSession({ ok: true, passkeys: [] }),
    gate: async () => null,
    takeStepUp: async () => null,
  },
  notifications: {
    list: forSession({ ok: true, list: { entries: [], count: 0, next: null, waiting: false } }),
    markSeen: forSession({ ok: true }),
  },
  deletionRequests: { ...testDeps().deletionRequests, current: forSession({ request: null, begun: null }) },
  exportOf: forMember("sign_in_again" as const),
};

describe("a member's own routes", () => {
  beforeEach(() => {
    reached = [];
  });

  test.each(OWN_ROUTES)(
    "%s: %s reaches its operation only for the owner on record",
    async (_need, route, body, done) => {
      const [method = "", path = ""] = route.split(" ");
      const init = { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) };
      const refused = async (caller: Did | null, outage: Outage = {}) => {
        const { status, body: answer } = await ask(path, caller, outage, init, OPERATIONS);
        return `${status} ${String(answer.code)}`;
      };
      expect(await refused(UNOWNED)).toBe("403 forbidden");
      expect(await refused(null)).toBe("401 no_session");
      expect(await refused(ERASED)).toBe("401 no_session");
      expect(await refused(VIEWERS.stranger, { authorizer: true })).toBe("503 authorization_unavailable");
      expect(reached).toEqual([]);
      expect((await ask(path, VIEWERS.stranger, {}, init, OPERATIONS)).status).toBe(done);
      expect(reached).toEqual([VIEWERS.stranger]);
    },
  );

  test("a notification's id does nothing in another member's hands", async () => {
    const [mine, theirs] = [VIEWERS.stranger, VIEWERS.follower];
    const store = createNotificationStore(pool);
    const notifications = createNotifications(
      store,
      (headers) => members.sessions.viewer(headers),
      async () => ({ status: "invalid" }),
      nothingHidden(pool),
    );
    const as = (viewer: Did, path: string, body?: unknown) =>
      ask(path, viewer, {}, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }, {
        notifications,
      });
    // Theirs is the older one, so reading or dismissing up to mine would reach it.
    for (const member of [theirs, mine]) {
      const viewer = await members.sessions.viewer(new Headers({ authorization: `Bearer ${tokens.get(member)}` }));
      if (viewer === null) throw new Error("no session");
      await store.insert(viewer.userId, { reason: "plugin", plugin: "one", text: member }, undefined);
    }
    const inbox = async (viewer: Did) => {
      const { status, body } = await as(viewer, "/me/notifications");
      expect(status).toBe(200);
      return { entries: body.data as { id: string; text: string; seen: boolean }[], count: body.count };
    };
    const before = await inbox(mine);
    expect(before.entries.map((entry) => [entry.text, entry.seen])).toEqual([[mine, false]]);
    const id = before.entries[0]?.id;
    const cursor = `${Date.now() * 1000}_${id}`;
    expect((await as(theirs, "/me/notifications/seen", { upTo: id })).status).toBe(204);
    expect((await as(theirs, "/me/notifications/dismissals", { ids: [id] })).status).toBe(204);
    expect((await as(theirs, "/me/notifications/dismissals", { upTo: id })).status).toBe(204);
    const page = (await as(theirs, `/me/notifications?cursor=${cursor}`)).body.data as { text: string }[];
    expect(page.map(({ text }) => text)).toEqual([theirs]);
    expect(await inbox(mine)).toEqual(before);
    expect((await inbox(theirs)).entries.map((entry) => [entry.text, entry.seen])).toEqual([[theirs, false]]);
    // The same calls by the member the entry belongs to do take effect.
    expect((await as(mine, "/me/notifications/dismissals", { ids: [id] })).status).toBe(204);
    expect((await inbox(mine)).entries).toEqual([]);
  });
});
