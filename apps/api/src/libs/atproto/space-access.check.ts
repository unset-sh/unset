// What a real PDS answers about who may read a space of a member that another app made or changed, and what unset does
// then (docs/protocol/spaces.md). The other app is an OAuth client of its own, with the narrowest right to do it.
// It runs as space-grant.check.ts does (`bun run check:fence`), and fails, not skips, without the PDS.
import { expect, test } from "bun:test";
import { buildAtprotoLoopbackClientMetadata, OAuthClient } from "@atproto/oauth-client";
import { AUDIENCE_SPACES } from "../../shared/records/audience.ts";
import { type CardPlace, type CardWrite, documentCommit } from "../../shared/documents/page-commit.ts";
import type { Did } from "../../shared/identity/index.ts";
import { identity, newAccount, pdsCall, type TestAccount } from "./accounts.check.ts";
import { agree, issuer, toPds } from "./browser-sign-in.check.ts";
import type { Logger } from "../../shared/log/index.ts";
import { didDocument } from "./identity.fake.ts";
import { runtimeImplementation } from "./oauth/oauth-client.ts";
import { PLUGIN_SPACE, PRIVATE_SPACE, SCOPE } from "./oauth/scopes.ts";
import { createPdsCall } from "./pds/pds-call.ts";
import { createPluginSpaces } from "./pds/plugin-spaces.ts";
import {
  createForeignSpaceWrites,
  createMemberLists,
  createMemberRecordsCleanup,
  createSpaceCardRepo,
  createSpaceCheck,
  type SpaceType,
} from "./pds/space-repo.ts";
import { createSpaceReader } from "./space-reader.ts";

const REDIRECT = "http://127.0.0.1:8080/auth/callback";
const OPEN = { $type: "com.atproto.memberspace.policy", publicRead: true };

