// One message from Tap's channel: a record write or an account's identity, numbered so it can be
// acknowledged. Tap checked the repo's signatures and structure; this checks the message's size and shape and each
// record against its lexicon before anything reaches the index, so a message the index cannot hold is refused, never
// half written. A refused write still drops the record's earlier copy, so nothing stale stays; the main page is stored
// as the repo holds it instead, since a missing page reads as public and its visibility must apply. Of a main page
// nested too deep to handle, or with text Postgres cannot hold, only the plain fields that can be stored are kept, its
// visibility among them: the depth is checked before the parse, and what lies below those fields is never parsed. A
// visibility that cannot be kept, or a main page that cannot be read at all, becomes a level nobody knows, which is the
// owner's alone, as without any the page would be public.
import { fromJson } from "@unset-sh/lexicons";
import { parseDid } from "../../shared/identity/index.ts";
import { cutBelow, nestedTooDeep } from "../../utils/json-depth.ts";
import { PUBLIC_RECORDS } from "./public-records.ts";

export type TapEvent =
  | {
      readonly id: number;
      readonly type: "record";
      readonly did: string;
      readonly collection: string;
      readonly rkey: string;
      readonly rev: string;
      /**
       * Tap did not say that it saw this written. Its `live` is true for the writes of a commit it took from the network
       * (indigo 4f47add43060 cmd/tap/event_manager.go AddCommit), false for a repo it reads as a whole (resyncer.go
       * doResync), and the same when it sends an event again (event_manager.go loadEventPage). Bluesky's own client has it
       * as a required boolean (atproto packages/tap/src/types.ts).
       */
      readonly reread?: true;
      readonly write:
        | { readonly action: "create" | "update"; readonly cid: string; readonly value: object }
        | {
            readonly action: "delete";
          };
    }
  | {
      readonly id: number;
      readonly type: "identity";
      readonly did: string;
      readonly handle: string | null;
      /** Tap has not looked up the handle yet, so what is known of it stays. Null alone says that there is none. */
      readonly handleUnknown?: true;
      readonly active: boolean;
      readonly status: string;
    };

/** Only unset's own collections are indexed; Tap is filtered to them too (TAP_COLLECTION_FILTERS). */
const COLLECTION = /^sh\.unset(\.[a-zA-Z][a-zA-Z0-9]{0,62}){1,8}$/;
const RKEY = /^[A-Za-z0-9._:~-]{1,512}$/;
const TID = /^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/;
const CID = /^b[a-z2-7]{50,100}$/;
/** The largest message parsed: a record is at most 1 MiB of CBOR in a repo, and its JSON (base64 bytes) plus Tap's envelope a little more. */
export const MAX_MESSAGE_BYTES = 3 << 19;
/**
 * What stands before a record in Tap's message. Go writes a struct's fields in their order (indigo cmd/tap/types.go at
 * 4f47add4, MarshallableEvt and RecordEvt), so a message too large to parse still says which record it is about, and can
 * be acked. What a value here could not hold as it is, none of the patterns below allows.
 */
