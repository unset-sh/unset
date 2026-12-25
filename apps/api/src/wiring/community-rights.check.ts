// Where one person's rights in a community end, on the group host unset runs: the API's routes and its own adapters
// over HTTP, a real host in Docker, and Postgres for the turns. Another app changes roles, policies and lists meanwhile.
//   bun run check:communities
// It starts its own container and removes it. It fails, not skips, without Docker and the Postgres PGHOST names.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { createGroupDirectory } from "../libs/atproto/group-host/directory.ts";
import { createGroupFounders } from "../libs/atproto/group-host/founders.ts";
import { createJoinForms } from "../libs/atproto/group-host/join-form.ts";
import { createGroupMembership, metaSpace } from "../libs/atproto/group-host/membership.ts";
import { createGroupFounding } from "../libs/atproto/group-host/provision.ts";
import { createTabImages, writesCards } from "../libs/atproto/group-host/tab-images.ts";
import { createTabStore } from "../libs/atproto/group-host/tab-store.ts";
import { createCommunityTabs, tabSpace } from "../libs/atproto/group-host/tabs.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { IMAGE_COLLECTION } from "../shared/documents/page-commit.ts";
import type { Did } from "../shared/identity/index.ts";
import type { Logger } from "../shared/log/index.ts";
import { internalApi } from "../app.ts";
import { testDeps } from "../app-tests/test-deps/index.ts";
import { wireTabLease } from "./communities.ts";
import { createFounderEndPass } from "./founder-ends.ts";
import { startGroupHost } from "./test-group-host.ts";

/** Nobody knows a server as ours, so nobody has to leave places for it. */
const NO_SHARE = {
  config: { SIGN_UP_SERVER: undefined },
  identity: { pdsOf: () => Promise.resolve(new URL("https://pds.example")) },
};

const silent: Logger = { info: () => {}, warn: () => {}, error: () => {}, logError: () => {} };

/** A community is made through the host each time, some seconds on a machine that emulates its processor. */
setDefaultTimeout(60_000);

let postgres: TestPostgres;
let locks: Pool;
let host: Awaited<ReturnType<typeof startGroupHost>>;
beforeAll(async () => {
  postgres = await startTestPostgres();
  locks = await postgres.connectAs(await postgres.migratedDatabase(), "backend");
  host = await startGroupHost();
}, 120_000);
afterAll(async () => {
  await host?.stop();
  await postgres?.stop();
}, 60_000);

/** What these tests read of an answer, whichever route gave it. */
type Answered = {
  readonly cards?: readonly { readonly text: string }[];
  readonly data?: readonly { readonly did: string }[];
  readonly [field: string]: unknown;
};

/** The API as `who` uses it; `between` sees each request to the host first. */
function api(between?: Parameters<typeof host.through>[0], active = true) {
  const lease = wireTabLease({ log: silent, memberServerLockPool: locks, ...NO_SHARE });
  const fetch = host.through(between);
  const options = {
    url: host.url,
    did: host.did,
    identity: host.identity,
    pdsCall: host.pdsCall,
    hosted: host.hosted,
    fetch,
  };
  const acting = { ...options, asGroup: host.asGroup(fetch), stillHeld: lease.stillHeld };
  let who: Did;
  const app = internalApi(
    testDeps({
      sessions: { current: () => Promise.resolve({ did: who, expiresAt: new Date() }) },
      // Their own accounts are in order unless said otherwise: the group host alone decides here.
      authorizer: { may: () => Promise.resolve(active ? "allow" : "deny") },
      communities: createGroupDirectory(options),
      membership: createGroupMembership(acting),
      tabs: createCommunityTabs(options),
      tabStore: createTabStore(acting),
      tabLease: lease,
      joinForms: createJoinForms(acting),
      communityImages: createTabImages({ ...options, asGroup: acting.asGroup, fileFetch: fetch }),
      images: {
        ...testDeps().images,
        draft: (_did, id) => Promise.resolve({ webp: webpOf(id), width: 640, height: 480, saved: async () => {} }),
      },
    }),
  );
  return async (caller: Did, method: string, path: string, body?: object) => {
    who = caller;
    const response = await app.handle(
      new Request(`http://backend${path}`, {
        method,
        ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      }),
    );
    const text = await response.text();
    return { status: response.status, body: (text === "" ? {} : JSON.parse(text)) as Answered };
  };
}

const card = (text: string, key = "3jzfcijpj2z2a") => ({ documents: [{ rkey: "", cid: "", key, text }] });

