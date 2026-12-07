// The conversation service on stand-in rooms: what it asks the homeserver to make, and what it lets through before
// both people have joined (private chat design, fix 3).
import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import type { CryptoApi } from "matrix-js-sdk/lib/crypto-api/index.js";
import { ClientEvent, EventStatus, type MatrixClient, MatrixEvent } from "matrix-js-sdk/lib/matrix.js";
import { type ConversationId, type ConversationView, INTRO_MAX, MESSAGE_MAX } from "../core/conversations.ts";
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
  content?: Record<string, unknown>;
  redacted?: boolean;
  replyTo?: string;
}) =>
  ({
    status: fields.status ?? null,
    getId: () => fields.id,
    getSender: () => fields.sender,
    getTs: () => 1,
    isState: () => false,
    isRedacted: () => fields.redacted === true,
    localRedactionEvent: () => null,
    replyEventId: fields.replyTo,
    isDecryptionFailure: () => fields.failed === true,
    isEncrypted: () => fields.plaintext !== true,
    getType: () => fields.type ?? "m.room.message",
    getWireType: () => (fields.plaintext === true ? (fields.type ?? "m.room.message") : "m.room.encrypted"),
    getContent: () => fields.content ?? { msgtype: "m.text", body: fields.body },
  }) as unknown as MatrixEvent;

/** Whether the door deletes a file this member sent. */
let mediaDeletes = true;

/** `trust`: how this member's browser holds the other person's identity. */
type Trust = "tofu" | "changed" | "verified" | "verified_changed";