const LEADING_ID = /^\{"id":([0-9]{1,15}),/;
const LEADING_KEY =
  /^\{"id":[0-9]{1,15},"type":"record","record":\{"live":(true|false),"did":"([^"\\]+)","rev":"([^"\\]+)","collection":"([^"\\]+)","rkey":"([^"\\]+)","action":"(?:create|update)","record":\{/;
/** Longer than all of that can be: the longest DID, collection and record key together. */
const LEADING_LENGTH = 4096;
export const isMainPage = (collection: string, rkey: string) => collection === "sh.unset.actor.page" && rkey === "self";
/** The levels down to a record's own fields: the message, Tap's envelope and the record. */
const RECORD_LEVELS = 3;

/** Whether `value` is a repo's revision, a TID (atproto.com/specs/tid). */
export const isRevision = (value: unknown): value is string => typeof value === "string" && TID.test(value);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown, pattern: RegExp) => typeof value === "string" && pattern.test(value);
const isDid = (value: unknown) => typeof value === "string" && parseDid(value) !== null;

/**
 * Whether Postgres takes all text in `value`: it refuses NUL and, in jsonb, half of a surrogate pair
 * (postgresql.org/docs/18/datatype-json.html), and JSON can say both.
 */
function isStorable(value: unknown): boolean {
  if (typeof value === "string") return value.isWellFormed() && !value.includes("\0");
  if (typeof value !== "object" || value === null) return true;
  return Object.entries(value).every(([name, field]) => isStorable(name) && isStorable(field));
}

/** Whether `value` is a valid record of `collection`; one that is not public, or a value it cannot read, is not. */
function matchesLexicon(collection: string, value: object): boolean {
  const lexicon = PUBLIC_RECORDS.get(collection);
  if (lexicon === undefined) return false;
  try {
    return lexicon.$safeParse(fromJson(value)).success;
  } catch {
    return false;
  }
}

type RecordWrite = Extract<TapEvent, { type: "record" }>["write"];

/**
 * The plain fields of a main page that can be stored. A visibility that cannot be is kept as "", which names no level:
 * left out, the page would read as one that has none.
 */
function plainFields(page: object): object {
  const plain = Object.fromEntries(
    Object.entries(page).filter((field) => typeof field[1] !== "object" && isStorable(field)),
  );
  return "visibility" in page && !("visibility" in plain) ? { ...plain, visibility: "" } : plain;
}

/**
 * What the index holds of a record's version: nothing when its type is not public, its lexicon refuses it or Postgres
 * cannot hold its text, except of a main page (above).
 */
export function asIndexed(collection: string, rkey: string, write: RecordWrite): RecordWrite {
  if (write.action === "delete") return write;
  if (isMainPage(collection, rkey))
    return isStorable(write.value) ? write : { ...write, value: plainFields(write.value) };
  return isStorable(write.value) && matchesLexicon(collection, write.value) ? write : { action: "delete" };
}

type RecordKey = Pick<Extract<TapEvent, { type: "record" }>, "did" | "collection" | "rkey" | "rev">;

/** The record `r` names, when each part has the form the index holds. */
function keyOf(r: Record<string, unknown>): RecordKey | undefined {
  const { did, collection, rkey, rev } = r;
  return isDid(did) && str(collection, COLLECTION) && str(rkey, RKEY) && str(rev, TID)
    ? ({ did, collection, rkey, rev } as RecordKey)
    : undefined;
}

/**
 * What stands in for a version nobody could read: no record, or a main page only its owner may see. It has no CID, so
 * the next comparison with the PDS replaces it.
 */
const unread = ({ collection, rkey }: RecordKey): RecordWrite =>
  isMainPage(collection, rkey) ? { action: "update", cid: "", value: { visibility: "" } } : { action: "delete" };

const notLive = (live: boolean) => (live ? {} : { reread: true as const });

/** Why a message too large to parse was refused, with what its beginning says. */
function tooLarge(raw: string): { ok: false; id?: number; reason: string; instead?: TapEvent } {
  const head = raw.slice(0, LEADING_LENGTH);
  const id = Number(LEADING_ID.exec(head)?.[1]);
  if (!Number.isSafeInteger(id)) return { ok: false, reason: "too_large" };
  const [, live, did, rev, collection, rkey] = LEADING_KEY.exec(head) ?? [];
  const key = keyOf({ did, collection, rkey, rev });
  const refused = { ok: false as const, id, reason: "too_large" };
  return key === undefined
    ? refused
    : { ...refused, instead: { id, type: "record", ...key, ...notLive(live === "true"), write: unread(key) } };
}

/** The event in `raw`, or why it was refused. `id` is returned whenever it could be read, so the caller can still ack. */
export function parseEvent(
  raw: string,
): { ok: true; event: TapEvent } | { ok: false; id?: number; reason: string; instead?: TapEvent } {
  if (raw.length > MAX_MESSAGE_BYTES || Buffer.byteLength(raw, "utf8") > MAX_MESSAGE_BYTES) return tooLarge(raw);
  const tooDeep = nestedTooDeep(new TextEncoder().encode(raw));
  let message: unknown;
  try {
    message = JSON.parse(tooDeep ? cutBelow(raw, RECORD_LEVELS) : raw);
  } catch {
    return { ok: false, reason: "not_json" };
  }
  if (!isObject(message) || !Number.isSafeInteger(message.id)) return { ok: false, reason: "no_id" };
  const id = message.id as number;
  const refuse = (reason: string) => ({ ok: false as const, id, reason });
  if (message.type === "record") {
    const r = message.record;
    const key = isObject(r) ? keyOf(r) : undefined;
    if (!isObject(r) || key === undefined) return refuse("bad_record");
    const at = { id, type: "record" as const, ...key, ...notLive(r.live === true) };
    /** Refuses the write and puts `write` in place of what the index had. */
    const instead = (reason: string, write: RecordWrite) => ({ ...refuse(reason), instead: { ...at, write } });
    if (r.action === "delete") return { ok: true, event: { ...at, write: { action: "delete" } } };
    // Tap names no record when it could not read the block it verified (firehose.go, resyncer.go).
    const action: "create" | "update" | undefined =
      r.action === "create" || r.action === "update" ? r.action : undefined;
    if (action === undefined || !str(r.cid, CID) || !isObject(r.record)) return instead("bad_write", unread(key));
    const write = { action, cid: r.cid as string, value: r.record };
    if (tooDeep || !isStorable(r.record)) {
      const kept = isMainPage(key.collection, key.rkey) ? { ...write, value: plainFields(r.record) } : unread(key);
      return instead(tooDeep ? "too_deep" : "bad_text", kept);
    }
    if (r.record.$type !== key.collection)
      return instead("type_mismatch", isMainPage(key.collection, key.rkey) ? write : unread(key));
    if (!matchesLexicon(key.collection, r.record))
      return instead("lexicon", asIndexed(key.collection, key.rkey, write));
    return { ok: true, event: { ...at, write } };
  }
  if (message.type === "identity") {
    const i = message.identity;
    if (
      !isObject(i) ||
      !isDid(i.did) ||
      typeof i.is_active !== "boolean" ||
      typeof i.status !== "string" ||
      !isStorable(i.status)
    )
      return refuse("bad_identity");
    // Tap verifies a handle in both directions and says `handle.invalid`, or nothing yet, for one that does not hold.
    const verified = typeof i.handle === "string" && i.handle !== "" && i.handle !== "handle.invalid";
    const handle = verified && (i.handle as string).length <= 253 && isStorable(i.handle) ? (i.handle as string) : null;
    const unknown = i.handle === "" ? { handleUnknown: true as const } : {};
    return {
      ok: true,
      event: {
        id,
        type: "identity",
        did: i.did as string,
        handle,
        ...unknown,
        active: i.is_active,
        status: i.status.slice(0, 64),
      },
    };
  }
  return refuse("unknown_type");
}
