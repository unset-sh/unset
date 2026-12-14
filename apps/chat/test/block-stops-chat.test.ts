// Ending a friendship leaves an open conversation as it is, and a block through the API's own chat step stops it both
// ways (Alex, 2026-12-14): black-box against Synapse from the root compose.yaml's `chat` profile, with SYNAPSE_URL. The
// block goes through apps/api's createChatBlocks and chat-server adapter, as the graph's block does; unfriending has no
// chat step at all. Fails, never skips, without Synapse. Not part of `bun run check`.
import { describe, expect, test } from "bun:test";
import { createChatServer, createTicketSigner } from "../../api/src/adapters/chat-server/index.ts";
import { createChatBlocks, type Localpart } from "../../api/src/domains/chat/account.ts";
import { type Did, parseDid } from "../../api/src/domains/identity/index.ts";
import { API_KEY, matrix, signIn } from "../../chat-server-policy/test/ticket.ts";

const SYNAPSE = process.env.SYNAPSE_URL ?? "";
if (SYNAPSE === "") throw new Error("block-stops-chat.test.ts needs Synapse: set SYNAPSE_URL (root compose.yaml)");

type Member = Awaited<ReturnType<typeof signIn>> & { readonly did: Did };

// What matrix-js-sdk's Rust crypto puts in a Megolm event; the values are fake.
const MEGOLM = {
  algorithm: "m.megolm.v1.aes-sha2",
  ciphertext: "AwgAEnB5bGlrZSBjaXBoZXJ0ZXh0",
  session_id: "c2Vzc2lvbi1pZC1vZi10aGlydHktdHdvLWJ5dGVzLTA",
};

const api = createChatServer({ origin: SYNAPSE, fetch, sign: createTicketSigner(API_KEY) });
const members = new Map<Did, Localpart>();
const blocks = createChatBlocks(
  {
    find: (did) =>
      Promise.resolve(members.has(did) ? { localpart: members.get(did) as Localpart, state: "ready" as const } : null),
  },
  api,
);

async function member(letter: string): Promise<Member> {
  const signed = await signIn(SYNAPSE);
  const did = parseDid(`did:plc:${letter.repeat(24)}`) as Did;
  members.set(did, signed.localpart as Localpart);
  return { ...signed, did };
}

let txn = 0;
const call = (who: Member, method: string, path: string, body?: unknown) =>
  matrix(SYNAPSE, method, path, body, who.token);
const send = (who: Member, room: string) =>
  call(who, "PUT", `/rooms/${encodeURIComponent(room)}/send/m.room.encrypted/b${++txn}`, MEGOLM);
async function invite(from: Member, to: Member): Promise<string> {
  const created = await call(from, "POST", "/createRoom", {
    preset: "trusted_private_chat",
    is_direct: true,
    invite: [to.userId],
  });
  expect(created.status).toBe(200);
  expect(created.body.room_id).toBeString();
  return created.body.room_id as string;
}
async function joinedRooms(who: Member): Promise<string[]> {
  const read = await call(who, "GET", "/joined_rooms");
  expect(read.status).toBe(200);
  return read.body.joined_rooms as string[];
}
async function invites(who: Member): Promise<string[]> {
  const read = await call(who, "GET", "/sync");
  expect(read.status).toBe(200);
  return Object.keys((read.body.rooms as { invite?: object } | undefined)?.invite ?? {});
}

async function joined(who: Member, room: string): Promise<boolean> {
  for (let i = 0; i < 50; i++) {
    if ((await joinedRooms(who)).includes(room)) return true;
    await Bun.sleep(100);
  }
  return false;
}

describe("friends who already share a conversation", () => {
  test("keep it once the friendship ends, and a block stops it, new requests and the friend grant", async () => {
    const [a, b] = await Promise.all([member("a"), member("b")]);
    expect(await api.befriend(a.localpart as Localpart, b.localpart as Localpart)).toBe(true);
    const shared = await invite(a, b);
    expect(await joined(b, shared)).toBe(true);

    // The API's unfriend (domains/graph friendships.ts endFriend) has no chat step, so ending the friendship sends
    // nothing here: the conversation goes on both ways.
    for (const from of [a, b]) expect((await send(from, shared)).status).toBe(200);

    expect(await api.befriend(a.localpart as Localpart, b.localpart as Localpart)).toBe(true);
    expect(await blocks.keep(b.did, a.did, true)).toBe(true);

    for (const from of [a, b]) expect((await send(from, shared)).body.errcode).toBe("M_FORBIDDEN");
    const granted = await invite(a, b);
    const plain = await invite(a, b);
    await Bun.sleep(1000);
    const rooms = await joinedRooms(b);
    expect(rooms).not.toContain(granted);
    expect(rooms).not.toContain(plain);
    const pending = await invites(b);
    expect(pending).not.toContain(granted);
    expect(pending).not.toContain(plain);
  });
});
