// The conversation service on stand-in rooms: what it asks the homeserver to make, and what it lets through before
// both people have joined (private chat design, fix 3).
import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import type { CryptoApi } from "matrix-js-sdk/lib/crypto-api/index.js";
import { ClientEvent, type MatrixClient, type MatrixEvent } from "matrix-js-sdk/lib/matrix.js";
import type { ConversationId, ConversationView } from "../core/conversations.ts";
import { createConversations, directRooms, toMessages, withDirect } from "./conversations.ts";

const ME = "@aaaaaaaaaaaaaaaaaaaaaaaa:unset.cc";
const THEM = "@bbbbbbbbbbbbbbbbbbbbbbbb:unset.cc";
const ROOM = "!room:unset.cc";

const event = (fields: {
  id: string;
  sender: string;
  type?: string;
  body?: string;
  failed?: boolean;
  plaintext?: boolean;
  status?: string;
}) =>
  ({
    status: fields.status ?? null,
    getId: () => fields.id,
    getSender: () => fields.sender,
    getTs: () => 1,
    isState: () => false,
    isRedacted: () => false,
    isDecryptionFailure: () => fields.failed === true,
    isEncrypted: () => fields.plaintext !== true,
    getType: () => fields.type ?? "m.room.message",
    getContent: () => ({ msgtype: "m.text", body: fields.body }),
  }) as unknown as MatrixEvent;

/** `trust`: how this member's browser holds the other person's identity. */
type Trust = "tofu" | "changed" | "verified" | "verified_changed";

function standIn(mine: "join" | "invite", other: "join" | "invite", trust: Trust = "tofu") {
  const sent: unknown[] = [];
  const created: unknown[] = [];
  const emitter = new EventEmitter();
  const state = (type: string) =>
    ({
      "m.room.join_rules": { getContent: () => ({ join_rule: "invite" }) },
      "m.room.encryption": { getContent: () => ({ algorithm: "m.megolm.v1.aes-sha2" }) },
    })[type];
  const room = {
    roomId: ROOM,
    getMyMembership: () => mine,
    getDMInviter: () => THEM,
    getMember: (id: string) => ({ membership: id === THEM ? other : mine }),
    currentState: { getStateEvents: state },
    getInvitedAndJoinedMemberCount: () => 2,
    getUnreadNotificationCount: () => 0,
    getLastActiveTimestamp: () => 0,
    loadMembersIfNeeded: () => Promise.resolve(true),
    getLiveTimeline: () => ({ getEvents: () => [event({ id: "$1", sender: THEM, body: "hello" })] }),
    oldState: { paginationToken: null },
    hasUserReadEvent: () => true,
  };
  const client = Object.assign(emitter, {
    getAccountData: () => undefined,
    getVisibleRooms: () => [room],
    getRoom: (id: string) => (id === ROOM ? room : null),
    createRoom: (body: unknown) => {
      created.push(body);
      setTimeout(() => emitter.emit(ClientEvent.Room, room), 0);
      return Promise.resolve({ room_id: ROOM });
    },
    setAccountData: () => Promise.resolve({}),
    sendTextMessage: (...args: unknown[]) => (sent.push(args), Promise.resolve({})),
  }) as unknown as MatrixClient;
  const pinned: string[] = [];
  const withdrawn: string[] = [];
  let now = trust;
  const crypto = {
    isEncryptionEnabledInRoom: () => Promise.resolve(true),
    getUserVerificationStatus: () =>
      Promise.resolve({
        needsUserApproval: (now === "changed" || now === "verified_changed") && pinned.length === 0,
        isCrossSigningVerified: () => now === "verified",
        wasCrossSigningVerified: () => now === "verified" || now === "verified_changed",
      }),
    pinCurrentUserIdentity: (userId: string) => (pinned.push(userId), Promise.resolve()),
    // matrix-sdk-crypto 0.19.1's withdraw_verification forgets the old verification and pins the new identity.
    withdrawVerificationRequirement: (userId: string) => (withdrawn.push(userId), (now = "tofu"), Promise.resolve()),
  } as unknown as CryptoApi;
  return { conversations: createConversations(client, crypto, ME, () => true), sent, created, pinned, withdrawn };
}

const viewOf = (conversations: ReturnType<typeof standIn>["conversations"]) =>
  new Promise<ConversationView | null>((resolve) => {
    const stop = conversations.watch(ROOM as ConversationId, (view) => {
      resolve(view);
      queueMicrotask(stop);
    });
  });

test("a request makes exactly the room the server takes, and sends nothing", async () => {
  const { conversations, created, sent } = standIn("join", "invite");
  expect(await conversations.start(THEM)).toBe(ROOM as ConversationId);
  expect(created).toEqual([{ preset: "trusted_private_chat", is_direct: true, invite: [THEM] }]);
  expect(sent).toEqual([]);
});

test("the inviter waits, with nothing to send, until the other person joins", async () => {
  const { conversations, sent } = standIn("join", "invite");
  expect((await viewOf(conversations))?.composer).toBe("waiting");
  expect(await conversations.send(ROOM as ConversationId, "hi")).toBe(false);
  expect(sent).toEqual([]);
});