/** A community of an admin, a second admin and a member, whose three tabs each hold one card. */
async function community(joinPolicy: "open" | "approval" = "open") {
  const [admin, second, member, stranger] = await Promise.all([1, 2, 3, 4].map(() => host.newPerson()));
  if (!admin || !second || !member || !stranger) throw new Error("unreachable");
  const group = await host.found(admin, joinPolicy);
  const send = api();
  for (const each of [second, member]) {
    await host.joins(each, group);
    if (joinPolicy === "approval") {
      const letIn = await send(admin, "PUT", `/communities/${group}/members/${each}`);
      expect(letIn.status).toBe(204);
    }
  }
  await host.setRoles(admin, group, second, ["member", "admin"]);
  for (const tab of ["public", "members", "admins"]) {
    const saved = await send(admin, "PATCH", `/communities/${group}/tabs/${tab}/documents`, card(`on ${tab}`));
    expect(saved.body.saved).toHaveLength(1);
  }
  return { admin, second, member, stranger, group, send, at: `/communities/${group}` };
}
const texts = (answer: { body: Answered }) => answer.body.cards?.map(({ text }) => text) ?? answer.body.code;

test("someone put out reads nothing of the community on their next request", async () => {
  const { admin, member, group, send, at } = await community();
  expect(texts(await send(member, "GET", `${at}/tabs/members`))).toEqual(["on members"]);
  await host.putOut(admin, group, member);
  for (const path of [
    "/tabs/members",
    "/tabs/admins",
    "/members",
    "/activity",
    "/tabs/members/documents",
    "/tabs/members/pictures",
  ])
    expect([path, (await send(member, "GET", `${at}${path}`)).status]).toEqual([path, 403]);
  expect((await send(member, "GET", `/me/communities/${group}`)).body).toMatchObject({
    status: "none",
    tabs: ["public"],
    admits: false,
  });
});

test("the host says where everyone stands, whoever asks, and each is offered the tabs they may read", async () => {
  const { admin, second, member, stranger, group, send } = await community("approval");
  const [waiting, demoted] = await Promise.all([1, 2].map(() => host.newPerson()));
  if (!waiting || !demoted) throw new Error("unreachable");
  await host.joins(demoted, group);
  expect((await send(admin, "PUT", `/communities/${group}/members/${demoted}`)).status).toBe(204);
  await host.setRoles(admin, group, demoted, ["member", "admin"]);
  await host.setRoles(admin, group, demoted, ["member"]);
  await host.joins(waiting, group);
  await host.putOut(admin, group, second);
  const standings = {
    outsider: [stranger, "none", ["public"]],
    waiting: [waiting, "pending", ["public"]],
    member: [member, "member", ["public", "members"]],
    admin: [admin, "member", ["public", "members", "admins"]],
    "former admin, now a member": [demoted, "member", ["public", "members"]],
    "former admin who left": [second, "none", ["public"]],
  } as const;
  for (const [name, [who, status, tabs]] of Object.entries(standings)) {
    const answer = await send(who, "GET", `/me/communities/${group}`);
    expect([name, answer.status, answer.body.status, answer.body.tabs]).toEqual([name, 200, status, tabs]);
  }
});

test("an admin made a member again changes nothing, on any route", async () => {
  const { admin, second, group, send, at, stranger } = await community("approval");
  await host.joins(stranger, group);
  await host.setRoles(admin, group, second, ["member"]);
  const tries: [string, string, object?][] = [
    ["PATCH", `${at}/tabs/public/documents`, card("mine", "3jzfcijpj2z2b")],
    ["PATCH", `${at}/tabs/members/documents`, card("mine", "3jzfcijpj2z2b")],
    ["PATCH", `${at}/tabs/admins/documents`, card("mine", "3jzfcijpj2z2b")],
    ["GET", `${at}/tabs/admins`],
    ["PUT", `${at}/members/${stranger}`],
    ["DELETE", `${at}/requests/${stranger}`],
    ["PATCH", at, { joinPolicy: "open" }],
    ["PUT", `${at}/join-form`, { rules: [], questions: ["why?"] }],
  ];
  for (const [method, path, body] of tries)
    expect([method, path, (await send(second, method, path, body)).status]).toEqual([method, path, 403]);
  expect(texts(await send(admin, "GET", `${at}/tabs/public`))).toEqual(["on public"]);
});

test("an admin whose role goes after the host gave the save its token writes nothing", async () => {
  const { admin, second, group, send, at } = await community();
  const racing = api(async (method) => {
    if (method === "com.atproto.space.applyWrites") await host.setRoles(admin, group, second, ["member"]);
    return undefined;
  });
  const answer = await racing(second, "PATCH", `${at}/tabs/members/documents`, card("late", "3jzfcijpj2z2b"));
  expect(answer.body.saved).toEqual([]);
  expect(texts(await send(admin, "GET", `${at}/tabs/members`))).toEqual(["on members"]);
});

