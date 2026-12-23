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
import type { Logger } from "../../shared/log/index.ts";
import { newAccount, type TestAccount } from "./accounts.check.ts";
import { agree, issuer, toPds } from "./browser-sign-in.check.ts";
import { didDocument } from "./identity.fake.ts";
import { createOAuthClient, runtimeImplementation, type SavedSession, type SavedState } from "./oauth/oauth-client.ts";
import { PRIVATE_SPACE, SCOPE } from "./oauth/scopes.ts";
import { createWebpUpload } from "./pds/blob-upload.ts";
import { createCardRepo } from "./pds/card-repo.ts";
import { createPdsCall } from "./pds/pds-call.ts";
import { readPublicBlob, readPublicRecord } from "./pds/public-record.ts";
import { type PdsCall, saveRecord } from "./pds/repo-record.ts";
import { createMemberRecordsCleanup, createSpaceCardRepo } from "./pds/space-repo.ts";

const REDIRECT = "http://127.0.0.1:8080/auth/callback";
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

/** A member signed in with a grant for `scope`, and what the log heard. */
async function signedIn(scope: string) {
  let held: { reached: () => void; delivery: Promise<void> } | undefined;
  const statuses: number[] = [];
  /** The network under the OAuth client: it keeps the next batch, its token already on it, until `deliver`. */
  const network = async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (held === undefined || !url.includes("/xrpc/com.atproto.space.applyWrites")) return toPds(input, init);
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
  const answer = await agree(account, await client.authorize(did, { scope }));
  const { session } = await client.callback(answer);

  const { pdsCall } = createPdsCall({
    client,
    attempt: (use) => use(),
    endSessions: () => Promise.resolve(),
    tokenSetRemains: () => Promise.resolve(true),
    log,
  });
  let unfenced = 0;
  const space = (type: (typeof TYPES)[number]) =>
    createSpaceCardRepo(pdsCall, type, () => {
      unfenced += 1;
      return true;
    });
  return {
    did,
    pdsCall,
    granted: (await session.getTokenInfo(false)).scope,
    logged,
    statuses,
    space,
    unfenced: () => unfenced,
    cleanUp: () => createMemberRecordsCleanup(pdsCall)(did),
    revoke: () => client.revoke(did),
    hold() {
      const [reached, delivery] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      held = { reached: reached.resolve, delivery: delivery.promise };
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
    expect(granted.split(" ").sort()).toEqual(SCOPE.split(" ").sort());
    for (const type of TYPES) {
      expect(await firstCard(m.space(type), m.did)).toMatchObject({ ok: true });
      expect(await keysOf(m.space(type), m.did, FENCE_COLLECTION)).toHaveLength(2);
    }
    expect(m.unfenced()).toBe(0);
  }, 60_000);

  test("from before the fence still saves, without it, and each batch is counted", async () => {
    expect(BEFORE_FENCE).not.toContain(FENCE_COLLECTION);
    const m = await signedIn(BEFORE_FENCE);
    for (const type of TYPES) {
      expect(await firstCard(m.space(type), m.did)).toMatchObject({ ok: true });
      expect(await keysOf(m.space(type), m.did, FENCE_COLLECTION)).toEqual([]);
      expect(await keysOf(m.space(type), m.did, CARD_COLLECTION)).toEqual([KEY]);
    }
    expect(m.unfenced()).toBe(TYPES.length);
    expect(m.logged).not.toContain("pds.scope_missing");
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
