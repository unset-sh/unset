// The conversations the screens use (core/conversations.ts), run on matrix-js-sdk 43.0.0 as it ships. Nothing
// SDK-shaped leaves this file. Where Element v1.12.35 does the same:
// - Direct rooms: the account's m.direct map (spec v1.18 #mdirect), and for a room not in it the `is_direct` invite
//   (Room.getDMInviter; Element's DMRoomMap).
// - find: a joined, available room from m.direct with exactly this person (Element's findDMForUser).
// - start: createRoom with exactly {preset: trusted_private_chat, is_direct: true, invite: [them]} and no
//   initial_state, the only shape the Synapse policy takes (it adds Megolm itself), then m.direct (Element's
//   Rooms.setDMRoom), then the intro, if any, once sync shows the room encrypted. The policy takes that one message and
//   refuses every other until both people have joined, so a request shows "waiting" to its sender (private chat
//   design, fix 3). The SDK shares its key with the invitee, since history is not `joined`
//   (Room.shouldEncryptForInvitedMembers).
// - intro: an invitee reads no room event before joining, so the request's intro comes from the policy module's
//   GET /_synapse/client/unset/intro (deploy/services/synapse/README.md), mapped and decrypted as any event, and shown
//   only when it is encrypted text from the inviter. OnlySignedDevicesIsolationMode decrypts only from a device the
//   SDK knows to be cross-signed, and the SDK tracks the devices of joined rooms' members only (the sync loop's
//   onCryptoEvent makes a room's RoomEncryptor, which tracks them), so the invite room's m.room.encryption is handed to
//   that same callback first, then onSyncCompleted sends the key query it queued, as after a sync. Looked for again,
//   a few times, while it is missing or not yet decrypted: the inviter sends it a moment after the invite, and the
//   inviter's keys arrive after the first try.
// - accept: joinRoom, then m.direct (RoomView.updateDMState); decline: leave.
// - watch: re-read on the client's room and event changes, and mark the newest message from the other person read
//   with a public m.read receipt while the page is seen (TimelinePanel's read marker). A view with no message to show
//   while older ones exist pages back on its own (TimelinePanel's fill), as after a new browser's first sync, whose
//   newest events can all be verification or other non-message events.
// - Files (matrix/attachments.ts): encrypted in the browser and uploaded as ciphertext with client.uploadContent, no
//   file name sent, then an m.image or m.file whose `file` block carries the key (Element's ContentMessages
//   uploadFile). Until the upload ends it is listed as this member's message with its progress; a failed one is
//   retried with its bytes, which stay in page memory until then. openFile downloads through authenticated media
//   (client.http with the client's token, MSC3916) and decrypts.
// - Messages: decrypted in place by the SDK; a failure is "unreadable"; text and files, only from an encrypted event:
//   the homeserver is not trusted, so a plaintext message it serves is left out (private chat design, fix 3). This
//   member's own local echo (event.status set, the SDK's default "chronological" pendingEventOrdering keeps it in the
//   live timeline) is listed before it is encrypted, with its delivery: NOT_SENT is "failed" and resendEvent retries
//   it (Element's RoomStatusBar "Retry"); SENT and a remote echo (status null) are "sent".
// - A changed key: getUserVerificationStatus(other).needsUserApproval, which matrix-sdk-crypto sets when the other
//   person's master key differs from the one it pinned on first sight (TOFU), unless the new one is verified. The
//   composer is then key_changed until the member's press pins it (pinCurrentUserIdentity), as Element's
//   UserIdentityWarning does. matrix-js-sdk 43's OnlySignedDevicesIsolationMode shares keys by identity
//   (CollectStrategy.identityBasedStrategy, rust-crypto/RoomEncryptor.ts) and refuses only for a verified user who
//   changed identity; an unverified one's send reaches the new identity's devices without this hold
//   (apps/chat/test/two-members.test.ts, test 8).
// - Verified people (matrix/verification.ts): getUserVerificationStatus(other).isCrossSigningVerified() marks the row
//   and header; wasCrossSigningVerified() without it is a verified person's changed identity, the stronger hold
//   (verified_changed), which only withdrawVerificationRequirement lifts, as Element's UserIdentityWarning offers.
import type { SyncCryptoCallbacks } from "matrix-js-sdk/lib/common-crypto/CryptoBackend.js";
import { CryptoEvent, type CryptoApi } from "matrix-js-sdk/lib/crypto-api/index.js";
import {
  ClientEvent,
  EventStatus,
  EventType,
  type IEvent,
  type MatrixClient,
  type MatrixEvent,
  MatrixEventEvent,
  Method,
  MsgType,
  NotificationCountType,
  Preset,
  type Room,
  RoomEvent,
  RoomMemberEvent,
  RoomStateEvent,
  RelationType,
} from "matrix-js-sdk/lib/matrix.js";
import {
  ATTACHMENT_MAX,
  availableOf,
  type Conversation,
  type ConversationHistory,
  type ConversationId,
  type Conversations,
  type ConversationView,
  composerOf,
  type Delivery,
  INTRO_MAX,
  isQuickReaction,
  MESSAGE_MAX,
  type Message,
  type SendFileOutcome,
  shownName,
  QUICK_REACTIONS,
  type QuickReaction,
  REPORT_CONTEXT,
  type ReportedLine,
  type SafetyDoor,
  shownIntro,
} from "../core/conversations.ts";
import { decryptFile, encryptFile, fileOf, inlineType, prepare, sniffType } from "./attachments.ts";
import { createVerifications } from "./verification.ts";

