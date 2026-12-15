import { EventStatus, type MatrixEvent, RelationType } from "matrix-js-sdk/lib/matrix.js";
import {
  type Delivery,
  isQuickReaction,
  type Message,
  QUICK_REACTIONS,
  type QuickReaction,
  shownName,
} from "../domain/conversations.ts";
import { fileOf, inlineType } from "./attachments.ts";

export function deliveryOf(status: EventStatus | null | undefined): Delivery | null {
  if (status === EventStatus.CANCELLED) return null;
  if (status === EventStatus.NOT_SENT) return "failed";
  return status == null || status === EventStatus.SENT ? "sent" : "sending";
}

/** Redacted, or this member's redaction of it is on its way: its old content is never shown or counted. */
export const redacted = (event: MatrixEvent): boolean => event.isRedacted() || event.localRedactionEvent() !== null;

/** The message and key a quick reaction annotates; null for any other content. */
export function annotation(event: MatrixEvent): { readonly to: string; readonly key: QuickReaction } | null {
  const relation: unknown = event.getContent()["m.relates_to"];
  if (relation === null || typeof relation !== "object") return null;
  const { rel_type: type, event_id: to, key } = relation as Record<string, unknown>;
  return type === RelationType.Annotation && typeof to === "string" && isQuickReaction(key) ? { to, key } : null;
}

/**
 * The timeline's encrypted text, unreadable and deleted messages, in order, each with the quick reactions to it and
 * the message it replies to; anything else, plaintext included, or from anyone but the two people here, is left out.
 * Reactions are in the clear by design (the policy takes only the eight keys): one sent encrypted is not counted, nor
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
    if (!mine && sender !== partner) continue;
    if (event.getWireType() === "m.reaction") {
      const found = annotation(event);
      if (found === null || redacted(event) || delivery === "failed") continue;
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
