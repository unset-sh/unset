// What others see of a member who moved from the server Tap listens to, over HTTP: the index has their records as they
// were at the move and hears of nothing since. No job runs in between. Real sessions, index and decisions in Postgres; the network is a
// PLC directory and two PDSes that answer from memory. Fails, never skips, without Postgres.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { internalApi } from "../app.ts";
import { didDocument, identityOver, TEST_PLC } from "../libs/atproto/identity.fake.ts";
import { createPublicImages } from "../libs/atproto/public-image.ts";
import { createPublicProfiles } from "../libs/atproto/public-profile.ts";
import { startTestMembers } from "../libs/auth/test-members.ts";
import type { Fetch } from "../libs/egress/library-fetch.ts";
import { createComparisonDue } from "../libs/postgres/comparison-due.ts";
import { createComparisonPass } from "../libs/postgres/comparison-pass.ts";
import { createLeftRepos } from "../libs/postgres/left-repos.ts";
import { createIndexComparison } from "../libs/tap/index-comparison.ts";
import { createAccountChecks } from "../libs/postgres/account-checks.ts";
import { createAppviewIndex } from "../libs/postgres/appview-index.ts";
import { createIndexWriter } from "../libs/postgres/appview-ingest.ts";
import { createPostgresAuthorizer, createProfileLevels, createStandings } from "../libs/postgres/authorizer.ts";
import { createPageNarrowings } from "../libs/postgres/page-narrowings.ts";
import { createPictureServers } from "../libs/postgres/picture-servers.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { silent } from "../libs/postgres/test-log.ts";
import { createPeopleSearch } from "../modules/search/people.ts";
import { createDiscoverability } from "../modules/profile/discoverability/discoverability.ts";
import { createPublicPages } from "../shared/authz/public-page.ts";
import { WHOLE_PAGE } from "../shared/documents/narrowing.ts";
import { type Did, parseDid } from "../shared/identity/index.ts";
import { testDeps, WEB_ORIGIN } from "./test-deps/index.ts";

const did = (name: string) => parseDid(`did:plc:${name.padEnd(24, "a")}`) as Did;
const [OWNER, STRANGER, FOLLOWER] = [did("moved"), did("stranger"), did("follower")];
const [OURS, ELSEWHERE] = ["https://pds.test", "https://owner.test"];
const [PROFILE, PAGE, STYLE, CARD, IMAGE] = [
  "sh.unset.actor.profile",
  "sh.unset.actor.page",
  "sh.unset.actor.style",
  "sh.unset.card",
  "sh.unset.embed.image",
];
const [WORDS, PICTURE, PIC] = ["3jzfcijpj2z2a", "3jzfcijpj2z2b", "3jzfcijpj2z2i"];
const createdAt = "2026-12-01T12:00:00.000Z";
const CID = "bafyreihldkhcwijkde7gx4rpkkuw7pl6lbyu5gieunyc7ihactn5bkd2nm";
const LATER_CID = "bafyreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy";
const [REV, LATER_REV] = ["3n3nteahpxc2d", "3n3pfgfshrz2d"];
// A WebP, and the raw sha256 CID of it.
const WEBP = new TextEncoder().encode(
  "RIFF8\x00\x00\x00WEBPVP8X\n\x00\x00\x00\x04\x00\x00\x00\x00\x00\x00\x00\x00\x00VP8L\x06\x00\x00\x00pixelsXMP \x0b\x00\x00\x00<x>Jane</x>\x00",
);
const FILE = "bafkreih4j5i765zcp45qgcgt4eprrhjytufkk6xtshmulofcf7tju7dlum";
const blob = { $type: "blob", ref: { $link: FILE }, mimeType: "image/webp", size: WEBP.length };