/** How long a new room may take to arrive from sync. */
const ARRIVAL_MS = 30_000;
const OLDER_PAGE = 30;
const INTRO_PREFIX = "/_synapse/client/unset";
/** This homeserver's upload (Synapse's random_string(24) media id), the only kind the door deletes. */
const MEDIA_URL = /^mxc:\/\/[A-Za-z0-9.:-]+\/([A-Za-z]{24})$/u;
// shortcut: an intro sent after the last try shows only after a reload, raise INTRO_TRIES if inviters retry late.
/** How often, and how many times, a request's missing intro is looked for again. */
const INTRO_RETRY_MS = 3_000;
const INTRO_TRIES = 10;

/** Client events after which a list or a view is read again (each is re-emitted by the client). */
const CHANGES = [
  ClientEvent.Room,
  ClientEvent.DeleteRoom,
  ClientEvent.AccountData,
  RoomEvent.Timeline,
  RoomEvent.MyMembership,
  RoomEvent.LocalEchoUpdated,
  RoomEvent.Redaction,
  RoomEvent.RedactionCancelled,
  RoomEvent.Receipt,
  RoomStateEvent.Events,
  RoomMemberEvent.Membership,
  MatrixEventEvent.Decrypted,
  CryptoEvent.DevicesUpdated,
  CryptoEvent.UserTrustStatusChanged,
] as const;

/** m.direct content as room id to the other person, keeping only well-formed entries (Element's filterValidMDirect). */
export function directRooms(content: unknown): Map<string, string> {
  const map = new Map<string, string>();
  if (content === null || typeof content !== "object" || Array.isArray(content)) return map;
  for (const [userId, roomIds] of Object.entries(content)) {
    if (!Array.isArray(roomIds)) continue;
    for (const roomId of roomIds) if (typeof roomId === "string") map.set(roomId, userId);
  }
  return map;
}

/** m.direct with `roomId` recorded for `userId` alone, as Element's setDMRoom writes it. */
export function withDirect(content: unknown, roomId: string, userId: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [id, other] of directRooms(content)) if (id !== roomId) out[other] = [...(out[other] ?? []), id];
  out[userId] = [...(out[userId] ?? []), roomId];
  return out;
}

const otherPerson = (room: Room, direct: ReadonlyMap<string, string>): string | undefined =>
  direct.get(room.roomId) ?? room.getDMInviter();

/** One-to-one, invite-only and Megolm, read from the state events themselves, never from the SDK's defaults. */
export function isAvailable(room: Room): boolean {
  return availableOf({
    joinRule: room.currentState.getStateEvents(EventType.RoomJoinRules, "")?.getContent().join_rule,
    people: room.getInvitedAndJoinedMemberCount(),
    algorithm: room.currentState.getStateEvents(EventType.RoomEncryption, "")?.getContent().algorithm,
  });
}

