// What a real sign-in may write in a member's spaces (docs/decisions/0024), checked on a real PDS: our own OAuth client
// asks for a grant, the member signs in and agrees on the PDS's own endpoints, and the page's adapters use the session.
//   SPACES_PDS=http://127.0.0.1:2583 SPACES_HANDLE_DOMAIN=.test SPACES_OPEN_SIGN_UP=true \
//     bun test ./apps/api/src/libs/atproto/space-grant.check.ts
// The lexicons are not published: the PDS gets nothing but the scope. It fails, not skips, without the PDS.
import { describe, expect, test } from "bun:test";
import { buildAtprotoLoopbackClientMetadata, OAuthClient } from "@atproto/oauth-client";
import type { CardRepo } from "../../shared/documents/card-repo.ts";
import { CARD_COLLECTION } from "../../shared/documents/public-page.ts";
import { PAGE_COLLECTION } from "../../shared/documents/visibility.ts";
import { AUDIENCE_SPACES } from "../../shared/records/audience.ts";
import type { Did } from "../../shared/identity/index.ts";
import type { Logger } from "../../shared/log/index.ts";
import { createGraph } from "../../modules/graph/graph.ts";
import { world } from "../../modules/graph/test-world.ts";
import { agentOf, newAccount, type TestAccount } from "./accounts.check.ts";
import { agree, issuer, toPds } from "./browser-sign-in.check.ts";
import { didDocument } from "./identity.fake.ts";
import { createOAuthClient, runtimeImplementation, type SavedSession, type SavedState } from "./oauth/oauth-client.ts";
import { COMING_SPACE_SCOPES, PRIVATE_SPACE, SCOPE } from "./oauth/scopes.ts";
import { createWebpUpload } from "./pds/blob-upload.ts";
import { createCardRepo } from "./pds/card-repo.ts";
import { createPdsCall } from "./pds/pds-call.ts";
import { askForPrivateSpace } from "./pds/private-space-check.ts";
import { readPublicBlob, readPublicRecord } from "./pds/public-record.ts";
import { type PdsCall, saveRecord } from "./pds/repo-record.ts";
import {
  createFencedRecords,
  createForeignSpaceWrites,
  createMemberLists,
  createMemberRecordsCleanup,
  createPrivateRecords,
  createSpaceCardRepo,
  newRecordKey,
} from "./pds/space-repo.ts";
import { context } from "./pds/space-client.ts";

const REDIRECT = "http://127.0.0.1:8080/auth/callback";
type Graph = ReturnType<typeof createGraph>;
const KEY = "3jzfcijpj2z2a";
const FENCE_COLLECTION = "sh.unset.fence";
const TYPES = [PRIVATE_SPACE, ...Object.values(AUDIENCE_SPACES)] as const;
/** What we asked for before the fence. */
const BEFORE_FENCE = SCOPE.replaceAll(
  /([?&])collection=sh\.unset\.fence(&|(?= |$))/g,
  (_all, before: string, after: string) => (after === "&" ? before : ""),
);

const memory = <V>() => {
  const map = new Map<string, V>();
  return {
    map,
    get: (key: string) => Promise.resolve(map.get(key)),
    set: (key: string, value: V) => Promise.resolve(void map.set(key, value)),
    del: (key: string) => Promise.resolve(void map.delete(key)),
  };
};