type Records = Map<string, { readonly cid: string; readonly value: { readonly $type: string } }>;
type Server = { records: Records; rev: string; status: "active" | "deactivated" | "away" };
const pageOf = (cards: readonly string[], visibility = "public") => ({
  $type: PAGE,
  createdAt,
  visibility,
  cards: cards.map((card) => ({ uri: `at://${OWNER}/${CARD}/${card}`, visibility: "public" })),
});
const profileOf = (displayName: string, more: object = {}) => ({ $type: PROFILE, displayName, ...more });
const wordsCard = (text: string) => ({ $type: CARD, content: { $type: "sh.unset.md.defs#document", text } });
const image = { uri: `at://${OWNER}/${IMAGE}/${PIC}`, cid: CID };
const atTheMove = (): Server => ({
  rev: REV,
  status: "active",
  records: new Map(
    Object.entries({
      [`${PROFILE}/self`]: profileOf("Before", { avatar: blob }),
      [`${PAGE}/self`]: pageOf([WORDS, PICTURE]),
      [`${STYLE}/self`]: { $type: STYLE },
      [`${CARD}/${WORDS}`]: wordsCard("words"),
      [`${CARD}/${PICTURE}`]: {
        $type: CARD,
        content: { $type: "sh.unset.card.pictures", images: [{ image, alt: "" }] },
      },
      [`${IMAGE}/${PIC}`]: { $type: IMAGE, image: blob, aspectRatio: { width: 1, height: 1 }, createdAt },
    }).map(([key, value]) => [key, { cid: CID, value }]),
  ),
});

let postgres: TestPostgres;
let database: string;
let members: Awaited<ReturnType<typeof startTestMembers>>;
let pool: Pool;
let indexer: Pool;
let api: ReturnType<typeof internalApi>;
const tokens = new Map<Did, string>();
/** Where the PLC directory says the owner is, and what each server answers. */
let home: string;
let servers: Record<string, Server>;
/** Whether a PDS says if it serves an account. */
let tellsStatus: boolean;
/** What happens once a PDS has listed records and before its answer comes. */
let whileListed: (() => Promise<void>) | undefined;
/** What happens once a PDS was asked for a file and before its answer comes. */
let whileFileRead: (() => void) | undefined;
/** Each question a PDS was asked, its method alone. */
let asked: string[];
let now = 0;
let lookups = 0;
/** The handle the owner's document names, whose DNS record names them back. */
let handle: string;
/** The servers Tap listens to. */
let listenedTo: readonly string[];
let directory: "up" | "away";
/** What identityOver keeps an answer for, as IDENTITY_CACHE_TTL_S does by default. */
const TTL_MS = 300_000;

const answerOf = (server: Server, url: URL): Response => {
  const query = url.searchParams;
  const active = server.status === "active";
  switch (url.pathname.slice("/xrpc/".length)) {
    case "com.atproto.sync.getRepoStatus":
      if (!tellsStatus) return new Response(null, { status: 503 });
      return Response.json({ did: OWNER, active, ...(active ? { rev: server.rev } : { status: server.status }) });
    case "com.atproto.sync.getLatestCommit":
      return Response.json({ cid: CID, rev: server.rev });
    case "com.atproto.repo.getRecord": {
      const key = `${query.get("collection")}/${query.get("rkey")}`;
      const found = server.records.get(key);
      return found === undefined || (query.has("cid") && query.get("cid") !== found.cid)
        ? Response.json({ error: "RecordNotFound", message: "none" }, { status: 400 })
        : Response.json({ uri: `at://${OWNER}/${key}`, ...found });
    }
    case "com.atproto.repo.listRecords": {
      const of = [...server.records].filter(([key]) => key.startsWith(`${query.get("collection")}/`));
      return Response.json({ records: of.map(([key, found]) => ({ uri: `at://${OWNER}/${key}`, ...found })) });
    }
    case "com.atproto.sync.getBlob":
      return new Response(WEBP, { headers: { "content-type": "image/webp" } });
    default:
      return new Response(null, { status: 404 });
  }
};
const fetch: Fetch = async (input) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.origin === TEST_PLC.origin) {
    lookups += 1;
    return directory === "away"
      ? new Response(null, { status: 503 })
      : Response.json(didDocument(decodeURIComponent(url.pathname.slice(1)), home, [handle]));
  }
  const server = servers[url.origin];
  if (server === undefined) return new Response(null, { status: 404 });
  asked.push(`${url.origin === OURS ? "ours" : "elsewhere"} ${url.pathname.split(".").at(-1)}`);
  const answer = server.status === "away" ? new Response(null, { status: 503 }) : answerOf(server, url);
  if (url.pathname.endsWith("listRecords")) {
    const meanwhile = whileListed;
    whileListed = undefined;
    await meanwhile?.();
  }
  if (url.pathname.endsWith("getBlob")) {
    whileFileRead?.();
    whileFileRead = undefined;
  }
  return answer;
};

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "backend", 4);
  indexer = await postgres.connectAs(database, "indexer", 2);
  members = await startTestMembers(postgres, database, WEB_ORIGIN);
}, 60_000);
afterAll(async () => {
  await members?.close();
  await postgres?.stop();
});