const policy = (group: Did, tab: string, readers: readonly string[], edits: boolean, publicRead = false) => ({
  $type: "org.atgrp.policy",
  publicRead,
  grants: readers.map((role) => ({
    role,
    read: true,
    ...(edits && role === "admin"
      ? {
          permissions: [
            `space:sh.unset.community?authority=${group}&skey=${tab}&collection=sh.unset.actor.page&action=create&action=update&action=delete`,
          ],
        }
      : {}),
  })),
});

test.each([
  ["members", false],
  ["public", false],
  ["members", true],
] as const)(
  "a save never opens the %s tab again to those an admin closed it to (part of the old rights kept: %p)",
  async (tab, edits) => {
    const { admin, second, member, group, send, at } = await community();
    const space = tabSpace(group, tab);
    await host.askAsGroup(admin, group, space, "com.atproto.space.updateSpace", {
      space,
      policy: policy(group, tab, ["admin"], edits),
    });
    const reads = async () => (await send(member, "GET", `${at}/tabs/${tab}`)).status;
    const closed = await reads();
    expect(closed).not.toBe(200);
    await send(second, "PATCH", `${at}/tabs/${tab}/documents`, card("for admins", "3jzfcijpj2z2b"));
    await send(second, "PUT", `${at}/join-form`, { rules: [], questions: ["why?"] });
    expect(await reads()).toBe(closed);
  },
);

/** A Public tab's policy as unset made it before tabs held pictures and join forms: it refuses both. */
const earlier = (group: Did, publicRead: boolean) => ({
  $type: "org.atgrp.policy",
  publicRead,
  grants: [
    {
      role: "admin",
      read: true,
      permissions: [
        `space:sh.unset.community?authority=${group}&skey=public&collection=sh.unset.actor.page&collection=sh.unset.card&action=create&action=update&action=delete`,
      ],
    },
  ],
});

/** Saves an image record on the Public tab as `who`; `between` sees each request to the host first. */
async function savePicture(who: Did, group: Did, between?: Parameters<typeof host.through>[0]) {
  const fetch = host.through(between);
  const options = { url: host.url, did: host.did, pdsCall: host.pdsCall, fetch, asGroup: host.asGroup(fetch) };
  const store = await createTabStore({ ...options, stillHeld: () => Promise.resolve(true) })(who, group, "public");
  if (!store.ok) throw new Error(store.failure);
  const record = { $type: IMAGE_COLLECTION, createdAt: new Date().toISOString() };
  const write = { op: "create", collection: IMAGE_COLLECTION, rkey: "3jzfcijpj2z2b", record } as const;
  return (await store.value.applyWrites(group, [write], "space")).ok;
}
async function saveForm(who: Did, group: Did, between?: Parameters<typeof host.through>[0]) {
  const form = { rules: [], questions: ["why?"] };
  return (await api(between)(who, "PUT", `/communities/${group}/join-form`, form)).status === 204;
}

test.each([
  ["a picture", savePicture, "com.atproto.space.applyWrites"],
  ["the join form", saveForm, "com.atproto.space.putRecord"],
] as const)(
  "saving %s never writes over the policy: a tab closed at any moment of the save stays exactly as it was closed",
  async (_what, save, write) => {
    const { admin, second, member, group, send, at } = await community();
    const space = tabSpace(group, "public");
    const put = (policy: ReturnType<typeof earlier>) =>
      host.askAsGroup(admin, group, space, "com.atproto.space.updateSpace", { space, policy });
    // As the save's own write leaves, and as a change to the policy would, had the save one.
    for (const moment of [write, "com.atproto.space.updateSpace"]) {
      let left = earlier(group, true);
      await put(left);
      expect((await send(member, "GET", `${at}/tabs/public`)).status).toBe(200);
      const saved = await save(second, group, async (asked) => {
        if (asked === moment) await put((left = earlier(group, false)));
        return undefined;
      });
      expect([moment, saved]).toEqual([moment, false]);
      expect([moment, await host.policyOf(admin, group, space)]).toEqual([moment, left]);
    }
  },
);

test("a first save finds the tab's space made and closed meanwhile, and leaves it closed", async () => {
  const [admin, member] = await Promise.all([1, 2].map(() => host.newPerson()));
  if (!admin || !member) throw new Error("unreachable");
  const group = await host.found(admin, "open");
  await host.joins(member, group);
  const space = tabSpace(group, "public");
  let made = false;
  const racing = api(async (asked) => {
    if (asked === "com.atproto.space.createSpace" && !made) {
      made = true;
      await host.askAsGroup(admin, group, space, asked, {
        spaceType: "sh.unset.community",
        skey: "public",
        policy: earlier(group, false),
      });
    }
    return undefined;
  });
  const answer = await racing(admin, "PATCH", `/communities/${group}/tabs/public/documents`, card("first"));
  expect([made, answer.body.saved]).toEqual([true, []]);
  expect(await host.policyOf(admin, group, space)).toEqual(earlier(group, false));
});