/** An available direct room this member is in or invited to; null for any other room. */
export function toConversation(
  room: Room,
  direct: ReadonlyMap<string, string>,
  verified: (userId: string) => boolean = () => false,
  ignored: (userId: string) => boolean = () => false,
): Conversation | null {
  const mine = room.getMyMembership();
  if (mine !== "join" && mine !== "invite") return null;
  const other = otherPerson(room, direct);
  // A blocked person's request is never shown, whatever the server lets through.
  if (mine === "invite" && other !== undefined && ignored(other)) return null;
  // An invite carries only stripped state, so its encryption is not yet seen: the request is listed, never trusted.
  if (other === undefined || (mine === "join" && !isAvailable(room))) return null;
  return {
    id: room.roomId as ConversationId,
    with: other,
    request: mine === "invite",
    unread: room.getUnreadNotificationCount(NotificationCountType.Total),
    lastActiveAt: room.getLastActiveTimestamp(),
    preview: mine === "invite" ? null : previewOf(room, other),
    verified: verified(other),
  };
}

/** How many of the newest events are read for a preview: enough to pass over state and other events. */
const PREVIEW_EVENTS = 20;

function previewOf(room: Room, partner: string): string | null {
  const last = toMessages(room.getLiveTimeline().getEvents().slice(-PREVIEW_EVENTS), room.myUserId, partner).at(-1);
  if (last?.kind === "file") return last.name;
  return last?.kind === "text" ? last.text : null;
}

function deliveryOf(status: EventStatus | null | undefined): Delivery | null {
  if (status === EventStatus.CANCELLED) return null;
  if (status === EventStatus.NOT_SENT) return "failed";
  return status == null || status === EventStatus.SENT ? "sent" : "sending";
}

/** Redacted, or this member's redaction of it is on its way: its old content is never shown or counted. */
const redacted = (event: MatrixEvent): boolean => event.isRedacted() || event.localRedactionEvent() !== null;

/** The message and key a quick reaction annotates; null for any other content. */
function annotation(event: MatrixEvent): { readonly to: string; readonly key: QuickReaction } | null {
  const relation: unknown = event.getContent()["m.relates_to"];
  if (relation === null || typeof relation !== "object") return null;
  const { rel_type: type, event_id: to, key } = relation as Record<string, unknown>;
  return type === RelationType.Annotation && typeof to === "string" && isQuickReaction(key) ? { to, key } : null;
}

/**
 * The timeline's encrypted text, unreadable and deleted messages, in order, each with the quick reactions to it and
 * the message it replies to; anything else, plaintext included, is left out. Reactions are in the clear by design
 * (the policy takes only the eight keys): one sent encrypted, or by anyone but the two people here, is not counted, nor
 * is a failed one of this member's.
 */
export function toMessages(events: readonly MatrixEvent[], me: string, partner: string): Message[] {
  const messages: Message[] = [];
  const reactions = new Map<string, Map<QuickReaction, Set<string>>>();
  for (const event of events) {
    const id = event.getId();
    if (id === undefined || event.isState()) continue;
    const delivery = deliveryOf(event.status);
    if (delivery === null) continue;
    const sender = event.getSender() ?? "";
    const mine = sender === me;
    if (event.getWireType() === "m.reaction") {
      const found = annotation(event);
      if (found === null || redacted(event) || delivery === "failed" || (!mine && sender !== partner)) continue;
      const byKey = reactions.get(found.to) ?? new Map<QuickReaction, Set<string>>();
      reactions.set(found.to, byKey.set(found.key, (byKey.get(found.key) ?? new Set()).add(sender)));
      continue;
    }
    const base = { id, mine, at: event.getTs(), delivery, reactions: [], replyTo: null };
    if (redacted(event)) {
      if (event.getWireType() === "m.room.encrypted") messages.push({ ...base, kind: "deleted" });
      continue;
    }
    // Only this member's own local echo has a status; it is trusted before the SDK has encrypted it.
    const ownEcho = mine && event.status != null;
    const replied = { ...base, replyTo: event.replyEventId ?? null };
    const content = event.getContent();
    if (event.isDecryptionFailure()) messages.push({ ...replied, kind: "unreadable" });
    else if ((event.isEncrypted() || ownEcho) && event.getType() === "m.room.message") {
      const body: unknown = content.body;
      if (content.msgtype === "m.text" && typeof body === "string" && body !== "")
        messages.push({ ...replied, kind: "text", text: body });
      else if ((content.msgtype === "m.image" || content.msgtype === "m.file") && fileOf(content) !== null) {
        const info: unknown = content.info;
        const size = typeof info === "object" && info !== null && "size" in info ? info.size : null;
        messages.push({
          ...replied,
          kind: "file",
          name: shownName(typeof body === "string" ? body : ""),
          size: typeof size === "number" && Number.isSafeInteger(size) && size >= 0 ? size : null,
          image: inlineType(content) !== null,
          progress: null,
        });
      }
    }
  }
  return messages.map((message) => {
    const byKey = reactions.get(message.id);
    if (byKey === undefined || message.kind === "deleted") return message;
    const keys = (Object.keys(QUICK_REACTIONS) as QuickReaction[]).filter((key) => byKey.has(key));
    return {
      ...message,
      reactions: keys.map((key) => {
        const by = byKey.get(key) ?? new Set<string>();
        return { key, mine: by.has(me), others: [...by].filter((sender) => sender !== me) };
      }),
    };
  });
}