function standIn(
  mine: "join" | "invite",
  other: "join" | "invite",
  trust: Trust = "tofu",
  blocks = true,
  /** The newest events hold no message, and older ones are on the server. */
  empty = false,
  /** More events after the four messages. */
  extra: MatrixEvent[] = [],
) {
  const sent: unknown[] = [];
  const scrolled: string[] = [];
  const ignored: string[] = [];
  const left: string[] = [];
  const door: unknown[] = [];
  const created: unknown[] = [];
  const emitter = new EventEmitter();
  const state = (type: string) =>
    ({
      "m.room.join_rules": { getContent: () => ({ join_rule: "invite" }) },
      "m.room.encryption": { getContent: () => ({ algorithm: "m.megolm.v1.aes-sha2" }) },
    })[type];
  const room = {
    roomId: ROOM,
    myUserId: ME,
    getMyMembership: () => mine,
    getDMInviter: () => THEM,
    getMember: (id: string) => ({ membership: id === THEM ? other : mine }),
    currentState: { getStateEvents: state },
    getInvitedAndJoinedMemberCount: () => 2,
    getUnreadNotificationCount: () => 0,
    getLastActiveTimestamp: () => 0,
    loadMembersIfNeeded: () => Promise.resolve(true),
    getLiveTimeline: () => ({
      getEvents: () =>
        empty
          ? []
          : [
              event({ id: "$1", sender: THEM, body: "hello" }),
              event({ id: "$2", sender: ME, body: "hi" }),
              event({ id: "$3", sender: THEM, failed: true }),
              event({ id: "$4", sender: THEM, body: "the bad one" }),
              ...extra,
            ],
    }),
    oldState: { paginationToken: empty ? "older" : null },
    hasUserReadEvent: () => true,
    findEventById(id: string) {
      return room
        .getLiveTimeline()
        .getEvents()
        .find((e) => e.getId() === id);
    },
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
    sendMessage: (room: string, content: { body: string }) => (sent.push([room, content.body]), Promise.resolve({})),
    sendEvent: (...args: unknown[]) => (sent.push(args), Promise.resolve({})),
    redactEvent: (...args: unknown[]) => (sent.push(args), Promise.resolve({})),
    isUserIgnored: (id: string) => ignored.includes(id),
    leave: (id: string) => (left.push(id), Promise.resolve({})),
    kick: (id: string, user: string) => (left.push(`${id} ${user}`), Promise.resolve({})),
    scrollback: (r: { roomId: string }) => (scrolled.push(r.roomId), Promise.resolve(r)),
    decryptEventIfNeeded: () => Promise.resolve(),
    // The policy module's intro: one from the inviter, as the client maps and decrypts it.
    http: { authedRequest: () => Promise.resolve({ room_id: ROOM, sender: THEM }) },
    getEventMapper: () => () => event({ id: "$intro", sender: THEM, body: "about the flat" }),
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
  const safety = {
    deleteMedia: (mediaId: string) => (door.push(`delete ${mediaId}`), Promise.resolve(mediaDeletes)),
    // As apps/api does: the block lands in the member's ignored users, which sync brings.
    block: (chatId: string) => (door.push(`block ${chatId}`), blocks && ignored.push(chatId), Promise.resolve(blocks)),
    report: (chatId: string, report: unknown) => (door.push({ chatId, report }), Promise.resolve("reported" as const)),
  };
  const conversations = createConversations(client, crypto, ME, () => true, safety);
  return { conversations, sent, created, pinned, withdrawn, ignored, left, door, scrolled };
}

test("the history to download holds a joined conversation's messages and no request's", async () => {
  const joined = standIn("join", "join").conversations;
  expect(
    (await joined.history()).map((c) => [c.with, c.messages.map((m) => (m.kind === "text" ? m.text : m.kind))]),
  ).toEqual([[THEM, ["hello", "hi", "unreadable", "the bad one"]]]);
  expect(await standIn("invite", "join").conversations.history()).toEqual([]);
});

test("the history stops paging back once a page brings nothing new", async () => {
  const { conversations, scrolled } = standIn("join", "join", "tofu", true, true);
  expect(await conversations.history()).toEqual([{ with: THEM, messages: [] }]);
  expect(scrolled).toEqual([ROOM]);
});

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

test("a request's intro is its one message, cut to INTRO_MAX; a blank one sends nothing", async () => {
  const { conversations, sent } = standIn("join", "invite");
  expect(await conversations.start(THEM, "  ")).toBe(ROOM as ConversationId);
  expect(sent).toEqual([]);
  expect(await conversations.start(THEM, "x".repeat(INTRO_MAX + 1))).toBe(ROOM as ConversationId);
  expect(sent).toEqual([[ROOM, "x".repeat(INTRO_MAX)]]);
});

test("the inviter waits, with nothing to send, until the other person joins", async () => {
  const { conversations, sent } = standIn("join", "invite");
  expect((await viewOf(conversations))?.composer).toBe("waiting");
  expect(await conversations.send(ROOM as ConversationId, "hi")).toBe(false);
  expect(sent).toEqual([]);
});

test("the invitee sees accept or decline before any text but the request's intro", async () => {
  const { conversations } = standIn("invite", "join");
  const view = await viewOf(conversations);
  expect(view?.composer).toBe("request");
  expect(view?.messages).toEqual([]);
  let intro = null as string | null;
  const stop = conversations.watch(ROOM as ConversationId, (next) => (intro = next?.intro ?? null));
  await Bun.sleep(10);
  stop();
  expect(intro).toBe("about the flat");
});

test("once both have joined, text goes", async () => {
  const { conversations, sent } = standIn("join", "join");
  const view = await viewOf(conversations);
  expect(view?.composer).toBe("on");
  expect(view?.messages.map((m) => (m.kind === "text" ? m.text : m.kind))).toEqual([
    "hello",
    "hi",
    "unreadable",
    "the bad one",
  ]);
  expect(await conversations.send(ROOM as ConversationId, "hi")).toBe(true);
  expect(sent).toEqual([[ROOM, "hi"]]);
  // Past the limit nothing goes, rather than a cut message.
  expect(await conversations.send(ROOM as ConversationId, "x".repeat(MESSAGE_MAX + 1))).toBe(false);
  expect(await conversations.send(ROOM as ConversationId, "x".repeat(MESSAGE_MAX))).toBe(true);
  expect(sent.length).toBe(2);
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
  expect(toMessages(events, ME, THEM)).toEqual([
    { id: "$1", mine: true, at: 1, delivery: "sent", reactions: [], replyTo: null, kind: "unreadable" },
  ]);
});

test("an encrypted file is shown, an image inline only by its type; a bare url or plaintext file never", () => {
  const file = {
    url: "mxc://unset.cc/abc",
    key: { alg: "A256CTR", kty: "oct", k: "k", key_ops: ["decrypt"], ext: true },
    iv: "iv",
    hashes: { sha256: "h" },
    v: "v2",
  };
  const image = { msgtype: "m.image", body: "beach\u202e.jpg", info: { mimetype: "image/jpeg", size: 2048 }, file };
  const svg = { msgtype: "m.image", body: "a.svg", info: { mimetype: "image/svg+xml" }, file };
  const events = [
    event({ id: "$1", sender: THEM, content: image }),
    event({ id: "$2", sender: THEM, content: svg }),
    event({ id: "$3", sender: THEM, content: { msgtype: "m.image", body: "x.jpg", url: "mxc://unset.cc/abc" } }),
    event({ id: "$4", sender: THEM, content: image, plaintext: true }),
  ];
  const base = {
    mine: false,
    at: 1,
    delivery: "sent",
    reactions: [],
    replyTo: null,
    kind: "file",
    progress: null,
  } as const;
  expect(toMessages(events, ME, THEM)).toEqual([
    { ...base, id: "$1", name: "beach.jpg", size: 2048, image: true },
    { ...base, id: "$2", name: "a.svg", size: null, image: false },
  ]);
});

test("a plaintext message the homeserver serves is not shown, under any sender", () => {
  const events = [
    event({ id: "$1", sender: THEM, body: "in the clear", plaintext: true }),
    event({ id: "$2", sender: ME, body: "in the clear", plaintext: true }),
    event({ id: "$3", sender: THEM, body: "sealed" }),
  ];
  expect(toMessages(events, ME, THEM)).toEqual([
    { id: "$3", mine: false, at: 1, delivery: "sent", reactions: [], replyTo: null, kind: "text", text: "sealed" },
  ]);
});

test("a message from anyone but the two people here is not shown", () => {
  const events = [
    event({ id: "$1", sender: "@cccccccccccccccccccccccc:unset.cc", body: "third" }),
    event({ id: "$2", sender: "@cccccccccccccccccccccccc:unset.cc", failed: true }),
    event({ id: "$3", sender: THEM, body: "sealed" }),
  ];
  expect(toMessages(events, ME, THEM).map((m) => m.id)).toEqual(["$3"]);
});

test("this member's own local echo shows with its delivery before it is encrypted; nobody else's does", () => {
  const events = [
    event({ id: "~1", sender: ME, body: "going", plaintext: true, status: "sending" }),
    event({ id: "~2", sender: ME, body: "stuck", plaintext: true, status: "not_sent" }),
    event({ id: "~3", sender: ME, body: "gone", plaintext: true, status: "cancelled" }),
    event({ id: "~4", sender: THEM, body: "forged", plaintext: true, status: "sending" }),
  ];
  expect(toMessages(events, ME, THEM)).toEqual([
    { id: "~1", mine: true, at: 1, delivery: "sending", reactions: [], replyTo: null, kind: "text", text: "going" },
    { id: "~2", mine: true, at: 1, delivery: "failed", reactions: [], replyTo: null, kind: "text", text: "stuck" },
  ]);
});

const THUMBS = "\u{1F44D}";
const HEART = "\u2764\uFE0F";
const reaction = (
  id: string,
  sender: string,
  to: string,
  key: string,
  more: { redacted?: boolean; status?: string } = {},
) =>
  event({
    id,
    sender,
    type: "m.reaction",
    plaintext: true,
    content: { "m.relates_to": { rel_type: "m.annotation", event_id: to, key } },
    ...more,
  });

test("quick reactions add up under their message, once per person, in the fixed order", () => {
  const events = [
    event({ id: "$1", sender: THEM, body: "hi" }),
    reaction("$r1", THEM, "$1", HEART),
    reaction("$r2", ME, "$1", THUMBS),
    reaction("$r3", THEM, "$1", THUMBS),
    reaction("$r4", THEM, "$1", THUMBS),
  ];
  expect(toMessages(events, ME, THEM)[0]?.reactions).toEqual([
    { key: THUMBS, mine: true, others: [THEM] },
    { key: HEART, mine: false, others: [THEM] },
  ]);
});

test("a reaction outside the eight, taken back, failed, or to no message here is not counted", () => {
  const events = [
    event({ id: "$1", sender: THEM, body: "hi" }),
    reaction("$r1", THEM, "$1", "\u{1F600}"),
    reaction("$r2", ME, "$1", THUMBS, { redacted: true }),
    reaction("~r3", ME, "$1", HEART, { status: "not_sent" }),
    reaction("$r4", THEM, "$gone", THUMBS),
    event({
      id: "$r5",
      sender: THEM,
      type: "m.reaction",
      plaintext: true,
      content: { "m.relates_to": { event_id: "$1", key: THUMBS } },
    }),
  ];
  expect(toMessages(events, ME, THEM)).toEqual([
    { id: "$1", mine: false, at: 1, delivery: "sent", reactions: [], replyTo: null, kind: "text", text: "hi" },
  ]);
});

test("a reaction sent encrypted, or from anyone but the two people here, is not counted", () => {
  const events = [
    event({ id: "$1", sender: THEM, body: "hi" }),
    // Decrypts to m.reaction, so the policy took it as a message and never checked it as a reaction.
    event({
      id: "$r1",
      sender: THEM,
      type: "m.reaction",
      content: { "m.relates_to": { rel_type: "m.annotation", event_id: "$1", key: THUMBS } },
    }),
    reaction("$r2", "@someone-else:unset.cc", "$1", HEART),
  ];
  expect(toMessages(events, ME, THEM)[0]?.reactions).toEqual([]);
});

test("a second press of a reaction while the first is still sending sends nothing more", async () => {
  const sending = reaction("~r1", ME, "$1", THUMBS, { status: "sending" });
  const { conversations, sent } = standIn("join", "join", "tofu", true, false, [sending]);
  expect(await conversations.react(ROOM as ConversationId, "$1", THUMBS)).toBe(true);
  expect(sent).toEqual([]);
});

test("a deleted message shows as deleted, without its text or reactions; a reply names the message it answers", () => {
  const events = [
    event({ id: "$1", sender: ME, body: "oops", redacted: true }),
    reaction("$r1", THEM, "$1", THUMBS),
    event({ id: "$2", sender: THEM, body: "what?", replyTo: "$1" }),
    event({ id: "$3", sender: THEM, type: "m.room.member", plaintext: true, redacted: true }),
  ];
  expect(toMessages(events, ME, THEM)).toEqual([
    { id: "$1", mine: true, at: 1, delivery: "sent", reactions: [], replyTo: null, kind: "deleted" },
    { id: "$2", mine: false, at: 1, delivery: "sent", reactions: [], replyTo: "$1", kind: "text", text: "what?" },
  ]);
});

test("a pending local deletion hides the message's text, reply and reactions until it is cancelled", () => {
  const message = new MatrixEvent({
    event_id: "$local-delete",
    sender: ME,
    type: "m.room.message",
    origin_server_ts: 1,
    content: { msgtype: "m.text", body: "withdraw this", "m.relates_to": { "m.in_reply_to": { event_id: "$1" } } },
  });
  message.makeEncrypted(
    "m.room.encrypted",
    { "m.relates_to": { "m.in_reply_to": { event_id: "$1" } } },
    "synthetic-sender",
    "synthetic-claimed",
  );
  const deletion = new MatrixEvent({ type: "m.room.redaction", redacts: "$local-delete", sender: ME });
  deletion.status = EventStatus.SENDING;
  const events = [message, reaction("$reaction", THEM, "$local-delete", THUMBS)];
  const before = toMessages(events, ME, THEM);
  expect(before).toEqual([
    {
      id: "$local-delete",
      mine: true,
      at: 1,
      delivery: "sent",
      reactions: [{ key: THUMBS, mine: false, others: [THEM] }],
      replyTo: "$1",
      kind: "text",
      text: "withdraw this",
    },
  ]);
  message.markLocallyRedacted(deletion);
  expect(toMessages(events, ME, THEM)).toEqual([
    { id: "$local-delete", mine: true, at: 1, delivery: "sent", reactions: [], replyTo: null, kind: "deleted" },
  ]);
  message.unmarkLocallyRedacted();
  expect(toMessages(events, ME, THEM)).toEqual(before);
});

test("a pending local reaction removal stops counting it and lets the next press send a new reaction", async () => {
  const given = new MatrixEvent({
    event_id: "$given",
    sender: ME,
    type: "m.reaction",
    content: { "m.relates_to": { rel_type: "m.annotation", event_id: "$1", key: THUMBS } },
  });
  const deletion = new MatrixEvent({ type: "m.room.redaction", redacts: "$given", sender: ME });
  deletion.status = EventStatus.SENDING;
  const events = [event({ id: "$1", sender: THEM, body: "hello" }), given];
  expect(toMessages(events, ME, THEM)[0]?.reactions).toEqual([{ key: THUMBS, mine: true, others: [] }]);
  given.markLocallyRedacted(deletion);
  expect(toMessages(events, ME, THEM)[0]?.reactions).toEqual([]);
  const { conversations, sent } = standIn("join", "join", "tofu", true, false, [given]);
  expect(await conversations.react(ROOM as ConversationId, "$1", THUMBS)).toBe(true);
  expect(sent).toEqual([
    [ROOM, "m.reaction", { "m.relates_to": { rel_type: "m.annotation", event_id: "$1", key: THUMBS } }],
  ]);
  given.unmarkLocallyRedacted();
  expect(toMessages(events, ME, THEM)[0]?.reactions).toEqual([{ key: THUMBS, mine: true, others: [] }]);
});

test("m.direct records a room for one person only", () => {
  expect(directRooms({ [THEM]: [ROOM, 7], bad: "x" })).toEqual(new Map([[ROOM, THEM]]));
  expect(withDirect({ "@c:unset.cc": [ROOM, "!other"] }, ROOM, THEM)).toEqual({
    "@c:unset.cc": ["!other"],
    [THEM]: [ROOM],
  });
});

test("blocking someone who never answered our request withdraws it before leaving", async () => {
  const { conversations, left } = standIn("join", "invite");
  expect(await conversations.block(ROOM as ConversationId)).toBe(true);
  expect(left).toEqual([`${ROOM} ${THEM}`, ROOM]);
});

test("block asks the app for the block, which ignores the other person, then leaves; their request is not listed", async () => {
  const { conversations, ignored, left, door } = standIn("invite", "join");
  expect(await conversations.block(ROOM as ConversationId)).toBe(true);
  expect(door).toEqual([`block ${THEM}`]);
  expect(ignored).toEqual([THEM]);
  expect(left).toEqual([ROOM]);
  const list = await new Promise((resolve) => conversations.watchList(resolve));
  expect(list).toEqual([]);
});

test("someone blocked from their profile: the conversation says so, keeps its messages and sends nothing", async () => {
  const { conversations, ignored, sent } = standIn("join", "join");
  ignored.push(THEM);
  const view = await viewOf(conversations);
  expect(view?.composer).toBe("blocked");
  expect(view?.messages.length).toBe(4);
  expect(await conversations.send(ROOM as ConversationId, "hi")).toBe(false);
  expect(sent).toEqual([]);
});

test("a conversation with nothing to show while older messages exist pages back on its own, once at a time", async () => {
  const { conversations, scrolled } = standIn("join", "join", "tofu", true, true);
  expect((await viewOf(conversations))?.messages).toEqual([]);
  await viewOf(conversations);
  expect(scrolled).toEqual([ROOM, ROOM]);
  // One with messages does not.
  const full = standIn("join", "join");
  await viewOf(full.conversations);
  expect(full.scrolled).toEqual([]);
});

test("a block the app did not make changes nothing here", async () => {
  const { conversations, ignored, left } = standIn("join", "join", "tofu", false);
  expect(await conversations.block(ROOM as ConversationId)).toBe(false);
  expect(ignored).toEqual([]);
  expect(left).toEqual([]);
});

test("a report carries the chosen message's decrypted text and the readable messages before it", async () => {
  const { conversations, door } = standIn("join", "join");
  expect(await conversations.report(ROOM as ConversationId, "harassment", "$4", 5)).toBe("reported");
  expect(await conversations.report(ROOM as ConversationId, "spam", "$4", 1)).toBe("reported");
  expect(await conversations.report(ROOM as ConversationId, "spam", "$4", 0)).toBe("reported");
  expect(await conversations.report(ROOM as ConversationId, "spam", "$3", 0)).toBe("failed");
  expect(await conversations.report(ROOM as ConversationId, "other", null, 5)).toBe("reported");
  const line = (mine: boolean, text: string) => ({ mine, at: 1, text });
  expect(door).toEqual([
    {
      chatId: THEM,
      report: {
        reason: "harassment",
        message: line(false, "the bad one"),
        earlier: [line(false, "hello"), line(true, "hi")],
      },
    },
    { chatId: THEM, report: { reason: "spam", message: line(false, "the bad one"), earlier: [line(true, "hi")] } },
    { chatId: THEM, report: { reason: "spam", message: line(false, "the bad one"), earlier: [] } },
    { chatId: THEM, report: { reason: "other", earlier: [] } },
  ]);
});

test("a file is reported by its name only, never its bytes", async () => {
  const file = {
    url: "mxc://unset.cc/abc",
    key: { k: "k", alg: "A256CTR", kty: "oct" },
    iv: "iv",
    v: "v2",
    hashes: { sha256: "h" },
  };
  const photo = event({ id: "$5", sender: THEM, content: { msgtype: "m.file", body: "a.pdf", file } });
  const { conversations, door } = standIn("join", "join", "tofu", true, false, [photo]);
  expect(await conversations.report(ROOM as ConversationId, "spam", "$5", 0)).toBe("reported");
  expect(door).toEqual([
    { chatId: THEM, report: { reason: "spam", message: { mine: false, at: 1, text: "File: a.pdf" }, earlier: [] } },
  ]);
});

test("deleting a message with a file deletes the file at the door first; while it stays, the message stays", async () => {
  const MEDIA = "AbCdEfGhIjKlMnOpQrStUvWx";
  const file = {
    url: `mxc://unset.cc/${MEDIA}`,
    key: { k: "k", alg: "A256CTR", kty: "oct", key_ops: ["encrypt", "decrypt"], ext: true },
    iv: "iv",
    v: "v2",
    hashes: { sha256: "h" },
  };
  const photo = event({ id: "$5", sender: ME, content: { msgtype: "m.file", body: "a.pdf", file } });
  const id = ROOM as ConversationId;
  mediaDeletes = false;
  const kept = standIn("join", "join", "tofu", true, false, [photo]);
  expect(await kept.conversations.remove(id, "$5")).toBe(false);
  expect(kept.door).toEqual([`delete ${MEDIA}`]);
  expect(kept.sent).toEqual([]);
  mediaDeletes = true;
  const gone = standIn("join", "join", "tofu", true, false, [photo]);
  expect(await gone.conversations.remove(id, "$5")).toBe(true);
  expect(gone.door).toEqual([`delete ${MEDIA}`]);
  expect(gone.sent).toEqual([[ROOM, "$5"]]);
  // A text message has no file to delete.
  const text = standIn("join", "join");
  expect(await text.conversations.remove(id, "$2")).toBe(true);
  expect(text.door).toEqual([]);
});