test("letting in names one waiting request: not a member's, not one taken back, not one of another community", async () => {
  const { admin, second, stranger, group, send, at } = await community("approval");
  const accept = async (who: Did, person: Did, where = at) =>
    (await send(who, "PUT", `${where}/members/${person}`)).status;
  expect(await accept(admin, second)).not.toBe(204);
  expect((await send(second, "GET", `/me/communities/${group}`)).body.admits).toBe(true);
  await host.joins(stranger, group);
  const other = await host.found(stranger, "approval");
  expect(await accept(stranger, stranger, `/communities/${group}`)).toBe(403);
  expect(await accept(admin, stranger, `/communities/${other}`)).toBe(403);
  expect((await send(stranger, "DELETE", `/me/communities/${group}`)).status).toBe(204);
  expect(await accept(admin, stranger)).toBe(403);
  await host.joins(stranger, group);
  expect(await accept(admin, stranger)).toBe(204);
  await host.putOut(admin, group, stranger);
  expect(await accept(admin, stranger)).toBe(403);
});

test("the activity names every member of a community with more than one page of them", async () => {
  const { admin, group, send, at } = await community();
  const more = await Promise.all(Array.from({ length: 105 }, () => host.newPerson()));
  for (const each of more) await host.joins(each, group);
  const seen = new Set<string>();
  let cursor = "";
  do {
    const page = await send(
      admin,
      "GET",
      `${at}/activity${cursor === "" ? "" : `?cursor=${encodeURIComponent(cursor)}`}`,
    );
    expect(page.status).toBe(200);
    for (const { did } of page.body.data ?? []) seen.add(did);
    cursor = (page.body.cursor as string | undefined) ?? "";
  } while (cursor !== "");
  expect(seen.size).toBe(108);
});

test("nobody past the first hundred is missing, or loses a right: 101 and 201 members, and as many waiting", async () => {
  const { admin, second, member, stranger, group, send, at } = await community("approval");
  const people = async () => {
    const seen: string[] = [];
    let cursor: unknown;
    do {
      const from = cursor === undefined ? "" : `?cursor=${encodeURIComponent(cursor as string)}`;
      const page = await send(admin, "GET", `${at}/members${from}`);
      expect(page.status).toBe(200);
      seen.push(...(page.body.data ?? []).map(({ did }) => did));
      cursor = page.body.cursor;
    } while (cursor !== undefined);
    return seen;
  };
  const inside: Did[] = [admin, second, member];
  for (const count of [101, 201]) {
    const more = await Promise.all(Array.from({ length: count - inside.length }, () => host.newPerson()));
    for (const each of more) await host.joins(each, group);
    const waiting = async () => (await send(admin, "GET", `/me/communities/${group}`)).body;
    const full = await waiting();
    expect([(full.requests as unknown[]).length, full.moreRequests]).toEqual(
      more.length >= 100 ? [100, true] : [more.length, undefined],
    );
    // The oldest waits behind the hundred shown, and is let in all the same.
    for (const each of more) expect((await send(admin, "PUT", `${at}/members/${each}`)).status).toBe(204);
    inside.push(...more);
    expect((await waiting()).requests).toEqual([]);
    expect((await people()).toSorted()).toEqual(inside.toSorted());
    const last = inside.toSorted().at(-1) as Did;
    await host.setRoles(admin, group, last, ["member", "admin"]);
    expect((await send(last, "GET", `/me/communities/${group}`)).body.tabs).toEqual(["public", "members", "admins"]);
    const key = `3jzfcijpj2z${count === 101 ? "3" : "4"}a`;
    expect((await send(last, "PATCH", `${at}/tabs/admins/documents`, card("from the last", key))).status).toBe(200);
  }
  expect((await send(stranger, "GET", `${at}/members`)).status).toBe(403);
}, 180_000);

test("a member of 101 communities, then of 201, has each of them listed", async () => {
  const [member, send] = [await host.newPerson(), api()];
  const groups: Did[] = [];
  for (const count of [101, 201]) {
    while (groups.length < count) groups.push(await host.found(member, "open"));
    const listed = await send(member, "GET", "/me/communities");
    expect(listed.body.data?.map(({ did }) => did).toSorted()).toEqual(groups.toSorted());
    expect(listed.body.more).toBeUndefined();
  }
}, 240_000);