function otherMembership(room: Room, other: string): "join" | "invite" | "out" {
  const membership = room.getMember(other)?.membership;
  if (membership === "join") return "join";
  return membership === "invite" ? "invite" : "out";
}

/** No older messages once the room's first event is loaded, or once scrollback has found no more. */
const hasOlder = (room: Room): boolean =>
  room.oldState.paginationToken !== null &&
  !room
    .getLiveTimeline()
    .getEvents()
    .some((e) => e.getType() === "m.room.create");

export function createConversations(
  client: MatrixClient,
  crypto: CryptoApi,
  me: string,
  /** Whether the member sees the page now, for read receipts. */
  seen: () => boolean,
  safety: SafetyDoor,
): Conversations {
  const ignored = (userId: string) => client.isUserIgnored(userId);
  const direct = () => directRooms(client.getAccountData(EventType.Direct)?.getContent());
  const changes = changeFeed(client);
  const verifications = createVerifications(client, crypto, changes.changed);
  const readSent = new Map<string, string>();
  const intros = new Map<string, { event: MatrixEvent | null; tries: number; at: number }>();
  const filling = new Set<string>();
  /** Each room's uploads under way or failed, shown as this member's messages until the event is sent. */
  const uploads = new Map<string, Upload[]>();
  let uploaded = 0;
  const pendingOf = (roomId: string): Message[] =>
    (uploads.get(roomId) ?? []).map((u) => ({
      id: u.id,
      mine: true,
      at: u.at,
      delivery: u.failed ? "failed" : "sending",
      reactions: [],
      replyTo: null,
      kind: "file",
      name: u.name,
      size: u.size,
      image: u.image,
      progress: u.failed ? 0 : u.progress,
    }));
  /** A status that cannot be read is null, and holds sending (fail closed). */
  const statusOf = (userId: string) => crypto.getUserVerificationStatus(userId).catch(() => null);

  const list = async (): Promise<Conversation[]> => {
    const rooms = client.getVisibleRooms();
    const verified = new Set<string>();
    for (const other of new Set(rooms.map((room) => otherPerson(room, direct()))))
      if (other !== undefined && (await statusOf(other))?.isCrossSigningVerified()) verified.add(other);
    return rooms
      .map((room) => toConversation(room, direct(), (userId) => verified.has(userId), ignored))
      .filter((c): c is Conversation => c !== null)
      .sort((a, b) => b.lastActiveAt - a.lastActiveAt);
  };

  /** The room, its other person and its composer; null for a room that is not an available conversation. */
  const facts = async (id: string) => {
    const room = client.getRoom(id);
    const found = room === null ? null : toConversation(room, direct(), undefined, ignored);
    if (room === null || found === null) return null;
    const mine = room.getMyMembership() === "join" ? "join" : "invite";
    // Lazy loading leaves out members who have sent nothing; loaded once, as Element's RoomView does.
    if (mine === "join") await room.loadMembersIfNeeded().catch(() => undefined);
    const other = otherMembership(room, found.with);
    const status = other === "join" ? await statusOf(found.with) : null;
    const verified = status?.isCrossSigningVerified() === true;
    const composer = composerOf({
      mine,
      other,
      encryptionOn: await crypto.isEncryptionEnabledInRoom(room.roomId),
      verifiedChanged: status !== null && status.wasCrossSigningVerified() && !verified,
      keyChanged: other === "join" && (status === null || status.needsUserApproval),
      blocked: ignored(found.with),
    });
    return { room, conversation: { ...found, verified }, composer };
  };

  /** The request's intro text once read and decrypted; null meanwhile, while a lookup runs or is due again. */
  const introOf = (room: Room, inviter: string): string | null => {
    const known = intros.get(room.roomId) ?? { event: null, tries: 0, at: 0 };
    const [message] = known.event === null ? [] : toMessages([known.event], me, inviter);
    if (message?.kind === "text") return shownIntro(message.text);
    if (known.tries >= INTRO_TRIES || Date.now() - known.at < INTRO_RETRY_MS) return null;
    intros.set(room.roomId, { event: known.event, tries: known.tries + 1, at: Date.now() });
    const encryption = room.currentState.getStateEvents(EventType.RoomEncryption, "");
    const sync = crypto as CryptoApi & Partial<SyncCryptoCallbacks>;
    if (known.tries === 0 && encryption !== null)
      sync
        .onCryptoEvent?.(room, encryption)
        .then(() => sync.onSyncCompleted?.({}))
        .catch(() => undefined);
    client.http
      .authedRequest<IEvent>(Method.Get, "/intro", { room_id: room.roomId }, undefined, { prefix: INTRO_PREFIX })
      .then((raw) => {
        if (raw.room_id !== room.roomId || raw.sender !== inviter) throw new Error("not this request's intro");
        intros.set(room.roomId, { event: client.getEventMapper()(raw), tries: known.tries + 1, at: Date.now() });
        changes.changed();
      })
      .catch(() => undefined)
      .finally(() => setTimeout(changes.changed, INTRO_RETRY_MS));
    return null;
  };

  const viewOf = async (id: ConversationId): Promise<ConversationView | null> => {
    const found = await facts(id);
    if (found === null) return null;
    const { room, conversation, composer } = found;
    return {
      conversation,
      verification: verifications.viewOf(room.roomId, conversation.with),
      messages:
        composer === "request"
          ? []
          : [...toMessages(room.getLiveTimeline().getEvents(), me, conversation.with), ...pendingOf(room.roomId)],
      intro: composer === "request" ? introOf(room, conversation.with) : null,
      composer,
      hasOlder: hasOlder(room),
    };
  };

  const markRead = (room: Room) => {
    const last = room
      .getLiveTimeline()
      .getEvents()
      .findLast((e) => e.getSender() !== me && e.getId()?.startsWith("$"));
    const id = last?.getId();
    if (last === undefined || id === undefined || readSent.get(room.roomId) === id || room.hasUserReadEvent(me, id)) {
      return;
    }
    readSent.set(room.roomId, id);
    client.sendReadReceipt(last).catch(() => readSent.delete(room.roomId));
  };

  /** One page back at a time; its new events bring the next watch, which pages again while still nothing shows. */
  const fill = (room: Room) => {
    if (filling.has(room.roomId)) return;
    filling.add(room.roomId);
    void client
      .scrollback(room, OLDER_PAGE)
      .catch(() => undefined)
      .finally(() => filling.delete(room.roomId));
  };

  const recordDirect = (roomId: string, other: string) =>
    client.setAccountData(
      EventType.Direct,
      withDirect(client.getAccountData(EventType.Direct)?.getContent(), roomId, other),
    );

  return {
    watchList(onList) {
      let latest = 0;
      return changes.watch(async () => {
        const mine = ++latest;
        const next = await list();
        if (mine === latest) onList(next);
      });
    },
    watch(id, onView) {
      let latest = 0;
      return changes.watch(async () => {
        const mine = ++latest;
        const view = await viewOf(id);
        if (mine !== latest) return;
        onView(view);
        const room = client.getRoom(id);
        if (view?.composer !== "request" && room !== null && seen()) markRead(room);
        if (room !== null && view?.composer !== "request" && view?.messages.length === 0 && view.hasOlder) fill(room);
      });
    },
    async find(chatId) {
      const rooms = [...direct()]
        .filter(([, other]) => other === chatId)
        .map(([roomId]) => client.getRoom(roomId))
        .filter((room): room is Room => room !== null && room.getMyMembership() === "join");
      await Promise.all(rooms.map((room) => room.loadMembersIfNeeded().catch(() => undefined)));
      const found = rooms
        .filter(isAvailable)
        .filter((room) => otherMembership(room, chatId) !== "out")
        .sort((a, b) => b.getLastActiveTimestamp() - a.getLastActiveTimestamp())[0];
      return found === undefined ? null : (found.roomId as ConversationId);
    },
    async start(chatId, intro = "") {
      try {
        const { room_id: roomId } = await client.createRoom({
          preset: Preset.TrustedPrivateChat,
          is_direct: true,
          invite: [chatId],
        });
        await recordDirect(roomId, chatId);
        if (!(await arrived(client, roomId))) return null;
        const room = client.getRoom(roomId);
        // Only once sync shows Megolm: the SDK sends a room it does not know encrypted as plaintext.
        if (intro.trim() !== "" && room !== null && isAvailable(room))
          client.sendTextMessage(roomId, intro.slice(0, INTRO_MAX)).catch(() => undefined);
        return roomId as ConversationId;
      } catch {
        return null;
      }
    },
    async accept(id) {
      const room = client.getRoom(id);
      const inviter = room?.getDMInviter();
      if (room?.getMyMembership() !== "invite" || inviter === undefined) return false;
      try {
        await client.joinRoom(id);
        await recordDirect(id, inviter);
        return true;
      } catch {
        return false;
      }
    },
    async decline(id) {
      try {
        await client.leave(id);
        return true;
      } catch {
        return false;
      }
    },
    async acceptKey(id) {
      const found = await facts(id);
      if (found?.composer !== "key_changed") return false;
      try {
        await crypto.pinCurrentUserIdentity(found.conversation.with);
        return true;
      } catch {
        return false;
      }
    },
    async verify(id) {
      const found = await facts(id);
      if (found?.composer !== "on" && found?.composer !== "key_changed") return false;
      return verifications.start(id, found.conversation.with);
    },
    async withdrawVerification(id) {
      const found = await facts(id);
      if (found?.composer !== "verified_changed") return false;
      try {
        await crypto.withdrawVerificationRequirement(found.conversation.with);
        return true;
      } catch {
        return false;
      }
    },
    async send(id, text, replyTo) {
      const found = await facts(id);
      if (text.trim() === "" || text.length > MESSAGE_MAX || found?.composer !== "on" || !isAvailable(found.room))
        return false;
      if (replyTo !== undefined && sentMessage(found.room, found.conversation.with, replyTo) === undefined)
        return false;
      const reply = replyTo === undefined ? {} : { "m.relates_to": { "m.in_reply_to": { event_id: replyTo } } };
      // The local echo is in the timeline before the request goes; a failure shows on it as NOT_SENT.
      client.sendMessage(id, { msgtype: MsgType.Text, body: text, ...reply }).catch(() => undefined);
      return true;
    },
    async react(id, messageId, key) {
      const found = await facts(id);
      if (
        found?.composer !== "on" ||
        !isQuickReaction(key) ||
        sentMessage(found.room, found.conversation.with, messageId) === undefined
      )
        return false;
      const given = found.room
        .getLiveTimeline()
        .getEvents()
        .find((e) => {
          const relation = e.getWireType() === "m.reaction" && e.getSender() === me ? annotation(e) : null;
          const delivery = deliveryOf(e.status);
          return (
            relation?.to === messageId &&
            relation.key === key &&
            !redacted(e) &&
            (delivery === "sent" || delivery === "sending")
          );
        });
      // A second press while the first is still on its way does nothing: the server refuses a duplicate annotation.
      if (given !== undefined && deliveryOf(given.status) === "sending") return true;
      try {
        if (given === undefined)
          await client.sendEvent(id, EventType.Reaction, {
            "m.relates_to": { rel_type: RelationType.Annotation, event_id: messageId, key },
          });
        else await client.redactEvent(id, given.getId() ?? "");
        return true;
      } catch {
        return false;
      }
    },
    async remove(id, messageId) {
      const found = await facts(id);
      if (found?.composer !== "on" || sentMessage(found.room, found.conversation.with, messageId)?.mine !== true)
        return false;
      // The file goes from the server first: a failure leaves the message for a retry, never a file nobody can delete.
      const event = found.room.findEventById(messageId);
      const mediaId = MEDIA_URL.exec(fileOf(event?.getContent() ?? {})?.url ?? "")?.[1];
      if (mediaId !== undefined && !(await safety.deleteMedia(mediaId))) return false;
      try {
        await client.redactEvent(id, messageId);
        return true;
      } catch {
        return false;
      }
    },
    async sendFile(id, file): Promise<SendFileOutcome> {
      if (file.size > ATTACHMENT_MAX) return "too_large";
      const found = await facts(id);
      if (found?.composer !== "on" || !isAvailable(found.room)) return "failed";
      const prepared = prepare(new Uint8Array(await file.arrayBuffer()));
      if (!prepared.ok) return prepared.reason;
      const { bytes, msgtype, mimetype } = prepared;
      const name = shownName(file.name);
      const upload: Upload = {
        id: `upload-${++uploaded}`,
        name,
        image: msgtype === MsgType.Image,
        size: bytes.byteLength,
        at: Date.now(),
        progress: 0,
        failed: false,
        run: async () => {
          Object.assign(upload, { failed: false, progress: 0 });
          changes.changed();
          try {
            const { data, keys } = await encryptFile(bytes);
            const { content_uri: url } = await client.uploadContent(new Blob([data]), {
              type: "application/octet-stream",
              includeFilename: false,
              progressHandler: ({ loaded, total }) => {
                upload.progress = total > 0 ? loaded / total : 0;
                changes.changed();
              },
            });
            uploads.set(
              id,
              (uploads.get(id) ?? []).filter((u) => u !== upload),
            );
            // The local echo is in the timeline before the request goes, as for text.
            const common = { body: name, info: { mimetype, size: bytes.byteLength }, file: { url, ...keys } };
            client
              .sendMessage(id, msgtype === MsgType.Image ? { ...common, msgtype } : { ...common, msgtype })
              .catch(() => undefined);
          } catch {
            upload.failed = true;
          }
          changes.changed();
        },
      };
      uploads.set(id, [...(uploads.get(id) ?? []), upload]);
      void upload.run();
      return "started";
    },
    async openFile(id, messageId) {
      const room = client.getRoom(id);
      const event = room
        ?.getLiveTimeline()
        .getEvents()
        .find((e) => e.getId() === messageId);
      if (room == null || event === undefined) return null;
      const [message] = toMessages([event], me, "");
      const content = event.getContent();
      const file = fileOf(content);
      const mxc = /^mxc:\/\/([A-Za-z0-9.:-]+)\/([A-Za-z0-9_-]+)$/u.exec(file?.url ?? "");
      if (message?.kind !== "file" || file === null || mxc === null) return null;
      try {
        const data = await client.http.authedRequest<Blob>(
          Method.Get,
          `/download/${mxc[1]}/${mxc[2]}`,
          undefined,
          undefined,
          { prefix: "/_matrix/client/v1/media", rawResponseBody: true },
        );
        if (data.size > ATTACHMENT_MAX) return null;
        const plain = await decryptFile(new Uint8Array(await data.arrayBuffer()), file);
        // Drawn inline only when its bytes are the picture the sender claimed; anything else is a download.
        const claimed = inlineType(content);
        return new Blob([plain], {
          type: claimed !== null && sniffType(plain) === claimed ? claimed : "application/octet-stream",
        });
      } catch {
        return null;
      }
    },
    retry(id, messageId) {
      const upload = uploads.get(id)?.find((u) => u.id === messageId && u.failed);
      if (upload !== undefined) {
        void upload.run();
        return Promise.resolve(true);
      }
      const room = client.getRoom(id);
      const event = room
        ?.getLiveTimeline()
        .getEvents()
        .find((e) => e.getId() === messageId);
      if (room == null || event?.status !== EventStatus.NOT_SENT) return Promise.resolve(false);
      client.resendEvent(event, room).catch(() => undefined);
      return Promise.resolve(true);
    },
    async older(id) {
      const room = client.getRoom(id);
      if (room !== null) await client.scrollback(room, OLDER_PAGE).catch(() => undefined);
    },
    async history() {
      const out: ConversationHistory[] = [];
      for (const room of client.getVisibleRooms()) {
        const found = toConversation(room, direct(), undefined, ignored);
        if (found === null || found.request) continue;
        // Stops when a page brings nothing new, so a server that keeps answering the same token cannot loop forever.
        while (hasOlder(room)) {
          const token = room.oldState.paginationToken;
          await client.scrollback(room, OLDER_PAGE).catch(() => undefined);
          if (room.oldState.paginationToken === token) break;
        }
        const events = room.getLiveTimeline().getEvents();
        // Scrollback hands back events still encrypted; each is opened here before it is read.
        await Promise.all(events.map((event) => client.decryptEventIfNeeded(event).catch(() => undefined)));
        out.push({ with: found.with, messages: toMessages(events, me, found.with) });
      }
      return out;
    },
    async block(id) {
      const found = await facts(id);
      if (found === null || !(await safety.block(found.conversation.with))) return false;
      try {
        // A request of ours they never answered is withdrawn first, or it waits for them with no one in the room.
        if (otherMembership(found.room, found.conversation.with) === "invite")
          await client.kick(id, found.conversation.with);
        await client.leave(id);
        return true;
      } catch {
        return false;
      }
    },
    async report(id, reason, messageId, earlier) {
      const found = await facts(id);
      if (found === null) return "failed";
      if (messageId === null) return safety.report(found.conversation.with, { reason, earlier: [] });
      const messages = toMessages(found.room.getLiveTimeline().getEvents(), me, found.conversation.with);
      const at = messages.findIndex((m) => m.id === messageId);
      // A file goes by its name only: its bytes stay encrypted, out of the report.
      const lineOf = (m: Message | undefined): ReportedLine | null =>
        m?.delivery !== "sent"
          ? null
          : m.kind === "text"
            ? { mine: m.mine, at: m.at, text: m.text }
            : m.kind === "file"
              ? { mine: m.mine, at: m.at, text: `${m.image ? "Picture" : "File"}: ${m.name}` }
              : null;
      const message = lineOf(messages[at]);
      if (message === null) return "failed";
      const count = Math.min(REPORT_CONTEXT, Math.max(0, Math.trunc(earlier)));
      const before = messages
        .slice(0, at)
        .map(lineOf)
        .filter((line): line is ReportedLine => line !== null);
      return safety.report(found.conversation.with, {
        reason,
        message,
        earlier: count === 0 ? [] : before.slice(-count),
      });
    },
  };
}