beforeEach(async () => {
  await postgres.empty(database);
  tellsStatus = true;
  whileListed = undefined;
  whileFileRead = undefined;
  // A day apart, so that nothing an earlier test looked up is still known.
  now += 24 * 60 * 60_000;
  home = OURS;
  handle = "moved.pds.example.com";
  directory = "up";
  listenedTo = [OURS];
  servers = { [OURS]: atTheMove(), [ELSEWHERE]: atTheMove() };
  for (const member of [OWNER, STRANGER, FOLLOWER]) tokens.set(member, await members.signIn(member));
  const { apply } = await createIndexWriter(indexer).takeTurn(async () => true);
  await apply({ id: 1, type: "identity", did: OWNER, handle: "moved.test", active: true, status: "active" } as never);
  for (const [key, { cid, value }] of servers[OURS]?.records ?? []) {
    const [collection, rkey] = key.split("/");
    const write = { action: "create", cid, value };
    await apply({ id: 2, type: "record", did: OWNER, collection, rkey, rev: REV, write } as never);
  }
  await levelRead("public");
  const identity = identityOver(
    { fetch, txt: async (name) => (name === `_atproto.${handle}` ? [`did=${OWNER}`] : null) },
    { now: () => now, ttlMs: TTL_MS },
  );
  const covers = (pds: URL) => listenedTo.includes(pds.origin);
  const narrowings = createPageNarrowings(pool);
  const authorizer = createPostgresAuthorizer({ pool, log: silent, timeoutMs: 2_000 });
  const publicPages = createPublicPages({ authorizer, standings: createStandings(pool, 2_000) });
  const publicProfiles = createPublicProfiles({
    fetch,
    identity,
    narrowings,
    index: createAppviewIndex(pool),
    covers,
  });
  const index = createAppviewIndex(pool);
  const none = { ok: false, reason: "not_found" } as const;
  api = internalApi(
    testDeps({
      sessions: { current: (headers) => members.sessions.current(headers) },
      authorizer,
      publicPages,
      publicProfiles,
      narrowings,
      pictureServers: createPictureServers(pool, (owner) => identity.pdsOf(owner).then(covers)),
      searchPeople: createPeopleSearch(index, identity, covers),
      libraryImages: createPublicImages({
        fetch,
        fileFetch: fetch,
        identity,
        avatar: async (bytes) => ({ ok: true, bytes }),
      }),
      privateImages: { read: async () => none },
      privatePages: { read: async () => ({ ok: false, listed: [] }) },
      discoverability: createDiscoverability({
        store: {
          get: async () => ({ searchEngines: true, aiSearch: false, title: "", description: "" }),
          optedIn: async () => [OWNER],
          save: async () => undefined,
        },
        pageVisibility: (owner) => publicProfiles.pageVisibility(owner),
        hasProfile: (owner) => publicProfiles.hasProfile(owner),
        openToVisitors: (owners) => publicPages.openToVisitors(owners),
        handleOf: async () => ({ status: "invalid" }),
      }),
      graph: {
        ...testDeps().graph,
        hidden: async () => ({ ok: true, value: { blocked: new Set(), muted: new Set() } }),
        safety: async () => ({ ok: true, value: { blocked: false, muted: false } }),
        side: async (viewer) => ({ ok: true, value: viewer === FOLLOWER ? "accepted" : "none" }),
      },
    }),
  );
  asked = [];
});

/** The level as the page job or a sign-in reads and records it. */
async function levelRead(level: "public" | "owner-only"): Promise<void> {
  const levels = createProfileLevels(pool);
  await levels.record(OWNER, level, await levels.readingNow());
}

const get = (path: string, viewer: Did | null) => {
  const token = viewer === null ? undefined : tokens.get(viewer);
  return api.handle(
    new Request(`http://backend${path}`, token === undefined ? {} : { headers: { authorization: `Bearer ${token}` } }),
  );
};
/** What `viewer` gets of the owner: the page's cards or why there are none, their name there, and both pictures. */
async function seen(viewer: Did | null) {
  const page = await get(`/users/${OWNER}/profile`, viewer);
  const body = (await page.json()) as { cards?: unknown[]; restricted?: true; displayName?: string };
  const shown = body.restricted === true ? "restricted" : `${body.cards?.length} cards`;
  return {
    page: page.status === 200 ? shown : page.status,
    name: body.displayName,
    picture: (await get(`/users/${OWNER}/images/${PIC}/${CID}`, viewer)).status,
    avatar: (await get(`/users/${OWNER}/avatar`, viewer)).status,
  };
}
const listed = async () => {
  const response = await get("/discoverable-profiles?for=search-engines", null);
  return ((await response.json()) as { data: unknown[] }).data.length;
};