const LIST = "org.atgrp.internal.listSpaceRecords";
const GROUP = "org.atgrp.internal.getGroup";
/** What a host may answer in place of a whole page: each is a failure to read, never the end of the list. */
const BROKEN: readonly [string, () => Response][] = [
  ["a page of HTML", () => new Response("<html></html>", { headers: { "content-type": "text/html" } })],
  ["no list", () => Response.json({})],
  ["a list that is none", () => Response.json({ records: {} })],
  ["a cursor that is no text", () => Response.json({ records: [], cursor: 7 })],
  ["the same cursor for ever", () => Response.json({ records: [{ uri: "a", repo: "b", cid: "c" }], cursor: "7" })],
];
test.each(BROKEN)("%s is no short list, on a tab, in its editor or in the activity", async (_name, answer) => {
  const { admin, group, at } = await community();
  const broken = api((method) => (method === LIST ? answer() : undefined));
  for (const path of ["/tabs/public", "/tabs/members", "/tabs/members/documents", "/activity"]) {
    const { status } = await broken(admin, "GET", `${at}${path}`);
    expect([path, status]).toEqual([path, 502]);
  }
  const saved = await broken(admin, "PATCH", `${at}/tabs/members/documents`, card("more", "3jzfcijpj2z2b"));
  expect(saved.status).toBe(502);
  expect(texts(await api()(admin, "GET", `/communities/${group}/tabs/members`))).toEqual(["on members"]);
});

test("the activity is refused, not shown without the requests, while the host does not say who is asking", async () => {
  const { admin, stranger, group, at } = await community("approval");
  await host.joins(stranger, group);
  const half = api((method, url) =>
    method === GROUP && url.searchParams.get("group") === group && asked++ > 0
      ? new Response(null, { status: 503 })
      : undefined,
  );
  let asked = 0;
  expect((await half(admin, "GET", `${at}/activity`)).status).toBe(503);
});

test("someone joining answers the questions even when the host does not say how the community lets people in", async () => {
  const { admin, stranger, group, send, at } = await community("approval");
  expect((await send(admin, "PUT", `${at}/join-form`, { rules: [], questions: ["Why?"] })).status).toBe(204);
  expect((await send(stranger, "PUT", `/me/communities/${group}`, {})).body.code).toBe("answers_needed");
  let asked = 0;
  const half = api((method) => (method === GROUP && asked++ === 1 ? new Response(null, { status: 503 }) : undefined));
  expect((await half(stranger, "PUT", `/me/communities/${group}`, {})).status).toBe(503);
  expect((await send(stranger, "GET", `/me/communities/${group}`)).body.status).toBe("none");
});

test("while the host is away nothing private is shown, and every request ends within its time", async () => {
  const { member, admin, send, at, group } = await community();
  await host.halt();
  try {
    const started = performance.now();
    const answers = await Promise.all(
      [`${at}/tabs/members`, `${at}/tabs/public`, `${at}/members`, `${at}/activity`, `/me/communities/${group}`].map(
        async (path) => [path, (await send(member, "GET", path)).status],
      ),
    );
    expect(answers.map(([, status]) => status)).toEqual([503, 503, 503, 503, 503]);
    expect(performance.now() - started).toBeLessThan(12_000);
  } finally {
    await host.resume();
  }
  expect((await send(admin, "GET", `${at}/tabs/members`)).status).toBe(200);
});

test("a host that goes away between naming the community and its list is away, not empty", async () => {
  const { member, at } = await community();
  for (const path of ["/tabs/members", "/tabs/public", "/activity"]) {
    let gone: Promise<unknown> | undefined;
    const going = api(async (method) => {
      if (method === LIST) await (gone ??= host.halt());
      return undefined;
    });
    try {
      expect([path, (await going(member, "GET", `${at}${path}`)).status]).toEqual([path, 503]);
    } finally {
      await host.resume();
    }
  }
});

test("a host that answers every page slowly holds a request no longer than one deadline", async () => {
  const { member, at } = await community();
  let page = 0;
  const slow = api(async (method) => {
    if (method !== LIST) return undefined;
    await Bun.sleep(4_000);
    return Response.json({ records: [], cursor: String((page += 1)) });
  });
  const started = performance.now();
  const answers = await Promise.all(["/tabs/members", "/activity"].map((path) => slow(member, "GET", `${at}${path}`)));
  expect(answers.map(({ status }) => status)).toEqual([503, 503]);
  expect(performance.now() - started).toBeLessThan(15_000);
}, 60_000);

/** Whether the host starts a group for `member` when they ask it themselves. */
const founds = (member: Did) =>
  host
    .ask(member, "org.atgrp.internal.createGroup", {
      handle: `x${crypto.randomUUID().slice(0, 8)}.c.checks.unset.name`,
      displayName: "Theirs",
      joinPolicy: "open",
    })
    .then(
      () => true,
      () => false,
    );
/** A founding as the API runs it. The host cannot read this client's metadata, so it stops after the admission. */
const founding = (fetch = host.through()) =>
  createGroupFounding({
    url: host.url,
    did: host.did,
    identity: host.identity,
    client: host.client,
    pdsCall: host.pdsCall,
    scope: "atproto",
    saveGrant: () => Promise.reject(new Error("nothing is founded here")),
    endGrant: () => Promise.resolve(),
    fetch,
    log: silent,
  });