/** An upload under way or failed; `run` (re)starts it with the bytes it holds. */
type Upload = {
  readonly id: string;
  readonly name: string;
  readonly image: boolean;
  readonly size: number;
  readonly at: number;
  progress: number;
  failed: boolean;
  readonly run: () => Promise<void>;
};

/** A message here that the homeserver has (a `$` id), not deleted: the only kind a reply, reaction or deletion takes. */
const sentMessage = (room: Room, partner: string, messageId: string): Message | undefined =>
  toMessages(room.getLiveTimeline().getEvents(), room.myUserId, partner).find(
    (m) => m.id === messageId && m.id.startsWith("$") && m.delivery === "sent" && m.kind !== "deleted",
  );

/** One set of client listeners for every watcher, attached while any watches; a burst of changes is read once. */
function changeFeed(client: MatrixClient) {
  // Every name in CHANGES is one of the client's own events; the SDK types each listener by its name.
  const emitter = client as unknown as {
    on(name: string, f: () => void): void;
    off(name: string, f: () => void): void;
  };
  const watchers = new Set<() => void>();
  let queued = false;
  const changed = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      for (const watcher of watchers) watcher();
    });
  };
  return {
    changed,
    watch(watcher: () => unknown): () => void {
      const run = () => void watcher();
      if (watchers.size === 0) for (const name of CHANGES) emitter.on(name, changed);
      watchers.add(run);
      run();
      return () => {
        watchers.delete(run);
        if (watchers.size === 0) for (const name of CHANGES) emitter.off(name, changed);
      };
    },
  };
}

/** Resolves true once sync has brought the room (Element's createRoom waits the same way), false at the deadline. */
function arrived(client: MatrixClient, roomId: string): Promise<boolean> {
  if (client.getRoom(roomId) !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const onRoom = (room: Room) => room.roomId === roomId && done(true);
    const timer = setTimeout(() => done(false), ARRIVAL_MS);
    const done = (ok: boolean) => {
      clearTimeout(timer);
      client.off(ClientEvent.Room, onRoom);
      resolve(ok);
    };
    client.on(ClientEvent.Room, onRoom);
  });
}