/** The names people search lists, and how often the directory was asked for it. */
const searched = async (viewer: Did | null, words = "") => {
  lookups = 0;
  const response = await get(`/search/people${words && `?q=${words}`}`, viewer);
  const { data } = (await response.json()) as { data: { did: string; displayName?: string }[] };
  return { names: data.map((person) => person.displayName), lookups };
};

/** The owner's account goes to the other server under the same handle, and what was looked up before is out of date. */
const move = () => {
  home = ELSEWHERE;
  now += TTL_MS;
};
const elsewhere = () => servers[ELSEWHERE] as Server;
/** Another app writes to the server the owner is on now. */
function write(change: (records: Records) => void): void {
  change(elsewhere().records);
  elsewhere().rev = LATER_REV;
}
const put = (records: Records, key: string, value: { readonly $type: string }) =>
  void records.set(key, { cid: LATER_CID, value });

const BEFORE = { page: "2 cards", name: "Before", picture: 200, avatar: 200 };
const VIEWERS = [
  ["someone signed out", null],
  ["a member", STRANGER],
  ["a follower", FOLLOWER],
] as const;

describe.each(VIEWERS)("%s", (_who, viewer) => {
  test("sees a member who moved and changed nothing as before", async () => {
    move();
    expect(await seen(viewer)).toEqual(BEFORE);
  });

  test("no longer sees a page made private in another app", async () => {
    move();
    write((records) => put(records, `${PAGE}/self`, pageOf([WORDS, PICTURE], "owner-only")));
    expect(await seen(viewer)).toEqual({ ...BEFORE, page: "restricted", picture: 404 });
  });

  test("no longer sees a card taken off a page that stays public, nor its picture, though the file is still there", async () => {
    move();
    write((records) => {
      put(records, `${PAGE}/self`, pageOf([WORDS]));
      records.delete(`${CARD}/${PICTURE}`);
    });
    expect(await seen(viewer)).toEqual({ ...BEFORE, page: "1 cards", picture: 404 });
  });

  test("sees the name and no avatar the profile has now", async () => {
    move();
    write((records) => put(records, `${PROFILE}/self`, profileOf("After")));
    expect(await seen(viewer)).toEqual({ ...BEFORE, name: "After", avatar: 404 });
  });

  test("sees nothing of an account its new server does not serve", async () => {
    move();
    elsewhere().status = "deactivated";
    expect(await seen(viewer)).toEqual({ page: 404, name: undefined, picture: 404, avatar: 404 });
  });

  test("is refused while the new server is away, and never given what the index has", async () => {
    move();
    elsewhere().status = "away";
    expect(await seen(viewer)).toEqual({ page: 503, name: undefined, picture: 503, avatar: 503 });
  });

  test("is not shown an avatar while the new server gives files but does not say whether it serves the account", async () => {
    move();
    tellsStatus = false;
    expect((await get(`/users/${OWNER}/avatar`, viewer)).status).toBe(503);
  });

  test("is still held to a change to fewer people that is under way", async () => {
    move();
    const ask = { level: "owner-only", ownLevel: null, withPage: false, sourceCid: null } as const;
    await createPageNarrowings(pool).begin(OWNER, { ...ask, card: WHOLE_PAGE });
    expect((await seen(viewer)).page).toBe("restricted");
  });

  test("is still not shown a card that is being deleted", async () => {
    move();
    const ask = { level: "owner-only", ownLevel: null, withPage: false, sourceCid: CID, deletes: true } as const;
    await createPageNarrowings(pool).begin(OWNER, { ...ask, card: PICTURE });
    expect(await seen(viewer)).toEqual({ ...BEFORE, page: "1 cards", picture: 404 });
  });
});