test("the invitee sees accept or decline before any text", async () => {
  const { conversations } = standIn("invite", "join");
  const view = await viewOf(conversations);
  expect(view?.composer).toBe("request");
  expect(view?.messages).toEqual([]);
});

test("once both have joined, text goes", async () => {
  const { conversations, sent } = standIn("join", "join");
  const view = await viewOf(conversations);
  expect(view?.composer).toBe("on");
  expect(view?.messages).toEqual([{ id: "$1", mine: false, at: 1, delivery: "sent", kind: "text", text: "hello" }]);
  expect(await conversations.send(ROOM as ConversationId, "hi")).toBe(true);
  expect(sent).toEqual([[ROOM, "hi"]]);
});

test("the other person's changed key holds sending until the member accepts it", async () => {
  const { conversations, sent, pinned } = standIn("join", "join", "changed");
  expect((await viewOf(conversations))?.composer).toBe("key_changed");
  expect(await conversations.send(ROOM as ConversationId, "hi")).toBe(false);
  expect(sent).toEqual([]);
  expect(await conversations.acceptKey(ROOM as ConversationId)).toBe(true);
  expect(pinned).toEqual([THEM]);
  expect((await viewOf(conversations))?.composer).toBe("on");
  expect(await conversations.send(ROOM as ConversationId, "hi")).toBe(true);
  // Nothing to accept once it is: the press pins only a key that changed.
  expect(await conversations.acceptKey(ROOM as ConversationId)).toBe(false);
});

test("a verified person is marked in the list and the view", async () => {
  const { conversations } = standIn("join", "join", "verified");
  const view = await viewOf(conversations);
  expect([view?.composer, view?.conversation.verified]).toEqual(["on", true]);
  const list = await new Promise<readonly { verified: boolean }[]>((resolve) => {
    const stop = conversations.watchList((next) => {
      resolve(next);
      queueMicrotask(stop);
    });
  });
  expect(list.map((c) => c.verified)).toEqual([true]);
});

test("a verified person's changed identity holds sending until the member withdraws the verification", async () => {
  const { conversations, sent, pinned, withdrawn } = standIn("join", "join", "verified_changed");
  const id = ROOM as ConversationId;
  expect((await viewOf(conversations))?.composer).toBe("verified_changed");
  expect(await conversations.send(id, "hi")).toBe(false);
  // The softer press does nothing here, and verifying cannot start: the SDK would not encrypt to them.
  expect(await conversations.acceptKey(id)).toBe(false);
  expect(await conversations.verify(id)).toBe(false);
  expect([sent, pinned]).toEqual([[], []]);
  expect(await conversations.withdrawVerification(id)).toBe(true);
  expect(withdrawn).toEqual([THEM]);
  // The press accepts the new identity, unverified: sending goes, and there is nothing left to withdraw.
  const after = await viewOf(conversations);
  expect([after?.composer, after?.conversation.verified]).toEqual(["on", false]);
  expect(await conversations.withdrawVerification(id)).toBe(false);
});

test("a message this browser cannot decrypt is shown as unreadable, other events not at all", () => {
  const events = [event({ id: "$1", sender: ME, failed: true }), event({ id: "$2", sender: THEM, type: "m.reaction" })];
  expect(toMessages(events, ME)).toEqual([{ id: "$1", mine: true, at: 1, delivery: "sent", kind: "unreadable" }]);
});

test("a plaintext message the homeserver serves is not shown, under any sender", () => {
  const events = [
    event({ id: "$1", sender: THEM, body: "in the clear", plaintext: true }),
    event({ id: "$2", sender: ME, body: "in the clear", plaintext: true }),
    event({ id: "$3", sender: THEM, body: "sealed" }),
  ];
  expect(toMessages(events, ME)).toEqual([
    { id: "$3", mine: false, at: 1, delivery: "sent", kind: "text", text: "sealed" },
  ]);
});

test("this member's own local echo shows with its delivery before it is encrypted; nobody else's does", () => {
  const events = [
    event({ id: "~1", sender: ME, body: "going", plaintext: true, status: "sending" }),
    event({ id: "~2", sender: ME, body: "stuck", plaintext: true, status: "not_sent" }),
    event({ id: "~3", sender: ME, body: "gone", plaintext: true, status: "cancelled" }),
    event({ id: "~4", sender: THEM, body: "forged", plaintext: true, status: "sending" }),
  ];
  expect(toMessages(events, ME)).toEqual([
    { id: "~1", mine: true, at: 1, delivery: "sending", kind: "text", text: "going" },
    { id: "~2", mine: true, at: 1, delivery: "failed", kind: "text", text: "stuck" },
  ]);
});

test("m.direct records a room for one person only", () => {
  expect(directRooms({ [THEM]: [ROOM, 7], bad: "x" })).toEqual(new Map([[ROOM, THEM]]));
  expect(withDirect({ "@c:unset.cc": [ROOM, "!other"] }, ROOM, THEM)).toEqual({
    "@c:unset.cc": ["!other"],
    [THEM]: [ROOM],
  });
});