const RIDERS = { name: "riders", displayName: "Riders", joinPolicy: "open" } as const;

test("a member founds on the host only through unset, also after an answer to the admission that was lost", async () => {
  const [plain, unlucky] = [await host.newPerson(), await host.newPerson()];
  let whileFounding: boolean | undefined;
  const found = founding(
    host.through(async (method) => {
      if (method === "org.atgrp.internal.provisionGroup") whileFounding ??= await founds(plain);
      return undefined;
    }),
  );
  expect(await founds(plain)).toBe(false);
  expect((await found(plain, RIDERS)).ok).toBe(false);
  // For as long as a founding runs the host takes the member's own requests too: its founders are founders at large.
  expect(whileFounding).toBe(true);
  expect(await founds(plain)).toBe(false);

  let redeemed: number | undefined;
  const lost = founding(async (input, init) => {
    const answer = await host.through()(input, init);
    if (!new Request(input as Request).url.endsWith("redeemAdmission")) return answer;
    redeemed = answer.status;
    throw new TypeError("connection closed");
  });
  expect(await lost(unlucky, RIDERS)).toEqual({ ok: false, failure: "host_unreachable" });
  expect(redeemed).toBe(200);
  expect(await founds(unlucky)).toBe(false);
});

test("a founder the host kept is ended by the job, once the founding must be over", async () => {
  const member = await host.newPerson();
  const kept = founding(
    host.through((method) =>
      method === "org.atgrp.internal.removeFounder" ? new Response(null, { status: 503 }) : undefined,
    ),
  );
  await kept(member, RIDERS);
  expect(await founds(member)).toBe(true);
  const founders = createGroupFounders({ ...host, fetch: host.through() });
  const pass = (minutes: number) =>
    createFounderEndPass({ log: silent, founders, now: () => new Date(Date.now() + minutes * 60_000) })(
      AbortSignal.timeout(30_000),
    );
  await pass(0);
  expect(await founds(member)).toBe(true);
  await pass(3);
  expect(await founds(member)).toBe(false);
});

test("unset, though the host's operator, is shown no more of a closed community than any stranger", async () => {
  const { admin, stranger, group, send, at } = await community();
  expect((await send(stranger, "GET", at)).body.about).toBeDefined();
  expect((await send(stranger, "GET", `${at}/tabs/public`)).status).toBe(200);
  for (const space of [metaSpace(group), tabSpace(group, "public")]) await host.closes(admin, group, space);
  const shown = await send(stranger, "GET", at);
  expect(shown.body).toEqual({ did: group, handle: expect.any(String) });
  expect((await send(stranger, "GET", `${at}/tabs/public`)).status).toBe(502);
});

test("the host ends an app's grant as its member leaves or is put out, and that grant alone wrote nothing", async () => {
  const { admin, second, member, group } = await community();
  await host.setRoles(admin, group, member, ["member", "admin"]);
  for (const [who, goes] of [
    [second, () => host.ask(second, "org.atgrp.leaveGroup", { group })],
    [member, () => host.putOut(admin, group, member)],
  ] as const) {
    const grant = await host.grantTo(who);
    // On a community of their own, which they stay in, it goes on.
    expect(await grant.renews()).toBe(true);
    expect(await grant.writes()).toBe(false);
    await host.joins(admin, grant.group);
    await host.setRoles(who, grant.group, admin, ["member", "admin"]);
    await goes();
    expect(await grant.renews()).toBe(true);
    if (who === second) await host.ask(who, "org.atgrp.leaveGroup", { group: grant.group });
    else await host.putOut(admin, grant.group, who);
    expect(await grant.renews()).toBe(false);
  }
});

test("an admin who left and joined again acts for the community, though the host ended the grant they had before", async () => {
  const { admin, second } = await community();
  const { group, ...grant } = await host.grantTo(second);
  await host.joins(admin, group);
  await host.setRoles(second, group, admin, ["member", "admin"]);
  const send = api();
  // Each its own card: a second new one under the same key is a conflict.
  const save = async (text: string, key: string) =>
    (await send(second, "PATCH", `/communities/${group}/tabs/public/documents`, card(text, key))).body.saved;
  expect(await save("before", "3jzfcijpj2z2a")).toHaveLength(1);
  await host.ask(second, "org.atgrp.leaveGroup", { group });
  expect(await save("while away", "3jzfcijpj2z2b")).toBeUndefined();
  await host.joins(second, group);
  await host.setRoles(admin, group, second, ["member", "admin"]);
  // Each save asks the host for a token of its own, so the ended grant is neither used nor in the way.
  expect(await save("back", "3jzfcijpj2z2c")).toHaveLength(1);
  expect(await grant.renews()).toBe(false);
});