/** An app `account` agreed to give `scope`, and what it may do from then on. */
async function appWith(account: TestAccount, scope: string) {
  const memory = () => {
    const map = new Map<string, unknown>();
    return {
      get: (key: string) => Promise.resolve(map.get(key)),
      set: (key: string, value: unknown) => Promise.resolve(void map.set(key, value)),
      del: (key: string) => Promise.resolve(void map.delete(key)),
    } as never;
  };
  const { did, handle } = account;
  const client = new OAuthClient({
    responseMode: "query",
    clientMetadata: buildAtprotoLoopbackClientMetadata({ scope, redirect_uris: [REDIRECT] }),
    stateStore: memory(),
    sessionStore: memory(),
    runtimeImplementation: runtimeImplementation(async (_name, work) => work()),
    fetch: Object.assign(toPds, { preconnect: () => undefined }),
    identityResolver: {
      resolve: () => Promise.resolve({ did, handle, didDoc: didDocument(did, issuer, [handle]) } as never),
    },
    allowHttp: false,
  });
  const { session } = await client.callback(await agree(account, await client.authorize(did, { scope })));
  const post = (method: string, input: Readonly<Record<string, unknown>>) =>
    session.fetchHandler(`/xrpc/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
  return { session, post, revoke: () => client.revoke(did) };
}
const reader = createSpaceReader({ pdsCall, fetch: (input, init) => fetch(input, init), identity });
const CARD = "sh.unset.card";
const RKEY = "3jzfcijpj2z2a";
const card = { $type: CARD, content: { $type: "sh.unset.md.defs#document", text: "Mine" } };
const SHARED: readonly SpaceType[] = Object.values(AUDIENCE_SPACES);
const at = (did: Did, type: string) => `at:space/${did}/${type}/self`;

/** unset as the member signed in to it, and what it told them. */
async function unsetFor(account: TestAccount, scope = SCOPE) {
  const { session } = await appWith(account, scope);
  const told: string[] = [];
  const { pdsCall: own } = createPdsCall({
    client: {
      restore: () =>
        Promise.resolve({ fetchHandler: (path, init) => session.fetchHandler(path as `/${string}`, init) }),
    },
    attempt: (use) => use(),
    forgetGrant: () => Promise.resolve(),
    tokenSetRemains: () => Promise.resolve(true),
    log: { warn: () => undefined } as unknown as Logger,
    spaceOpen: (_did, type, state) => Promise.resolve(void told.push(`${type} ${state}`)),
  });
  const limited = (_did: Did, type: SpaceType) => Promise.resolve(void told.push(`${type} limited`));
  const save = async (type: SpaceType) => {
    const repo = createSpaceCardRepo(own, type);
    const head = await repo.latestCommit(account.did);
    if (!head.ok) throw new Error(head.failure);
    const write = { op: "create", collection: CARD, rkey: RKEY, record: card } as const;
    return repo.applyWrites(account.did, [write], head.cid);
  };
  const rules = async (type: SpaceType) => {
    const params = new URLSearchParams({ space: at(account.did, type) }).toString();
    const answer = await session.fetchHandler(`/xrpc/com.atproto.space.getSpace?${params}`, {});
    return ((await answer.json()) as { policy: { $type: string; publicRead?: boolean; allowedApps?: string[] } })
      .policy;
  };
  return { told, save, rules, own, session, check: () => createSpaceCheck(own, limited)(account.did) };
}

/** Whether someone nobody let in reads the card saved in `type`. */
const strangerReads = async (owner: Did, type: SpaceType) => {
  const read = await reader.read((await newAccount()).did, at(owner, type), owner, CARD, RKEY);
  return read.ok;
};
const narrow = (type: string, manage: "create" | "update") =>
  `atproto space:${type}?collection=sh.unset.fence&action=create&manage=${manage}`;

test.each(SHARED)(
  "%s made open by another app is closed before a card is saved there",
  async (type) => {
    const owner = await newAccount();
    const other = await appWith(owner, narrow(type, "create"));
    expect(
      (await other.post("com.atproto.space.createSpace", { spaceType: type, skey: "self", policy: OPEN })).ok,
    ).toBe(true);
    await other.revoke();
    const unset = await unsetFor(owner);
    expect((await unset.save(type)).ok).toBe(true);
    expect(await unset.rules(type)).toMatchObject({ $type: OPEN.$type, publicRead: false });
    expect(await strangerReads(owner.did, type)).toBe(false);
    expect(unset.told).toEqual([`${type} open`, `${type} closed`]);
  },
  60_000,
);

test.each(SHARED)(
  "%s opened after unset made it is closed by the daily look, without a save",
  async (type) => {
    const owner = await newAccount();
    const unset = await unsetFor(owner);
    expect((await unset.save(type)).ok).toBe(true);
    const other = await appWith(owner, narrow(type, "update"));
    expect((await other.post("com.atproto.space.updateSpace", { space: at(owner.did, type), policy: OPEN })).ok).toBe(
      true,
    );
    expect(await strangerReads(owner.did, type)).toBe(true);
    expect(await unset.check()).toBe(true);
    expect(await strangerReads(owner.did, type)).toBe(false);
    expect(unset.told).toEqual([`${type} open`, `${type} closed`]);
  },
  60_000,
);

// The grant unset asks for lets it make the private space, not change it (sh.unset.authSpaces).
test("a private space made open by another app takes nothing, and the member is told", async () => {
  const owner = await newAccount();
  const other = await appWith(owner, narrow(PRIVATE_SPACE, "create"));
  const made = { spaceType: PRIVATE_SPACE, skey: "self", policy: OPEN };
  expect((await other.post("com.atproto.space.createSpace", made)).ok).toBe(true);
  const unset = await unsetFor(owner);
  expect(await unset.save(PRIVATE_SPACE)).toEqual({ ok: false, failure: "failed" });
  expect(await strangerReads(owner.did, PRIVATE_SPACE)).toBe(false);
  expect(await unset.rules(PRIVATE_SPACE)).toMatchObject(OPEN);
  expect(unset.told).toEqual([`${PRIVATE_SPACE} open`]);
}, 60_000);

test("what is in an opened private space can be deleted there, and the account erased", async () => {
  const owner = await newAccount();
  const unset = await unsetFor(owner);
  const repo = createSpaceCardRepo(unset.own, PRIVATE_SPACE);
  const now = "2026-12-01T00:00:00.000Z";
  const commit = async (cards: readonly CardWrite[], places: readonly CardPlace[] = []) => {
    const head = await repo.latestCommit(owner.did);
    const page = await repo.loadPage(owner.did);
    if (!head.ok || !page.ok) throw new Error("the space could not be read");
    const built = documentCommit({ did: owner.did, existingPage: page.value, cards, places, now });
    if (!built.ok) throw new Error(built.code);
    return repo.applyWrites(owner.did, built.writes, head.cid);
  };
  const cardsThere = async () => {
    const listed = await repo.listRecords(owner.did, CARD);
    return listed.ok ? listed.records.map(({ rkey }) => rkey).toSorted() : listed.failure;
  };
  const [one, two, three, four] = ["3jzfcijpj2z2a", "3jzfcijpj2z2b", "3jzfcijpj2z2c", "3jzfcijpj2z2d"] as const;
  const all = [one, two, three, four];
  const made = await commit(
    all.map((rkey) => ({ op: "create", rkey, record: card })),
    all.map((rkey) => ({ rkey })),
  );
  expect(made.ok).toBe(true);
  const other = await appWith(owner, narrow(PRIVATE_SPACE, "update"));
  const space = at(owner.did, PRIVATE_SPACE);
  expect((await other.post("com.atproto.space.updateSpace", { space, policy: OPEN })).ok).toBe(true);

  expect(await commit([{ op: "update", rkey: one, record: card }])).toEqual({ ok: false, failure: "failed" });
  expect((await commit([{ op: "delete", rkey: one }])).ok).toBe(true);
  expect(await cardsThere()).toEqual([two, three, four]);
  expect(
    (
      await commit([
        { op: "delete", rkey: two },
        { op: "delete", rkey: three },
      ])
    ).ok,
  ).toBe(true);
  expect(await cardsThere()).toEqual([four]);
  expect(await unset.rules(PRIVATE_SPACE)).toMatchObject(OPEN);
  expect(await createMemberRecordsCleanup(unset.own)(owner.did)).toBe("ok");
  expect(await cardsThere()).toEqual([]);
  expect(await repo.loadPage(owner.did)).toEqual({ ok: true, value: null });
}, 60_000);

test("a plugin's space that another app made or opened takes no value, and what is in it can be deleted", async () => {
  const owner = await newAccount();
  const unset = await unsetFor(owner);
  const plugins = createPluginSpaces(unset.own);
  const VALUE = "sh.unset.plugin.value";
  const [MADE, OPENED] = ["feed:did:web:example.com", "notes:did:web:example.com"] as const;
  const spaceOf = (key: string) => `at:space/${owner.did}/${PLUGIN_SPACE}/${key}`;
  const put = (rkey: string) => ({ op: "put", rkey, value: { n: 1 }, held: false }) as const;
  const strangerSees = async (key: string, rkey: string) =>
    (await reader.read((await newAccount()).did, spaceOf(key), owner.did, VALUE, rkey)).ok;
  const store = async (key: string, rkey: string) =>
    plugins.change(owner.did, key, (await plugins.open(owner.did, key)).fence, [put(rkey)]);

  expect(await store(OPENED, "k.a")).toBe("made");
  expect(unset.told).toEqual([]);
  expect(await strangerSees(OPENED, "k.a")).toBe(false);
  const grant = (manage: string) =>
    `atproto space:${PLUGIN_SPACE}?skey=*&collection=sh.unset.fence&action=create&manage=${manage}`;
  const other = await appWith(owner, `${grant("create")}&manage=update`);
  expect((await other.post("com.atproto.space.updateSpace", { space: spaceOf(OPENED), policy: OPEN })).ok).toBe(true);
  const made = { spaceType: PLUGIN_SPACE, skey: MADE, policy: OPEN };
  expect((await other.post("com.atproto.space.createSpace", made)).ok).toBe(true);
  // It is open: whoever asks reads what was there.
  expect(await strangerSees(OPENED, "k.a")).toBe(true);

  for (const key of [OPENED, MADE]) {
    await expect(store(key, "k.late")).rejects.toThrow("plugin space: rejected");
    expect((await plugins.read(owner.did, key))?.values.has("k.late")).toBe(false);
  }
  expect(unset.told).toEqual([`${PLUGIN_SPACE} open`, `${PLUGIN_SPACE} open`]);
  // The daily look tells of the one with something in it.
  expect(await unset.check()).toBe(true);
  expect(unset.told).toHaveLength(3);

  const { fence } = await plugins.open(owner.did, OPENED);
  expect(await plugins.change(owner.did, OPENED, fence, [{ op: "delete", rkey: "k.a" }])).toBe("made");
  expect((await plugins.read(owner.did, OPENED))?.values.size).toBe(0);
  expect(await unset.check()).toBe(true);
  expect(unset.told).toHaveLength(3);
}, 60_000);

test("a private space is closed too by a grant that may change it", async () => {
  const owner = await newAccount();
  const other = await appWith(owner, narrow(PRIVATE_SPACE, "create"));
  const made = { spaceType: PRIVATE_SPACE, skey: "self", policy: OPEN };
  expect((await other.post("com.atproto.space.createSpace", made)).ok).toBe(true);
  const unset = await unsetFor(owner, `${SCOPE} space:${PRIVATE_SPACE}?collection=sh.unset.fence&manage=update`);
  expect((await unset.save(PRIVATE_SPACE)).ok).toBe(true);
  expect(await unset.rules(PRIVATE_SPACE)).toEqual({ $type: "com.atproto.personalspace.policy" });
  expect(await strangerReads(owner.did, PRIVATE_SPACE)).toBe(false);
  expect(unset.told).toEqual([`${PRIVATE_SPACE} open`, `${PRIVATE_SPACE} closed`]);
}, 60_000);

test("spaces unset made itself are left as they are, and nobody is told anything", async () => {
  const owner = await newAccount();
  const unset = await unsetFor(owner);
  for (const type of [PRIVATE_SPACE, ...SHARED] as const) expect((await unset.save(type)).ok).toBe(true);
  expect(await unset.check()).toBe(true);
  expect(unset.told).toEqual([]);
}, 60_000);

const FRIENDS = AUDIENCE_SPACES.friends;
const INBOX = "sh.unset.space.inbox";

test("who is on a list still reads what is there after unset closed the space, and nobody else does", async () => {
  const owner = await newAccount();
  const friend = await newAccount();
  const unset = await unsetFor(owner);
  expect((await unset.save(FRIENDS)).ok).toBe(true);
  expect((await createMemberLists(unset.own, { warn: () => undefined }).add(owner.did, FRIENDS, [friend.did])).ok).toBe(
    true,
  );
  const other = await appWith(owner, narrow(FRIENDS, "update"));
  const space = at(owner.did, FRIENDS);
  expect((await other.post("com.atproto.space.updateSpace", { space, policy: OPEN })).ok).toBe(true);
  expect(await unset.check()).toBe(true);
  expect(await unset.rules(FRIENDS)).toMatchObject({ publicRead: false });
  expect((await reader.read(friend.did, space, owner.did, CARD, RKEY)).ok).toBe(true);
  expect(await strangerReads(owner.did, FRIENDS)).toBe(false);
}, 60_000);

test("a limit another app set stays, also as unset closes the space, and the member is told of it", async () => {
  const owner = await newAccount();
  const unset = await unsetFor(owner);
  expect((await unset.save(FRIENDS)).ok).toBe(true);
  const other = await appWith(owner, narrow(FRIENDS, "update"));
  const allowedApps = ["https://other.example/client-metadata.json"];
  const policy = { ...OPEN, allowedApps };
  expect((await other.post("com.atproto.space.updateSpace", { space: at(owner.did, FRIENDS), policy })).ok).toBe(true);
  expect(await unset.check()).toBe(true);
  expect(await unset.rules(FRIENDS)).toMatchObject({ publicRead: false, allowedApps });
  expect(unset.told).toEqual([`${FRIENDS} open`, `${FRIENDS} closed`, `${FRIENDS} limited`]);
  // Unset proves to no space host which app it is, so it reads there no more, not even for the member themselves.
  expect((await reader.read(owner.did, at(owner.did, FRIENDS), owner.did, CARD, RKEY)).ok).toBe(false);
}, 60_000);

test("a second open space with something of the member's is told of and left as it is", async () => {
  const owner = await newAccount();
  const unset = await unsetFor(owner);
  expect((await unset.save(FRIENDS)).ok).toBe(true);
  const grant = `atproto space:${FRIENDS}?skey=*&collection=${CARD}&action=create&manage=create`;
  const other = await appWith(owner, grant);
  const space = `at:space/${owner.did}/${FRIENDS}/other`;
  const made = { spaceType: FRIENDS, skey: "other", policy: OPEN };
  expect((await other.post("com.atproto.space.createSpace", made)).ok).toBe(true);
  expect(await unset.check()).toBe(true);
  // Empty, it is nobody's concern.
  expect(unset.told).toEqual([]);
  const record = { space, repo: owner.did, collection: CARD, rkey: RKEY, record: card };
  expect((await other.post("com.atproto.space.createRecord", record)).ok).toBe(true);
  expect(await unset.check()).toBe(true);
  expect(unset.told).toEqual([`${FRIENDS} open`]);
}, 60_000);

// What docs/protocol/spaces.md says a sender can't know.
test("a sender's grant writes to somebody's inbox and can't ask who may read it", async () => {
  const owner = await newAccount();
  const inbox = at(owner.did, INBOX);
  const other = await appWith(owner, narrow(INBOX, "create"));
  const made = { spaceType: INBOX, skey: "self", policy: { ...OPEN, publicWrite: true } };
  expect((await other.post("com.atproto.space.createSpace", made)).ok).toBe(true);
  const sender = await newAccount();
  const unset = await unsetFor(sender);
  const ask = async (method: string) => {
    const path = `/xrpc/com.atproto.space.${method}?${new URLSearchParams({ space: inbox }).toString()}` as const;
    const answer = await unset.session.fetchHandler(path, {});
    return ((await answer.json()) as { error?: string }).error;
  };
  expect(await ask("getSpace")).toMatch(/NotAuthorized|ScopeMissing/);
  expect(await ask("getDelegationToken")).toMatch(/ScopeMissing/);
  const notice = { $type: "sh.unset.graph.friendRequest", createdAt: new Date().toISOString() };
  const sent = await createForeignSpaceWrites(unset.own).put(sender.did, inbox, notice.$type, "self", notice);
  expect(sent.ok).toBe(true);
  // The recipient's own look closes it.
  const theirs = await unsetFor(owner);
  expect(await theirs.check()).toBe(true);
  expect(await theirs.rules(INBOX)).toMatchObject({ publicRead: false, publicWrite: true });
}, 60_000);
