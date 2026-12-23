// One message from Tap's channel: a record write or an account's identity, numbered so it can be
// acknowledged. Tap checked the repo's signatures and structure; this checks the message's size and shape and each
// record against its lexicon before anything reaches the index, so a message the index cannot hold is refused, never
// half written. A write refused by its lexicon still drops the record's earlier copy, so nothing stale stays; the main
// page is stored as the repo holds it instead, since a missing page reads as public and its visibility must apply. One
// nested too deep to handle, or with text Postgres cannot hold, is treated the same, and of a main page only the plain
// fields that can be stored, its visibility among them. One that cannot be kept becomes a level nobody knows, which is
// the owner's alone, as without any the page would be public:
// the depth is checked before the parse, and what lies below those fields is never parsed.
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
      /** Read with the account's whole repo, not as it was written. */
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
/** Tap writes `id` first (its Go struct's first field), so an oversized message can still be acked unparsed. */
const LEADING_ID = /^\{"id":([0-9]{1,15}),/;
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

/** The event in `raw`, or why it was refused. `id` is returned whenever it could be read, so the caller can still ack. */
export function parseEvent(
  raw: string,
): { ok: true; event: TapEvent } | { ok: false; id?: number; reason: string; instead?: TapEvent } {
  if (raw.length > MAX_MESSAGE_BYTES || Buffer.byteLength(raw, "utf8") > MAX_MESSAGE_BYTES) {
    const id = Number(LEADING_ID.exec(raw)?.[1]);
    return Number.isSafeInteger(id) ? { ok: false, id, reason: "too_large" } : { ok: false, reason: "too_large" };
  }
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
    if (!isObject(r) || !isDid(r.did) || !str(r.collection, COLLECTION) || !str(r.rkey, RKEY) || !str(r.rev, TID))
      return refuse("bad_record");
    const at = { id, type: "record" as const, did: r.did as string, collection: r.collection as string };
    const key = {
      rkey: r.rkey as string,
      rev: r.rev as string,
      ...(r.live === false ? { reread: true as const } : {}),
    };
    if (r.action === "delete") return { ok: true, event: { ...at, ...key, write: { action: "delete" } } };
    if ((r.action !== "create" && r.action !== "update") || !str(r.cid, CID) || !isObject(r.record))
      return refuse("bad_write");
    if (r.record.$type !== r.collection) return refuse("type_mismatch");
    const write = {
      action: r.action === "create" ? ("create" as const) : ("update" as const),
      cid: r.cid as string,
      value: r.record,
    };
    if (tooDeep || !isStorable(r.record)) {
      const page = isMainPage(at.collection, key.rkey);
      const kept = page ? { ...write, value: plainFields(r.record) } : { action: "delete" as const };
      return { ...refuse(tooDeep ? "too_deep" : "bad_text"), instead: { ...at, ...key, write: kept } };
    }
    if (!matchesLexicon(r.collection as string, r.record)) {
      return { ...refuse("lexicon"), instead: { ...at, ...key, write: asIndexed(at.collection, key.rkey, write) } };
    }
    return { ok: true, event: { ...at, ...key, write } };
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
    const handle =
      typeof i.handle === "string" && i.handle !== "" && i.handle.length <= 253 && isStorable(i.handle)
        ? i.handle
        : null;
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