/** A member signed in with a grant for `scope`, of which they left `allowed` in, and what the log heard. */
async function signedIn(scope: string, allowed?: string) {
  let held: { method: string; reached: () => void; delivery: Promise<void> } | undefined;
  const statuses: number[] = [];
  /** The network under the OAuth client: it keeps the next write of a kind, its token already on it, until `deliver`. */
  const network = async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (held === undefined || !url.includes(`/xrpc/com.atproto.space.${held.method}`)) return toPds(input, init);
    const here = held;
    held = undefined;
    here.reached();
    await here.delivery;
    const late = await toPds(input, init);
    statuses.push(late.status);
    return late;
  };
  const account = await newAccount();
  const { did } = account;
  const [stateStore, sessionStore] = [memory<SavedState>(), memory<SavedSession>()];
  const logged: string[] = [];
  const note = (event: string) => void logged.push(event);
  const log: Logger = { info: note, warn: note, error: note, logError: () => undefined };
  const requestLock = async <T>(_name: string, work: () => T | PromiseLike<T>) => work();
  const { handle } = account;
  const identityResolver = {
    resolve: () => Promise.resolve({ did, handle, didDoc: didDocument(did, issuer, [handle]) } as never),
  };
  const ours = await createOAuthClient({
    redirectUri: REDIRECT,
    stateStore,
    sessionStore,
    requestLock,
    fetch: network,
    identityResolver,
    knownPds: () => undefined,
    log,
  });
  // An older image is the same client with the scope it asked for: a loopback client's id carries its scope.
  const libraryStore = <V>() => memory<V>() as never;
  const client =
    scope === SCOPE
      ? ours.client
      : new OAuthClient({
          responseMode: "query",
          clientMetadata: buildAtprotoLoopbackClientMetadata({ scope, redirect_uris: [REDIRECT] }),
          stateStore: libraryStore(),
          sessionStore: libraryStore(),
          runtimeImplementation: runtimeImplementation(requestLock),
          fetch: Object.assign(network, { preconnect: () => undefined }),
          identityResolver,
          allowHttp: false,
        });
  const answer = await agree(account, await client.authorize(did, { scope }), allowed);
  const { session } = await client.callback(answer);

  const { pdsCall } = createPdsCall({
    client,
    attempt: (use) => use(),
    forgetGrant: () => Promise.resolve(),
    tokenSetRemains: () => Promise.resolve(true),
    log,
  });
  const space = (type: (typeof TYPES)[number]) => createSpaceCardRepo(pdsCall, type);
  return {
    did,
    pdsCall,
    session,
    granted: (await session.getTokenInfo(false)).scope,
    logged,
    statuses,
    space,
    cleanUp: () => createMemberRecordsCleanup(pdsCall)(did),
    revoke: () => client.revoke(did),
    hold(method: "applyWrites" | "putRecord" = "applyWrites") {
      const [reached, delivery] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      held = { method, reached: reached.resolve, delivery: delivery.promise };
      return { sent: reached.promise, deliver: () => delivery.resolve() };
    },
  };
}

const card = (text: string) => ({ $type: CARD_COLLECTION, content: { $type: "sh.unset.md.defs#document", text } });
async function firstCard(repo: CardRepo, did: TestAccount["did"]) {
  const head = await repo.latestCommit(did);
  if (!head.ok) throw new Error(head.failure);
  const page = {
    $type: PAGE_COLLECTION,
    createdAt: "2026-12-22T12:00:00.000Z",
    cards: [{ uri: `at://${did}/${CARD_COLLECTION}/${KEY}`, visibility: "only-me" }],
  };
  return repo.applyWrites(
    did,
    [
      { op: "create", collection: CARD_COLLECTION, rkey: KEY, record: card("words") },
      { op: "create", collection: PAGE_COLLECTION, rkey: "self", record: page },
    ],
    head.cid,
  );
}
const keysOf = async (repo: CardRepo, did: TestAccount["did"], collection: string) => {
  const listed = await repo.listRecords(did, collection);
  if (!listed.ok) throw new Error(listed.failure);
  return listed.records.map((record) => record.rkey);
};

describe("a sign-in, with our lexicons published nowhere", () => {
  test("may write the fence in every space", async () => {
    const m = await signedIn(SCOPE);
    // The PDS writes out who `authority` is when we leave it out; the rest is granted as asked.
    const granted = m.granted.replaceAll(`authority=${m.did}&`, "");
    // The PDS may name what a permission holds in another order, which says nothing: its matcher only asks what is there.
    const held = (scope: string) =>
      scope
        .split(" ")
        .map((each) => {
          const [name, query = ""] = each.split("?");
          return `${name}?${query.split("&").sort().join("&")}`;
        })
        .sort();
    expect(held(granted)).toEqual(held(SCOPE));
    for (const type of TYPES) {
      expect(await firstCard(m.space(type), m.did)).toMatchObject({ ok: true });
      expect(await keysOf(m.space(type), m.did, FENCE_COLLECTION)).toHaveLength(2);
    }
  }, 60_000);

  test("from before the fence saves nothing in any space, and says why", async () => {
    expect(BEFORE_FENCE).not.toContain(FENCE_COLLECTION);
    const m = await signedIn(BEFORE_FENCE);
    for (const type of TYPES) {
      expect(await firstCard(m.space(type), m.did)).toEqual({ ok: false, failure: "scope_missing" });
      expect(await keysOf(m.space(type), m.did, FENCE_COLLECTION)).toEqual([]);
      expect(await keysOf(m.space(type), m.did, CARD_COLLECTION)).toEqual([]);
    }
    expect(m.logged).toContain("pds.scope_missing");
  }, 60_000);

  // `refuseLate` may only say that nothing is on its way once the fence has ended: the copies for others are made then.
  test("that may write the followers' space but not end the private fence does not say that a late batch is refused", async () => {
    const own = (each: string) => each.startsWith(`space:${PRIVATE_SPACE}?`);
    const unfenced = SCOPE.split(" ").map((each) =>
      own(each) ? each.replace("&collection=sh.unset.fence", "") : each,
    );
    // No version of unset asked for this, and leaving permissions out cannot make it; the PDS gives it to whoever asks.
    const m = await signedIn(unfenced.join(" "));
    expect(await firstCard(m.space(AUDIENCE_SPACES.followers), m.did)).toMatchObject({ ok: true });
    expect(await firstCard(m.space(PRIVATE_SPACE), m.did)).toEqual({ ok: false, failure: "scope_missing" });
    expect(await m.space(PRIVATE_SPACE).refuseLate(m.did)).toBe(false);
  }, 60_000);

  test("whose member leaves the private space out keeps the others, and is turned away", async () => {
    const left = SCOPE.split(" ").filter((each) => !each.startsWith(`space:${PRIVATE_SPACE}?`));
    const m = await signedIn(SCOPE, left.join(" "));
    expect(m.granted).not.toContain(PRIVATE_SPACE);
    expect(await firstCard(m.space(AUDIENCE_SPACES.followers), m.did)).toMatchObject({ ok: true });
    expect(await askForPrivateSpace(m.session, m.did)).toBe("not_allowed");
    expect(await m.space(PRIVATE_SPACE).refuseLate(m.did)).toBe(false);
    expect(await m.space(PRIVATE_SPACE).loadPage(m.did)).toEqual({ ok: false, failure: "scope_missing" });
  }, 60_000);

  test("whose member rewrites a permission instead of leaving it out does not get it", async () => {
    const rewritten = SCOPE.replace(
      /(space:sh\.unset\.space\.private\?\S*?)&collection=sh\.unset\.fence/,
      (_all, before: string) => before,
    );
    expect(rewritten).not.toBe(SCOPE);
    expect((await signedIn(SCOPE, rewritten)).granted).not.toContain(PRIVATE_SPACE);
  }, 60_000);
});