test.each<[string, number, () => void]>([
  ["does not serve the account", 404, () => (elsewhere().status = "deactivated")],
  ["does not say whether it serves the account", 503, () => (tellsStatus = false)],
  ["is away", 503, () => (elsewhere().status = "away")],
  ["serves the account", 200, () => undefined],
])(
  "an avatar whose owner moves while it is read is given as their new server, which %s, has it",
  async (_how, status, then) => {
    whileFileRead = () => {
      move();
      then();
    };
    expect((await get(`/users/${OWNER}/avatar`, null)).status).toBe(status);
    expect(whileFileRead).toBeUndefined();
    expect(asked.filter((each) => each === "elsewhere getRepoStatus")).toHaveLength(1);
  },
);

test("a member who signs in again after the move has a page that stays as closed as their server says, and no stale card", async () => {
  move();
  write((records) => put(records, `${PAGE}/self`, pageOf([WORDS], "owner-only")));
  await levelRead("owner-only");
  expect((await seen(null)).page).toBe("restricted");
  write((records) => put(records, `${PAGE}/self`, pageOf([WORDS])));
  await levelRead("public");
  expect(await seen(null)).toEqual({ ...BEFORE, page: "1 cards", picture: 404 });
});

test("a search engine is not given the page of a member who moved and closed it", async () => {
  expect(await listed()).toBe(1);
  move();
  expect(await listed()).toBe(1);
  write((records) => put(records, `${PAGE}/self`, pageOf([WORDS], "owner-only")));
  expect(await listed()).toBe(0);
  elsewhere().status = "away";
  expect(await listed()).toBe(0);
});

test("where Tap listens to no server, every page is read from its member's own", async () => {
  listenedTo = [];
  (servers[OURS] as Server).records.delete(`${CARD}/${PICTURE}`);
  expect(await seen(null)).toEqual({ ...BEFORE, page: "1 cards", picture: 404 });
});

test.each(VIEWERS)(
  "people search, asked by %s, leaves out a member who moved, at one look-up of each identity",
  async (_who, viewer) => {
    expect(await searched(viewer)).toEqual({ names: ["Before"], lookups: 1 });
    expect(await searched(viewer, "Before")).toEqual({ names: ["Before"], lookups: 0 });
    move();
    expect(await searched(viewer)).toEqual({ names: [], lookups: 1 });
    expect(await searched(viewer, "Before")).toEqual({ names: [], lookups: 0 });
    // Back on the server Tap listens to, they are found again.
    home = OURS;
    now += TTL_MS;
    expect((await searched(viewer)).names).toEqual(["Before"]);
    directory = "away";
    now += TTL_MS;
    expect((await searched(viewer)).names).toEqual([]);
  },
);

/** Tap tells of the owner's account at the server it listens to. */
async function accountHeard(active: boolean): Promise<void> {
  const { apply } = await createIndexWriter(indexer).takeTurn(async () => true);
  const status = active ? "active" : "deactivated";
  await apply({ id: 3, type: "identity", did: OWNER, handle, active, status } as never);
}
/** The page job asks the server the account is on now whether it serves it, as within the hour, or as someone signs in. */
async function hourlyLook(): Promise<void> {
  const checks = createAccountChecks(pool);
  await checks.request(OWNER);
  for (const check of await checks.take(10)) await checks.settle(check, { active: true });
}

