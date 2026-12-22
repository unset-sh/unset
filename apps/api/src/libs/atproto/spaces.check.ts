// What Unset relies on atproto spaces for (docs/protocol/spaces.md), checked through the API's own adapters against a
// real PDS: the private space is the owner's alone, a member space admits its member list and drops whoever leaves it,
// the inbox takes a record from anyone signed in and lists who wrote, and a delete is gone for every reader.
// It runs as space-copy.check.ts does, in the API image on network `pds` once up.sh is done, or against any PDS with
// spaces and its PLC directory:
//   SPACES_PDS=http://localhost:2583 SPACES_PLC=http://localhost:2582 SPACES_HANDLE_DOMAIN=.test \
//     SPACES_ADMIN_PASSWORD=... bun test ./apps/api/src/libs/atproto/spaces.check.ts
// It fails, not skips, without the PDS.
import { expect, test } from "bun:test";
import { createForeignSpaceWrites, createMemberLists, createPrivateRecords } from "./pds/space-repo.ts";
import { newAccount as newTestAccount, pdsCall, PLC } from "./accounts.check.ts";
import { createSpaceReader } from "./space-reader.ts";
import { context, findSpace, xrpc } from "./pds/space-client.ts";
import type { Did } from "../../domains/identity/index.ts";

const NOTE = "sh.unset.test.note";
const newAccount = async (): Promise<Did> => (await newTestAccount()).did;

const own = createPrivateRecords(pdsCall);
const lists = createMemberLists(pdsCall, { warn: () => undefined });
const foreign = createForeignSpaceWrites(pdsCall);
/** A new reader each time: the reader holds a space credential for ten seconds, and a check must not ride on it. */
const reader = () => createSpaceReader({ pdsCall, fetch: (input, init) => fetch(input, init), plcUrl: PLC });
const note = (text: string) => ({ $type: NOTE, text, createdAt: new Date().toISOString() });

test("the private space answers its owner and no one else", async () => {
  const [owner, other] = [await newAccount(), await newAccount()];
  expect((await own.put(owner, NOTE, "a", note("mine"))).ok).toBe(true);
  expect(await own.get(owner, NOTE, "a")).toMatchObject({ ok: true, value: { value: { text: "mine" } } });
  const space = `at:space/${owner}/sh.unset.space.private/self`;
  const read = await reader().read(other, space, owner, NOTE, "a");
  expect(read.ok).toBe(false);
  expect(["forbidden", "not_found"]).toContain(read.ok ? "" : read.reason);
  expect((await own.remove(owner, NOTE, "a")).ok).toBe(true);
  expect(await own.get(owner, NOTE, "a")).toEqual({ ok: true, value: null });
}, 60_000);

test("the private space refuses a whole batch that deletes a record that is gone, or creates one that is there", async () => {
  const owner = await newAccount();
  expect((await own.put(owner, NOTE, "there", note("before"))).ok).toBe(true);
  const send = (writes: readonly object[]) =>
    pdsCall(
      context(),
      owner,
      async (agent) =>
        xrpc(agent, "com.atproto.space.applyWrites", {
          body: { space: await findSpace(agent, owner), repo: owner, writes },
        }),
      { idempotent: false },
    );
  const write = (op: string, rkey: string, text?: string) => ({
    $type: `com.atproto.space.applyWrites#${op}`,
    collection: NOTE,
    rkey,
    ...(text === undefined ? {} : { value: note(text) }),
  });
  for (const [refused, error] of [
    [write("delete", "gone"), "RecordNotFound"],
    [write("create", "there", "again"), "RecordAlreadyExists"],
  ] as const)
    expect(await send([write("update", "there", "after"), refused])).toMatchObject({
      kind: "rejected",
      xrpcError: error,
    });
  expect(await own.get(owner, NOTE, "there")).toMatchObject({ ok: true, value: { value: { text: "before" } } });
}, 60_000);

test("a member space admits its members, and someone removed reads nothing more", async () => {
  const [owner, friend, stranger] = [await newAccount(), await newAccount(), await newAccount()];
  const made = await lists.ensure(owner, "sh.unset.space.friends");
  expect(made.ok).toBe(true);
  const space = made.ok ? made.value : "";
  expect((await foreign.put(owner, space, NOTE, "a", note("for friends"))).ok).toBe(true);
  expect((await lists.add(owner, "sh.unset.space.friends", [friend])).ok).toBe(true);
  expect(await lists.list(owner, "sh.unset.space.friends")).toMatchObject({ ok: true, value: [friend] });

  expect(await reader().read(friend, space, owner, NOTE, "a")).toMatchObject({
    ok: true,
    value: { text: "for friends" },
  });
  expect((await reader().read(stranger, space, owner, NOTE, "a")).ok).toBe(false);

  expect((await lists.remove(owner, "sh.unset.space.friends", [friend])).ok).toBe(true);
  const after = await reader().read(friend, space, owner, NOTE, "a");
  expect(after.ok).toBe(false);
  expect(after.ok ? "" : after.reason).toBe("forbidden");
}, 60_000);

test("the inbox takes a record from anyone, lists its writers to the owner only, and a delete is gone", async () => {
  const [owner, writer, stranger] = [await newAccount(), await newAccount(), await newAccount()];
  const made = await lists.ensure(owner, "sh.unset.space.inbox");
  expect(made.ok).toBe(true);
  const space = made.ok ? made.value : "";
  expect(await reader().discoverInbox(owner)).toEqual({ ok: true, space });

  expect((await foreign.put(writer, space, NOTE, "hello", note("a request"))).ok).toBe(true);
  expect(await reader().writers(owner, space, 100)).toMatchObject({ ok: true, repos: [writer] });
  expect(await reader().read(owner, space, writer, NOTE, "hello")).toMatchObject({
    ok: true,
    value: { text: "a request" },
  });
  expect((await reader().writers(stranger, space, 100)).ok).toBe(false);
  expect((await reader().read(stranger, space, writer, NOTE, "hello")).ok).toBe(false);

  expect((await foreign.remove(writer, space, NOTE, "hello")).ok).toBe(true);
  expect(await reader().list(owner, space, writer, NOTE)).toEqual({ ok: true, records: [] });
  const gone = await reader().read(owner, space, writer, NOTE, "hello");
  expect(gone.ok ? "" : gone.reason).toBe("not_found");
}, 60_000);