/** `pdsCall`, whose writes wait until `count` of them are ready, so each has read before any has written. */
function writesTogether(pdsCall: PdsCall, count: number): PdsCall {
  const ready = Promise.withResolvers<void>();
  let waiting = 0;
  return async (ctx, did, op, opts) => {
    if (opts.idempotent) return pdsCall(ctx, did, op, opts);
    waiting += 1;
    if (waiting === count) ready.resolve();
    await ready.promise;
    return pdsCall(ctx, did, op, opts);
  };
}

/** The 26 bytes of the smallest WebP; the PDS reads a blob's type from the request and checks its hash alone. */
const WEBP = new Uint8Array(Buffer.from("UklGRhIAAABXRUJQVlA4TAYAAAAvQWxvAGs=", "base64"));

describe("a bookmark, the community's record type, with the grant a sign-in gives", () => {
  const BOOKMARK = "community.lexicon.bookmarks.bookmark";
  const record = { $type: BOOKMARK, subject: "https://example.com/a", createdAt: "2026-12-22T12:00:00.000Z" };

  test("is written, listed, removed, and taken with the account, in the private space", async () => {
    const m = await signedIn(SCOPE);
    const own = createFencedRecords(m.pdsCall);
    const listed = async () => {
      const held = await own.list(m.did, BOOKMARK);
      if (!held.ok) throw new Error(held.failure);
      return held.value;
    };
    expect(await own.put(m.did, BOOKMARK, KEY, record)).toMatchObject({ ok: true });
    const [saved] = await listed();
    expect(saved).toMatchObject({ rkey: KEY, value: record });
    expect(await own.removeVersion(m.did, BOOKMARK, KEY, saved?.cid ?? "")).toEqual({ ok: true, value: "removed" });
    expect(await listed()).toEqual([]);

    expect(await own.put(m.did, BOOKMARK, KEY, record)).toMatchObject({ ok: true });
    expect(await m.cleanUp()).toBe("ok");
    expect(await listed()).toEqual([]);
    expect(m.logged).not.toContain("pds.scope_missing");
  }, 60_000);

  test("cannot be written where others could read it", async () => {
    const m = await signedIn(SCOPE);
    const put = (method: string, body: object) =>
      m.pdsCall(
        context(),
        m.did,
        async (agent) => {
          const answer = await agent.fetchHandler(`/xrpc/${method}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ repo: m.did, collection: BOOKMARK, rkey: KEY, record, ...body }),
          });
          return answer.status;
        },
        { idempotent: true },
      );
    expect(await put("com.atproto.repo.putRecord", {})).toEqual({ kind: "ok", value: 403 });
    expect(await firstCard(m.space(AUDIENCE_SPACES.followers), m.did)).toMatchObject({ ok: true });
    const space = `at:space/${m.did}/${AUDIENCE_SPACES.followers}/self`;
    expect(await put("com.atproto.space.putRecord", { space })).toEqual({ kind: "ok", value: 403 });
  }, 60_000);
});

describe("a sign-in, in the member's public repo through the official client", () => {
  test("commits a card and a page on the head it read, and conflicts on an older one", async () => {
    const m = await signedIn(SCOPE);
    const repo = createCardRepo(m.pdsCall);
    const before = await repo.latestCommit(m.did);
    expect(before.ok).toBe(true);
    const saved = await firstCard(repo, m.did);
    expect(saved).toMatchObject({ ok: true, records: [{ rkey: KEY }, { rkey: "self" }] });
    const again = [{ op: "update", collection: CARD_COLLECTION, rkey: KEY, record: card("other words") }] as const;
    expect(await repo.applyWrites(m.did, again, before.ok ? before.cid : "")).toEqual({
      ok: false,
      failure: "conflict",
    });
    expect(await readPublicRecord(toPds, new URL(issuer), m.did, CARD_COLLECTION, KEY)).toMatchObject({
      ok: true,
      value: card("words"),
    });
  }, 60_000);

  test("saves a first profile once: of two saves that both read none, one conflicts", async () => {
    const m = await signedIn(SCOPE);
    const pdsCall = writesTogether(m.pdsCall, 2);
    const at = { collection: "sh.unset.actor.profile", rkey: "self" };
    const save = (displayName: string) =>
      saveRecord(pdsCall, null, m.did, at, () => ({
        ok: true,
        record: { $type: at.collection, displayName, createdAt: "2026-12-22T12:00:00.000Z" },
      }));
    const both = await Promise.all([save("A"), save("B")]);
    expect(both.map((each) => (each.kind === "ok" ? each.value.kind : each.kind)).sort()).toEqual([
      "conflict",
      "saved",
    ]);
  }, 60_000);

  test("uploads a picture that the public read gives back once a record names it", async () => {
    const m = await signedIn(SCOPE);
    const sent = await createWebpUpload(m.pdsCall)(m.did, WEBP);
    if (!sent.ok) throw new Error(sent.failure);
    const read = () => readPublicBlob(toPds, new URL(issuer), m.did, sent.file.ref.$link);
    expect(await read()).toEqual({ ok: false, reason: "not_found" });
    const image = { $type: "sh.unset.embed.image", image: sent.file, createdAt: "2026-12-22T12:00:00.000Z" };
    const repo = createCardRepo(m.pdsCall);
    const head = await repo.latestCommit(m.did);
    if (!head.ok) throw new Error(head.failure);
    const writes = [{ op: "create", collection: "sh.unset.embed.image", rkey: KEY, record: image }] as const;
    expect(await repo.applyWrites(m.did, writes, head.cid)).toMatchObject({ ok: true });
    expect(await read()).toEqual({ ok: true, bytes: WEBP });
  }, 60_000);

  test("reads a record nobody wrote as not found", async () => {
    const { did } = await newAccount();
    const read = await readPublicRecord(toPds, new URL(issuer), did, CARD_COLLECTION, KEY);
    expect(read).toEqual({ ok: false, reason: "not_found" });
  }, 60_000);
});

describe("a member's very first batch that arrives after their account's clean-up", () => {
  const late = async (before: (m: Awaited<ReturnType<typeof signedIn>>) => Promise<unknown>) => {
    const m = await signedIn(SCOPE);
    const held = m.hold();
    const saving = firstCard(m.space(PRIVATE_SPACE), m.did);
    await held.sent;
    expect(await m.cleanUp()).toBe("ok");
    await before(m);
    held.deliver();
    return { m, saved: await saving };
  };

  test("is refused once the grant is revoked, which the erasure does next", async () => {
    const { m, saved } = await late((each) => each.revoke());
    expect(m.statuses).toEqual([401]);
    expect(saved.ok).toBe(false);
  }, 60_000);

  test("lands before that: the gap decision 0024 names", async () => {
    const { m, saved } = await late(() => Promise.resolve());
    expect(m.statuses).toEqual([200]);
    expect(saved.ok).toBe(true);
    expect(await keysOf(m.space(PRIVATE_SPACE), m.did, CARD_COLLECTION)).toEqual([KEY]);
  }, 60_000);
});

describe("deleting what a member wrote, with the grant a sign-in gives", () => {
  const SLOW = 240_000;
  const quiet = () => undefined;
  const silent: Logger = { info: quiet, warn: quiet, error: quiet, logError: quiet };
  const AT = "2026-12-22T12:00:00.000Z";
  const INBOX = "sh.unset.space.inbox";
  const inboxOf = (did: Did) => `at:space/${did}/${INBOX}/self`;
  const FOLLOW = "sh.unset.graph.follow";
  const FRIEND = "sh.unset.graph.friend";
  const ANSWER = "sh.unset.graph.answer";
  const DELIVERY = "sh.unset.graph.delivery";
  const BLOCK = "sh.unset.graph.block";
  const MUTE = "sh.unset.graph.mute";
  const NOTICE = "sh.unset.graph.notice";
  const REQUEST = "sh.unset.graph.followRequest";

  /** What the member's repo in `space` holds, read with their password, which may read everything of theirs. */
  async function held(did: Did, space: string): Promise<string[]> {
    const query = new URLSearchParams({ space, repo: did, limit: "100" });
    const answer = await agentOf(did).fetchHandler(`/xrpc/com.atproto.space.listRecords?${query.toString()}`, {
      method: "GET",
    });
    const body = (await answer.json()) as { records?: { collection: string; rkey: string }[]; error?: string };
    if (body.error === "RepoNotFound") return [];
    if (body.records === undefined) throw new Error(body.error);
    return body.records.map(({ collection, rkey }) => `${collection}/${rkey}`).sort();
  }
  /** A write for the test's own sake, sent again when a busy PDS took too long. */
  const sent = async (write: () => Promise<{ readonly ok: boolean; readonly failure?: unknown }>) => {
    let answer = await write();
    for (let tries = 1; tries < 5 && answer.failure === "pds_unreachable"; tries += 1) answer = await write();
    expect(answer).toMatchObject({ ok: true });
  };

  /** `failed` may be tried again, as a member would; a busy PDS costs a try. */
  const cleaned = async (m: Awaited<ReturnType<typeof signedIn>>, asked = SCOPE) => {
    const cleanUp = createMemberRecordsCleanup(m.pdsCall, undefined, undefined, asked);
    let outcome = await cleanUp(m.did);
    for (let tries = 1; tries < 5 && outcome === "failed"; tries += 1) outcome = await cleanUp(m.did);
    return outcome;
  };

  /** A member with a relationship of each kind, each to someone else, whose inbox holds a request and two notices. */
  async function withFriends(someone: () => Promise<Did>) {
    const m = await signedIn(SCOPE);
    const [own, foreign] = [createPrivateRecords(m.pdsCall), createForeignSpaceWrites(m.pdsCall)];
    const lists = createMemberLists(m.pdsCall, silent);
    const others: Did[] = [];
    const other = async () => {
      const did = await someone();
      others.push(did);
      return did;
    };
    for (const collection of [FOLLOW, FRIEND, BLOCK, MUTE]) {
      const subject = await other();
      await sent(() => own.put(m.did, collection, subject, { $type: collection, subject, createdAt: AT }));
    }
    const answered = await other();
    await sent(() => own.put(m.did, ANSWER, `follow:${answered}`, { $type: ANSWER, subject: answered, createdAt: AT }));
    const subject = await other();
    const delivery = { $type: DELIVERY, subject, kind: "friend-ended", createdAt: AT };
    await sent(() => own.put(m.did, DELIVERY, KEY, delivery));
    await sent(() => lists.ensure(m.did, INBOX));
    for (const type of ["sh.unset.space.followers", "sh.unset.space.friends", "sh.unset.space.chosen"] as const) {
      const listed = await other();
      await sent(() => lists.add(m.did, type, [listed]));
    }
    const barred = await other();
    await sent(() => lists.bar(m.did, [barred]));
    for (const did of others) {
      const inbox = inboxOf(did);
      await sent(() => foreign.put(m.did, inbox, REQUEST, "self", { $type: REQUEST, subject: did, createdAt: AT }));
      for (const [key, kind] of [
        ["3jzfcijpj2z2b", "follow-ended"],
        ["3jzfcijpj2z2c", "follower-removed"],
      ] as const)
        await sent(() => foreign.put(m.did, inbox, NOTICE, key, { $type: NOTICE, subject: did, kind, createdAt: AT }));
      expect(await held(m.did, inbox)).toHaveLength(3);
    }
    return { m, others };
  }
  const left = async ({ m, others }: Awaited<ReturnType<typeof withFriends>>) => {
    const spaces = [...TYPES.map((type) => `at:space/${m.did}/${type}/self`), ...others.map((did) => inboxOf(did))];
    return (await Promise.all(spaces.map((space) => held(m.did, space)))).flat();
  };

  test(
    "takes it out of the inbox of everyone they dealt with, whatever the relationship",
    async () => {
      const world = await withFriends(async () => (await newAccount()).did);
      expect(await cleaned(world.m)).toBe("ok");
      expect(await left(world)).toEqual([]);
      expect(world.m.logged).not.toContain("pds.scope_missing");
    },
    SLOW,
  );

  test(
    "needs nothing of the other person's server: they may be gone",
    async () => {
      // Nobody's directory knows them, so their server cannot even be found.
      const letters = "abcdefghijklmnopqrstuvwxyz234567";
      const gone = () =>
        Promise.resolve(
          `did:plc:${[...crypto.getRandomValues(new Uint8Array(24))].map((n) => letters[n % 32]).join("")}` as Did,
        );
      const world = await withFriends(gone);
      expect(await cleaned(world.m)).toBe("ok");
      expect(await left(world)).toEqual([]);
    },
    SLOW,
  );

  test(
    "says so when their server refuses, which trying again does not change",
    async () => {
      const withoutDelete = SCOPE.replaceAll(/space:sh\.unset\.space\.inbox\?\S*authority=\*\S*/g, (scope) =>
        scope.replace("&action=delete", ""),
      );
      expect(withoutDelete).not.toBe(SCOPE);
      const m = await signedIn(withoutDelete);
      const { did: other } = await newAccount();
      const record = { $type: FOLLOW, subject: other, createdAt: AT };
      await sent(() => createPrivateRecords(m.pdsCall).put(m.did, FOLLOW, other, record));
      const request = { $type: REQUEST, subject: other, createdAt: AT };
      const inbox = inboxOf(other);
      await sent(() => createForeignSpaceWrites(m.pdsCall).put(m.did, inbox, REQUEST, "self", request));
      expect(await cleaned(m)).toBe("refused");
      expect(await held(m.did, inbox)).toEqual([`${REQUEST}/self`]);
    },
    SLOW,
  );

  /** Writes `collection` as the whole account may, which another app or an earlier unset did. */
  const written = async (did: Did, collection: string, space?: string) => {
    const answer = await agentOf(did).fetchHandler(
      `/xrpc/com.atproto.${space === undefined ? "repo" : "space"}.putRecord`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...(space === undefined ? {} : { space }),
          repo: did,
          collection,
          rkey: KEY,
          record: { $type: collection, createdAt: AT },
          validate: false,
        }),
      },
    );
    expect(answer.status).toBe(200);
  };
  const follows = async (m: Awaited<ReturnType<typeof signedIn>>) => {
    const { did: other } = await newAccount();
    const record = { $type: FOLLOW, subject: other, createdAt: AT };
    await sent(() => createPrivateRecords(m.pdsCall).put(m.did, FOLLOW, other, record));
    return other;
  };

  describe("goes on past what no sign-in of ours may delete, and says that it is left", () => {
    const BOOKMARK = "sh.unset.bookmark";
    const RETIRED = ["sh.unset.actor.preferences", "sh.unset.notification.settings"];

    test.each<[string, readonly string[]]>([
      ["types of ours that belong elsewhere", [NOTICE, "sh.unset.graph.friendRequest"]],
      ["types we no longer have", RETIRED],
      ["bookmarks, which are kept elsewhere now", [BOOKMARK]],
    ])(
      "in the member's private space: %s",
      async (_what, stays) => {
        const m = await signedIn(SCOPE);
        await follows(m);
        const own = `at:space/${m.did}/${PRIVATE_SPACE}/self`;
        for (const collection of stays) await written(m.did, collection, own);
        expect(await cleaned(m)).toEqual({ left: stays.length });
        expect(await held(m.did, own)).toEqual(stays.map((collection) => `${collection}/${KEY}`).sort());
      },
      SLOW,
    );

    test.each([
      ["was accepted", (graph: Graph, me: Did, other: Did) => graph.answer(me, other, true)],
      ["was declined", (graph: Graph, me: Did, other: Did) => graph.answer(me, other, false)],
      [
        "ended",
        async (graph: Graph, me: Did, other: Did) => {
          expect(await graph.answer(me, other, true)).toMatchObject({ ok: true });
          return graph.end(me, other, "friend");
        },
      ],
    ] as const)(
      "in another person's inbox, where what says that a friendship %s goes all the same",
      async (_what, act) => {
        const m = await signedIn(SCOPE);
        const { did: other } = await newAccount();
        // The member's own records and what they leave in the inbox are on their server; the other person's are in memory.
        const w = world();
        w.localMembers.add(m.did).add(other);
        const graph = createGraph({
          ...w.ports,
          newKey: newRecordKey,
          foreign: createForeignSpaceWrites(m.pdsCall),
          own: createFencedRecords(m.pdsCall),
        });
        const inbox = inboxOf(other);
        w.spaces.set(`${inboxOf(m.did)} ${other} sh.unset.graph.friendRequest self`, {
          $type: "sh.unset.graph.friendRequest",
          subject: m.did,
          createdAt: AT,
          requestId: KEY,
        });
        expect(await act(graph, m.did, other)).toMatchObject({ ok: true });
        expect((await held(m.did, inbox)).filter((at) => at.startsWith(NOTICE)).length).toBeGreaterThan(0);
        await written(m.did, "com.example.note", inbox);
        expect(await cleaned(m)).toEqual({ left: 1 });
        expect(await held(m.did, inbox)).toEqual([expect.stringMatching(/^com\.example\.note\//)]);
      },
      SLOW,
    );

    test(
      "types we no longer have go with a sign-in from when we asked for them",
      async () => {
        const before = SCOPE.replaceAll(`&collection=${FOLLOW}`, (each) =>
          [each, ...[...RETIRED, BOOKMARK].map((collection) => `&collection=${collection}`)].join(""),
        );
        const m = await signedIn(before);
        const own = `at:space/${m.did}/${PRIVATE_SPACE}/self`;
        await follows(m);
        for (const collection of [...RETIRED, BOOKMARK]) await written(m.did, collection, own);
        expect(await cleaned(m)).toBe("ok");
        expect(await held(m.did, own)).toEqual([]);
      },
      SLOW,
    );

    test(
      "in the member's public repo",
      async () => {
        const m = await signedIn(SCOPE);
        await follows(m);
        for (const collection of ["sh.unset.gallery", CARD_COLLECTION]) await written(m.did, collection);
        expect(await cleaned(m)).toEqual({ left: 1 });
        const { data } = await agentOf(m.did).com.atproto.repo.describeRepo({ repo: m.did });
        expect(data.collections.filter((name) => name.startsWith("sh.unset."))).toEqual(["sh.unset.gallery"]);
        expect(await held(m.did, `at:space/${m.did}/${PRIVATE_SPACE}/self`)).toEqual([]);
      },
      SLOW,
    );

    test(
      "in another person's inbox, where ours go all the same",
      async () => {
        const m = await signedIn(SCOPE);
        const other = await follows(m);
        const inbox = inboxOf(other);
        const foreign = createForeignSpaceWrites(m.pdsCall);
        const about = { subject: other, createdAt: AT };
        await sent(() => foreign.put(m.did, inbox, REQUEST, "self", { $type: REQUEST, ...about }));
        const notice = { $type: NOTICE, ...about, kind: "follow-ended" };
        await sent(() => foreign.put(m.did, inbox, NOTICE, KEY, notice));
        const delivery = { $type: DELIVERY, ...about, kind: "follow-ended" };
        await sent(() => createPrivateRecords(m.pdsCall).put(m.did, DELIVERY, KEY, delivery));
        await written(m.did, "com.example.note", inbox);
        expect(await cleaned(m)).toEqual({ left: 1 });
        expect(await held(m.did, inbox)).toEqual([`com.example.note/${KEY}`]);
        expect(await held(m.did, `at:space/${m.did}/${PRIVATE_SPACE}/self`)).toEqual([]);
      },
      SLOW,
    );
  });

  test(
    "stops for a new sign-in when it lacks a permission today's asks for",
    async () => {
      const m = await signedIn(SCOPE.replaceAll("&collection=sh.unset.graph.mute", ""));
      await follows(m);
      const own = `at:space/${m.did}/${PRIVATE_SPACE}/self`;
      await written(m.did, "sh.unset.graph.mute", own);
      expect(await cleaned(m)).toBe("refused");
      expect(await held(m.did, own)).toContain(`sh.unset.graph.mute/${KEY}`);
    },
    SLOW,
  );

  // docs/decisions/0034: written only while its switch is on, by a sign-in that asks for these two as well.
  describe("friendship records of the kind that is switched off", () => {
    const PORTABLE = ["sh.unset.friendship.request", "sh.unset.friendship.response"];
    const stay = PORTABLE.map((collection) => `${collection}/${KEY}`);
    const coming: readonly string[] = COMING_SPACE_SCOPES;
    /** Of a sign-in from before it asked for them. */
    const BEFORE = SCOPE.split(" ")
      .filter((scope) => !coming.includes(scope))
      .join(" ");

    test(
      "do not stop it in the member's own spaces, and are left",
      async () => {
        const m = await signedIn(SCOPE);
        await follows(m);
        const own = `at:space/${m.did}/${PRIVATE_SPACE}/self`;
        for (const collection of PORTABLE) await written(m.did, collection, own);
        expect(await cleaned(m)).toEqual({ left: 2 });
        expect(await held(m.did, own)).toEqual(stay);
      },
      SLOW,
    );

    test.each<[string, string, string, "ok" | "refused" | { left: number }, readonly string[]]>([
      ["go with the permission for them", SCOPE, SCOPE, "ok", []],
      ["are left while no sign-in asks for it", BEFORE, BEFORE, { left: 1 }, stay],
      ["wait for a new sign-in once one asks for it", BEFORE, SCOPE, "refused", stay],
    ])(
      "in another's inbox %s",
      async (_what, scope, today, outcome, stays) => {
        expect(BEFORE).not.toBe(SCOPE);
        const m = await signedIn(scope);
        const inbox = inboxOf(await follows(m));
        for (const collection of PORTABLE) await written(m.did, collection, inbox);
        expect(await cleaned(m, today)).toEqual(outcome);
        expect(await held(m.did, inbox)).toEqual([...stays]);
      },
      SLOW,
    );
  });

  type Case = {
    own?: string;
    key?: (did: Did) => string;
    list?: "sh.unset.space.friends" | "sh.unset.space.followers" | "sh.unset.space.chosen";
    barred?: true;
    sends?: string;
  };
  test.each<[string, Case]>([
    ["only has a follower", { list: "sh.unset.space.followers" }],
    ["let in a follower who asked", { list: "sh.unset.space.followers", own: ANSWER, key: (did) => `follow:${did}` }],
    ["follows someone", { own: FOLLOW }],
    ["asked to follow someone", { own: FOLLOW, sends: REQUEST }],
    ["asked to be friends", { own: FRIEND, sends: "sh.unset.graph.friendRequest" }],
    ["has a friend", { own: FRIEND, list: "sh.unset.space.friends", sends: NOTICE }],
    ["chose someone", { list: "sh.unset.space.chosen" }],
    ["blocked someone", { own: BLOCK, barred: true }],
    ["muted someone", { own: MUTE }],
  ])(
    "a member who %s",
    async (_who, { own, key = (did) => did, list, barred, sends }) => {
      const m = await signedIn(SCOPE);
      const { did: other } = await newAccount();
      const lists = createMemberLists(m.pdsCall, silent);
      const about = { subject: other, createdAt: AT };
      if (own !== undefined) {
        const record = { $type: own, ...about };
        await sent(() => createPrivateRecords(m.pdsCall).put(m.did, own, key(other), record));
      }
      if (list !== undefined) await sent(() => lists.add(m.did, list, [other]));
      if (barred) {
        await sent(() => lists.ensure(m.did, INBOX));
        await sent(() => lists.bar(m.did, [other]));
      }
      const inbox = inboxOf(other);
      if (sends !== undefined) {
        const record = { $type: sends, ...about, kind: "friend-accepted", requestId: KEY };
        await sent(() => createForeignSpaceWrites(m.pdsCall).put(m.did, inbox, sends, "self", record));
      }
      expect(await cleaned(m)).toBe("ok");
      expect(await left({ m, others: [other] })).toEqual([]);
    },
    60_000,
  );

  test(
    "a notice still under way is refused once the grant is revoked, and lands before that",
    async () => {
      for (const revokedFirst of [true, false]) {
        const m = await signedIn(SCOPE);
        const { did: other } = await newAccount();
        const inbox = inboxOf(other);
        const follow = { $type: FOLLOW, subject: other, createdAt: AT };
        await sent(() => createPrivateRecords(m.pdsCall).put(m.did, FOLLOW, other, follow));
        const late = m.hold("putRecord");
        const notice = { $type: NOTICE, subject: other, kind: "follow-ended", createdAt: AT };
        const writing = createForeignSpaceWrites(m.pdsCall).put(m.did, inbox, NOTICE, KEY, notice);
        await late.sent;
        expect(await cleaned(m)).toBe("ok");
        if (revokedFirst) await m.revoke();
        late.deliver();
        await writing;
        expect(m.statuses[0]).toBe(revokedFirst ? 401 : 200);
        expect(await held(m.did, inbox)).toEqual(revokedFirst ? [] : [`${NOTICE}/${KEY}`]);
      }
    },
    SLOW,
  );

  test(
    "a sign-in cannot ask whose inboxes it wrote to, so a notice to someone nobody names any more stays",
    async () => {
      const m = await signedIn(SCOPE);
      const { did: other } = await newAccount();
      const inbox = inboxOf(other);
      const notice = { $type: NOTICE, subject: other, kind: "follow-ended", createdAt: AT };
      await sent(() => createForeignSpaceWrites(m.pdsCall).put(m.did, inbox, NOTICE, KEY, notice));
      const path = `/xrpc/com.atproto.space.listSpaces?spaceType=${INBOX}`;
      const asked = await m.pdsCall(context(), m.did, (agent) => agent.fetchHandler(path, { method: "GET" }), {
        idempotent: true,
      });
      expect(asked.kind === "ok" ? asked.value.status : asked.kind).toBe(403);
      // The PDS knows: a sign-in with the whole account may ask.
      const whole = await agentOf(m.did).fetchHandler(path, { method: "GET" });
      expect(((await whole.json()) as { spaces: { space: string }[] }).spaces.map(({ space }) => space)).toEqual([
        inbox,
      ]);
      expect(await cleaned(m)).toBe("ok");
      expect(await held(m.did, inbox)).toEqual([`${NOTICE}/${KEY}`]);
    },
    SLOW,
  );
});