describe("a member who moved away, closed their page there, and came back with it", () => {
  /** What was changed on the other server came home with them; Tap has sent nothing of it. */
  const comeBack = () => {
    home = OURS;
    servers[OURS] = structuredClone(elsewhere());
    now += TTL_MS;
  };
  const closed = (records: Records) => {
    put(records, `${PAGE}/self`, pageOf([WORDS], "owner-only"));
    records.delete(`${CARD}/${PICTURE}`);
    put(records, `${PROFILE}/self`, profileOf("After"));
  };
  const AFTER = { page: "restricted", name: "After", picture: 404, avatar: 404 };

  test.each(VIEWERS)(
    "is shown to %s as they are now, though nobody looked while they were away",
    async (_who, viewer) => {
      move();
      await accountHeard(false);
      write(closed);
      comeBack();
      await hourlyLook();
      expect(await seen(viewer)).toEqual(AFTER);
      expect([await listed(), (await searched(viewer)).names]).toEqual([0, []]);
    },
  );

  test("is shown as they are now also when they were looked at while away", async () => {
    move();
    await accountHeard(false);
    await hourlyLook();
    expect(await seen(null)).toEqual(BEFORE);
    write(closed);
    comeBack();
    expect(await seen(null)).toEqual(AFTER);
    expect([await listed(), (await searched(null)).names]).toEqual([0, []]);
  });

  test("has a page they left open shown as it is now, and is asked to be confirmed once Tap hears of them", async () => {
    move();
    await accountHeard(false);
    write((records) => {
      put(records, `${PAGE}/self`, pageOf([WORDS]));
      records.delete(`${CARD}/${PICTURE}`);
    });
    comeBack();
    await accountHeard(true);
    await hourlyLook();
    expect(await seen(null)).toEqual({ ...BEFORE, page: "1 cards", picture: 404 });
    expect(await postgres.sql(database, "SELECT string_agg(did, ',') FROM appview.comparison_due")).toBe(OWNER);
  });

  test.each([
    { due: "was due", ask: true },
    { due: "was not due, as in the daily pass", ask: false },
  ])("is shown as they are now though they left while a comparison read them, when it $due", async ({ ask }) => {
    const writer = createIndexWriter(indexer);
    if (ask) await writer.askNow(OWNER);
    whileListed = () => accountHeard(false);
    const compare = createIndexComparison({
      writer,
      due: createComparisonDue(indexer),
      passes: createComparisonPass(indexer),
      left: createLeftRepos(indexer),
      publicRepos: { fetch, pdsOf: async () => new URL(home), covers: (pds) => pds.origin === OURS },
      isOurs: async () => false,
      doubt: async () => {},
      log: silent,
    });
    await compare(OWNER, new AbortController().signal);
    expect(whileListed).toBeUndefined();
    move();
    write(closed);
    comeBack();
    await accountHeard(true);
    await hourlyLook();
    expect(await seen(null)).toEqual(AFTER);
    expect([await listed(), (await searched(null)).names]).toEqual([0, []]);
  });

  test("is refused while their server is away", async () => {
    move();
    await accountHeard(false);
    comeBack();
    await hourlyLook();
    (servers[OURS] as Server).status = "away";
    expect((await seen(null)).page).toBe(503);
  });
});

describe.each([
  ["our own domain", "moved.pds.example.com"],
  ["a domain of their own", "jane.example.org"],
])("a member whose handle is under %s", (_whose, name) => {
  test("is believed to be where their account is, whatever the handle, before a move and after it", async () => {
    handle = name;
    (servers[OURS] as Server).records.delete(`${CARD}/${PICTURE}`);
    write((records) => put(records, `${PAGE}/self`, pageOf([WORDS])));
    const shown = async () => {
      const body = (await (await get(`/users/${OWNER}/profile`, null)).json()) as { handle: string; cards: unknown[] };
      return [body.handle, body.cards.length];
    };
    expect(await shown()).toEqual([name, 2]);
    expect(asked).toEqual([]);
    move();
    expect(await shown()).toEqual([name, 1]);
    expect(asked.some((each) => each.startsWith("ours"))).toBe(false);
  });
});

test("a move is noticed once what was looked up of the identity is out of date, and not a moment later", async () => {
  expect((await seen(null)).page).toBe("2 cards");
  home = ELSEWHERE;
  write((records) => put(records, `${PAGE}/self`, pageOf([WORDS], "owner-only")));
  now += TTL_MS - 1;
  expect((await seen(null)).page).toBe("2 cards");
  now += 1;
  expect((await seen(null)).page).toBe("restricted");
});

test("once nobody can tell where a member's account is, nothing the index has of them is shown", async () => {
  expect([await seen(null), await listed()]).toEqual([BEFORE, 1]);
  directory = "away";
  now += TTL_MS - 1;
  expect([await seen(null), await listed()]).toEqual([BEFORE, 1]);
  now += 1;
  expect(await seen(null)).toEqual({ page: 503, name: undefined, picture: 503, avatar: 503 });
  expect(await listed()).toBe(0);
});

test("a member's page on the server Tap listens to is read from the index, and no server is asked for it", async () => {
  // The index is the older one here: it is believed, as Tap will tell of the change.
  (servers[OURS] as Server).records.delete(`${CARD}/${PICTURE}`);
  const page = await get(`/users/${OWNER}/profile`, null);
  expect(((await page.json()) as { cards: unknown[] }).cards).toHaveLength(2);
  expect(await listed()).toBe(1);
  expect(asked).toEqual([]);
  await get(`/users/${OWNER}/images/${PIC}/${CID}`, null);
  await get(`/users/${OWNER}/avatar`, null);
  expect(asked).toEqual(["ours getRecord", "ours getBlob", "ours getRecord", "ours getBlob"]);
});