test("a tab's editor is told by what the host lets a role write: its cards, not some other record", async () => {
  const { admin, member, group } = await community();
  const space = tabSpace(group, "public");
  const { grants, ...rest } = (await host.policyOf(admin, group, space)) as { grants: { role: string }[] };
  const permission = `space:sh.unset.community?authority=${group}&skey=public&collection=com.example.other&action=create`;
  const others = grants.filter(({ role }) => role !== "member");
  const policy = { ...rest, grants: [...others, { role: "member", read: true, permissions: [permission] }] };
  await host.askAsGroup(admin, group, space, "com.atproto.space.updateSpace", { space, policy });
  const edits = async (who: Did) => {
    const acting = await host.asGroup(host.through())(who, group, space);
    if (!acting.ok) throw new Error(acting.failure);
    return writesCards(acting.value.scope, group, space);
  };
  expect([await edits(admin), await edits(member)]).toEqual([true, false]);
});

test("an admin whose account is inactive is shown no one who asks to join, though their PDS still signs for them", async () => {
  const { admin, stranger, group, send } = await community("approval");
  const standing = `/me/communities/${group}`;
  expect((await send(stranger, "PUT", standing)).body.status).toBe("pending");
  expect((await send(admin, "GET", standing)).body).toMatchObject({ admits: true, requests: [{ did: stranger }] });
  const { status, body } = await api(undefined, false)(admin, "GET", standing);
  expect([status, body.status, body.admits, body.requests]).toEqual([200, "member", false, undefined]);
});

test("nobody asks to join a community whose settings the host keeps from them, and no request is left there", async () => {
  const { admin, stranger, group, send } = await community("approval");
  await host.closes(admin, group, metaSpace(group));
  expect((await send(stranger, "GET", `/me/communities/${group}`)).body).not.toHaveProperty("joinPolicy");
  expect((await send(stranger, "PUT", `/me/communities/${group}`)).status).toBe(503);
  expect((await send(admin, "GET", `/me/communities/${group}`)).body.requests).toEqual([]);
});

/** A WebP file of one pixel's worth of nothing: its bytes only have to be told as WebP. */
const WEBP = new TextEncoder().encode(
  "RIFF\x1e\x00\x00\x00WEBPVP8X\n\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00VP8L\x00\x00\x00\x00",
);

/** A file for each draft, so that two drafts are two pictures. */
const webpOf = (draft: string) => new Uint8Array([...WEBP, ...new TextEncoder().encode(draft)]);

/** The Public tab of a new community with a picture of its own, on the card `KEYS[0]`, and what a save asks the host. */
async function pictured() {
  const KEYS = ["3jzfcijpj2z3a", "3jzfcijpj2z3b", "3jzfcijpj2z3c", "3jzfcijpj2z3d"] as const;
  const { admin, at } = await community();
  const asked: string[] = [];
  const send = api((lxm, url) => {
    const named = url.searchParams.get("collection") ?? url.searchParams.get("uri")?.split("/").at(-2);
    asked.push([lxm.split(".").at(-1), named?.split(".").at(-1)].filter(Boolean).join(" "));
    return undefined;
  });
  const save = async (document: object, tab = "public") => {
    asked.length = 0;
    const { status, body } = await send(admin, "PATCH", `${at}/tabs/${tab}/documents`, { documents: [document] });
    const saved = (body.saved as { rkey: string; cid: string }[] | undefined)?.[0];
    const refused = (body.refused as { code: string }[] | undefined)?.map(({ code }) => code);
    return {
      status,
      saved,
      answer: saved === undefined ? (refused?.[0] ?? (body.stopped as string | undefined) ?? "unsaved") : "saved",
    };
  };
  /** The pictures the editor lists for each card, by record key. */
  const pictures = async (tab = "public") => {
    const { body } = await send(admin, "GET", `${at}/tabs/${tab}/documents`);
    const cards = body.cards as unknown as readonly {
      rkey: string;
      images?: { image: { uri: string; cid: string } }[];
    }[];
    return new Map(cards.map(({ rkey, images = [] }) => [rkey, images.map(({ image }) => image)]));
  };
  const show = (key: string, ...images: object[]) => ({
    rkey: "",
    cid: "",
    key,
    content: { kind: "pictures", images: images.map((use) => ({ alt: "Ride", ...use })) },
  });
  const DRAFTS = ["8f9c2b1e-3d4a-4b5c-9e6f-7a8b9c0d1e2f", "8f9c2b1e-3d4a-4b5c-9e6f-7a8b9c0d1e30"] as const;
  const first = await save(show(KEYS[0], { draft: DRAFTS[0] }));
  const [image] = (await pictures()).get(KEYS[0]) ?? [];
  if (first.saved === undefined || image === undefined) throw new Error(`not saved: ${first.answer}`);
  const listed = () => asked.filter((each) => each === "listSpaceRecords image").length;
  return { KEYS, DRAFTS, save, show, pictures, image, card: first.saved, asked, listed };
}

test("a picture of the tab's own is put on a card by its address, and back on one it was taken off", async () => {
  const { KEYS, save, show, pictures, image, card: shown, asked, listed } = await pictured();
  const answers: string[] = [];
  const saved = async (document: object) => {
    const { answer, saved: stored } = await save(document);
    answers.push(
      `${answer}, listed ${listed()}, uploaded ${asked.filter((each) => each.startsWith("uploadBlob")).length}`,
    );
    return { rkey: KEYS[0], cid: stored?.cid ?? "" };
  };
  // Chosen from the tab's pictures, and named in the words.
  await saved(show(KEYS[1], { image }));
  await saved({ rkey: "", cid: "", key: KEYS[2], text: `A ride ![Ride](${image.uri})`, pictures: [image] });
  // Taken off, and put back as the editor's Undo does.
  const opened = { rkey: KEYS[0], cid: shown.cid };
  const without = await saved({ ...opened, content: { kind: "pictures", images: [] } });
  await saved({ ...without, content: { kind: "pictures", images: [{ image, alt: "Ride" }] } });
  const once = "saved, listed 1, uploaded 0";
  expect(answers).toEqual([once, once, "saved, listed 0, uploaded 0", once]);
  const now = await pictures();
  expect(KEYS.slice(0, 3).map((key) => now.get(key))).toEqual([[image], [image], [image]]);
});

test("a picture that is not this tab's, or not in the version named, is put on no card", async () => {
  const { KEYS, DRAFTS, save, show, pictures, image } = await pictured();
  const other = await pictured();
  expect((await save(show(KEYS[0], { draft: DRAFTS[1] }), "members")).answer).toBe("saved");
  const [elsewhere] = (await pictures("members")).get(KEYS[0]) ?? [];
  if (elsewhere === undefined) throw new Error("no picture on Members");
  const wrong = { uri: image.uri, cid: elsewhere.cid };
  for (const named of [other.image, elsewhere, wrong]) {
    const words = { rkey: "", cid: "", key: KEYS[3], text: `![Ride](${named.uri})`, pictures: [named] };
    expect([(await save(show(KEYS[3], { image: named }))).answer, (await save(words)).answer]).toEqual([
      "image_new",
      "image_address",
    ]);
  }
  expect((await pictures()).has(KEYS[3])).toBe(false);
});

test("a save lists the tab's pictures once for all it names, and one of words alone never", async () => {
  const { KEYS, DRAFTS, save, show, image, listed } = await pictured();
  expect((await save({ rkey: "", cid: "", key: KEYS[1], text: "Words" })).answer).toBe("saved");
  expect(listed()).toBe(0);
  expect((await save(show(KEYS[2], { image }, { draft: DRAFTS[1] }))).answer).toBe("saved");
  expect(listed()).toBe(1);
});

test("a picture that no card on a tab shows is given to the tab's editors, not to those who only read it", async () => {
  const { admin, second, member, group } = await community();
  const store = await createTabStore({
    url: host.url,
    did: host.did,
    pdsCall: host.pdsCall,
    fetch: host.through(),
    asGroup: host.asGroup(host.through()),
    stillHeld: () => Promise.resolve(true),
  })(admin, group, "members");
  if (!store.ok) throw new Error(store.failure);
  const uploaded = await store.value.uploadPicture(group, WEBP);
  if (!uploaded.ok) throw new Error("not uploaded");
  const rkey = "3jzfcijpj2z2c";
  const record = {
    $type: IMAGE_COLLECTION,
    image: uploaded.file,
    aspectRatio: { width: 1, height: 1 },
    createdAt: new Date().toISOString(),
  };
  const write = { op: "create", collection: IMAGE_COLLECTION, rkey, record } as const;
  const saved = await store.value.applyWrites(group, [write], "space");
  if (!saved.ok) throw new Error("not saved");
  const cid = saved.records[0]?.cid;
  const picture = async (who: Did) => {
    const fetch = host.through();
    const read = createTabImages({
      url: host.url,
      did: host.did,
      identity: host.identity,
      pdsCall: host.pdsCall,
      hosted: host.hosted,
      fetch,
      fileFetch: fetch,
      asGroup: host.asGroup(fetch),
    });
    const shown = await read(group, rkey, cid ?? "", who, (file) => Promise.resolve(file));
    return shown.ok ? "shown" : shown.reason;
  };
  expect([await picture(admin), await picture(second), await picture(member)]).toEqual(["shown", "shown", "not_found"]);
});
