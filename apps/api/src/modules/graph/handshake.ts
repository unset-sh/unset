// The friend requests and answers other apps read as well (sh.unset.friendship.request and .response), each in its
// writer's own repo in the other person's inbox. This file turns them into what the rest of the graph works with, the
// fields of the records before them, and writes them. A request's key is the `requestId` of the friendship.
import { recordCid } from "@unset-sh/lexicons";
import { within } from "../../utils/within.ts";
import type { Did } from "../../shared/identity/index.ts";
import { type Asker, isEndOf, type Name, ofAttempt } from "./ended.ts";
import type { GraphPorts, Read, SpaceReading } from "./types.ts";
import {
  type Allowance,
  fail,
  field,
  FRIEND_REQUEST,
  idOf,
  INBOX,
  NOTICE,
  OK,
  type Outcome,
  REQUEST,
  RESPONSE,
  spaceOf,
  writerShare,
} from "./types.ts";

/** A request by its address and version. */
export type Ref = { readonly uri: string; readonly cid: string };
type Listed = { readonly rkey: string; readonly value: unknown; readonly cid?: string };

/** Where `asker`'s request `id` lies in `asked`'s inbox. */
const requestUri = (asker: Did, asked: Did, id: string) => `${spaceOf(asked, INBOX)}/${asker}/${REQUEST}/${id}`;
const requestRecord = (createdAt: string) => ({ $type: REQUEST, createdAt });
/** `asker`'s request `id`, made at `createdAt`: what it says never changes, so its version is known before it is sent. */
export const requestRef = async (asker: Did, asked: Did, id: string, createdAt: string): Promise<Ref> => ({
  uri: requestUri(asker, asked, id),
  cid: await recordCid(requestRecord(createdAt)),
});
/**
 * A request's own key, which is the id of the friendship it asks for. It is only its writer's: whoever was asked can ask
 * back under the same one, on purpose (https://atproto.com/specs/tid promises no more either).
 */
export const keyOf = ({ uri }: Ref) => uri.slice(uri.lastIndexOf("/") + 1);
/** Whether `refs` name another request under the key of `ref`, and not `ref` itself. */
export const isOthers = (refs: readonly Ref[], ref: Ref): boolean =>
  !isAmong(refs, ref) && refs.some((each) => keyOf(each) === keyOf(ref));
export const isAmong = (refs: readonly Ref[], { uri }: Ref): boolean => refs.some((each) => each.uri === uri);

/** The requests a member's own record of a friendship rests on. */
export const requestsOf = (record: unknown): readonly Ref[] => {
  const refs = field(record, "requests");
  if (!Array.isArray(refs)) return [];
  return refs.flatMap((ref: unknown) => {
    const [uri, cid] = [field(ref, "uri"), field(ref, "cid")];
    return typeof uri === "string" && typeof cid === "string" ? [{ uri, cid }] : [];
  });
};

/** `me`'s own request `id` to `other` among `refs`, as the other person names it. */
export const mineIn = (refs: readonly Ref[], me: Did, other: Did, id: string | undefined): readonly Ref[] =>
  id === undefined ? [] : refs.filter(({ uri }) => uri === requestUri(me, other, id));

/**
 * Whether `ref` is the very request `me`'s `record` of a friendship with `other` is about, in the version `me` sent: the
 * one noted there, or the one `me` waits on, which the record says all of. An acceptance of any other lets nobody in.
 */
export async function isAsSent(ref: Ref, record: unknown, me: Did, other: Did): Promise<boolean> {
  const refs = requestsOf(record);
  if (isOthers(refs, ref)) return false;
  const sent =
    refs.find(({ uri }) => uri === ref.uri) ??
    (await requestRef(me, other, keyOf(ref), String(field(record, "createdAt"))));
  return ref.uri === sent.uri && ref.cid === sent.cid;
}

/** `refs` for a record, each once; nothing when there are none. */
export const resting = (...refs: readonly (Ref | undefined)[]): { requests?: readonly Ref[] } => {
  const each = new Map(refs.flatMap((ref) => (ref === undefined ? [] : [[ref.uri, ref] as const])));
  return each.size === 0 ? {} : { requests: [...each.values()] };
};

/** The one of `records` with the latest `createdAt`; undefined when there are none. */
export function newestOf(records: readonly unknown[]): unknown {
  const at = (value: unknown) => Date.parse(String(field(value, "createdAt")));
  const [first, ...rest] = records;
  return rest.reduce((newest, each) => (at(each) > at(newest) ? each : newest), first);
}

/**
 * The one request of `from` to `me` that counts: the newest they left, in either form. Both forms of one attempt have the
 * same id, and then the one other apps read is taken, with `ref`.
 */
function newestRequest(me: Did, from: Did, old: Read, listed: readonly Listed[]): Read {
  const asked = listed.map(({ rkey, value, cid }) => ({
    subject: me,
    createdAt: field(value, "createdAt"),
    requestId: rkey,
    ...(cid === undefined ? {} : { ref: { uri: requestUri(from, me, rkey), cid } }),
  }));
  // Only what the lexicon has: `ref` is ours to say, and `cid` names one that has no id (./ended.ts).
  const [subject, createdAt, requestId] = ["subject", "createdAt", "requestId"].map((name) =>
    old.ok ? field(old.value, name) : undefined,
  );
  const earlier = old.ok
    ? [{ subject, createdAt, requestId, ...(typeof old.cid !== "string" ? {} : { cid: old.cid }) }]
    : [];
  const newest = newestOf([...asked, ...earlier]);
  return newest === undefined ? { ok: false, reason: "not_found" } : { ok: true, value: newest };
}

/** What `from`'s responses tell `me`, as notices: only those that name a request between the two, under its own key. */
const asNotices = (me: Did, from: Did, responses: readonly Listed[]): { readonly value: unknown }[] =>
  responses.flatMap(({ rkey, value }) => {
    const uri = field(field(value, "request"), "uri");
    const [status, createdAt] = [field(value, "status"), field(value, "createdAt")];
    const mine = uri === requestUri(me, from, rkey);
    // Someone accepts what they were asked, and not what they asked themselves.
    const kind = status === "accepted" && mine ? "friend-accepted" : status === "declined" ? "friend-ended" : undefined;
    if (kind === undefined || (!mine && uri !== requestUri(from, me, rkey))) return [];
    return [
      {
        value: {
          subject: me,
          kind,
          createdAt,
          requestId: rkey,
          peerRequestId: rkey,
          portable: true,
          ref: field(value, "request"),
        },
      },
    ];
  });

/** How long a look at someone's response waits, as it is made under a member's lock. */
export const LOOK_PATIENCE_MS = 5_000;

/** A list that was not asked for. */
const NOTHING = { ok: false as const, reason: "not_found" as const };

/**
 * Reads and writes the requests and responses. Without `portable` no member has agreed to them: none is read, each write
 * answers `scope_missing`, and the records before them say it.
 */
export function createHandshake(ports: Pick<GraphPorts, "foreign" | "portable">) {
  const portable = ports.portable === true;
  const lacking = () => Promise.resolve({ ok: false as const, failure: "scope_missing" as const });
  const foreign: GraphPorts["foreign"] = portable ? ports.foreign : { create: lacking, put: lacking, remove: lacking };

  /** What `me`'s record of a friendship with `other` rests on; a request `me` waits on is not noted there, only its id. */
  async function restsOn(me: Did, other: Did, record: unknown): Promise<readonly Ref[]> {
    const [id, createdAt] = [field(record, "requestId"), field(record, "createdAt")];
    if (!portable || field(record, "state") !== "pending" || typeof id !== "string" || typeof createdAt !== "string")
      return requestsOf(record);
    return [await requestRef(me, other, id, createdAt)];
  }

  /**
   * The request `from` left `me`, in either form, and the version of one in the earlier form; unavailable when one of them
   * could not be read.
   */
  async function readRequest(reader: SpaceReading, me: Did, from: Did, left?: Allowance): Promise<Read> {
    const space = spaceOf(me, INBOX);
    const [old, asked] = await Promise.all([
      reader.read(me, space, from, FRIEND_REQUEST, "self", left),
      portable ? reader.list(me, space, from, REQUEST, left) : NOTHING,
    ]);
    if (!asked.ok && asked.reason !== "not_found") return asked;
    if (!old.ok && old.reason !== "not_found") return old;
    // Its version names a request that has no id, which only the new records need: off, times decide as they did.
    const earlier: Read = portable || !old.ok ? old : { ok: true, value: old.value };
    const newest = newestRequest(me, from, earlier, asked.ok ? asked.records : []);
    return newest.ok && old.ok && refOf(newest.value) === undefined ? { ...newest, cid: old.cid ?? null } : newest;
  }

  /** Every notice `from` left `me`, their responses among them. */
  async function readNotices(
    reader: SpaceReading,
    me: Did,
    from: Did,
    left?: Allowance,
  ): Promise<
    | { readonly ok: true; readonly records: readonly { readonly value: unknown }[] }
    | { readonly ok: false; readonly reason: "forbidden" | "not_found" | "unavailable" }
  > {
    const space = spaceOf(me, INBOX);
    const [notices, responses] = await Promise.all([
      reader.list(me, space, from, NOTICE, left),
      portable ? reader.list(me, space, from, RESPONSE, left) : NOTHING,
    ]);
    if (!notices.ok && notices.reason !== "not_found") return notices;
    if (!responses.ok && responses.reason !== "not_found") return responses;
    if (!notices.ok && !responses.ok) return notices;
    return {
      ok: true,
      records: [
        // `portable` is ours to say as well.
        ...(notices.ok ? notices.records : []).map(({ value }) => ({
          value: { ...(value as object), portable: false },
        })),
        ...asNotices(me, from, responses.ok ? responses.records : []),
      ],
    };
  }

  /** Leaves `me`'s request `id` in `other`'s inbox. It is only ever created: one that is there is the same one. */
  async function ask(me: Did, other: Did, id: string, createdAt: string): Promise<Outcome> {
    const sent = await foreign.create(me, spaceOf(other, INBOX), REQUEST, id, requestRecord(createdAt));
    return sent.ok ? OK : fail(sent.failure);
  }

  const responseTo = (request: Ref, status: "accepted" | "declined", createdAt: string) => ({
    $type: RESPONSE,
    request: { uri: request.uri, cid: request.cid },
    status,
    createdAt,
  });

  /**
   * Accepts `request` of `other`'s. A response that is there stays, and then this is false: it may be the same one, or a
   * no that came later (`isAccepted`).
   */
  async function accept(me: Did, other: Did, request: Ref, createdAt: string): Promise<Outcome<boolean>> {
    const record = responseTo(request, "accepted", createdAt);
    const said = await foreign.create(me, spaceOf(other, INBOX), RESPONSE, keyOf(request), record);
    return said.ok ? { ok: true, value: said.value } : fail(said.failure);
  }

  /**
   * Whether the response of `me`'s that lies there accepts exactly `request`. `me`'s own sign-in may not read in another
   * person's inbox, so this takes `other`'s grant, and is unknown without it.
   */
  async function isAccepted(reader: SpaceReading, me: Did, other: Did, request: Ref): Promise<Outcome<boolean>> {
    const there = await reader.read(other, spaceOf(other, INBOX), me, RESPONSE, keyOf(request));
    if (!there.ok) return fail("pds_unreachable");
    const [status, about] = [field(there.value, "status"), field(there.value, "request")];
    const same = field(about, "uri") === request.uri && field(about, "cid") === request.cid;
    return { ok: true, value: status === "accepted" && same };
  }

  /**
   * Whether `writer` said no to one of `requests` in `owner`'s inbox, with any app; undefined when that cannot be read,
   * which takes `owner`'s grant. A response that is not there is no refusal, and one counts by the address alone. One about
   * a request of the same key by the other person took the place of whatever was said before: that is not known any more.
   */
  async function isRefused(
    reader: SpaceReading,
    owner: Did,
    writer: Did,
    requests: readonly Ref[],
  ): Promise<boolean | undefined> {
    if (!portable) return false;
    const look = async (request: Ref): Promise<boolean | undefined> => {
      const there = await reader.read(owner, spaceOf(owner, INBOX), writer, RESPONSE, keyOf(request));
      if (!there.ok) return there.reason === "not_found" ? false : undefined;
      if (field(field(there.value, "request"), "uri") !== request.uri) return undefined;
      return field(there.value, "status") === "declined";
    };
    const looks = await Promise.all(
      // One that throws could not be read either.
      // ast-grep-ignore: no-silent-catch
      requests.map((request) => within(look(request), LOOK_PATIENCE_MS, undefined).catch(() => undefined)),
    );
    return looks.includes(true) ? true : looks.includes(undefined) ? undefined : false;
  }

  /**
   * Whether `writer` left a notice in `owner`'s inbox that ends the friendship `record`, with any app; undefined when that
   * cannot be read, which takes `owner`'s grant, or where one of the notices is unreadable and may be the one.
   */
  async function isEndedByNotice(
    reader: SpaceReading,
    owner: Did,
    writer: Did,
    record: unknown,
  ): Promise<boolean | undefined> {
    const unread = { ok: false, reason: "unavailable" } as const;
    const left = await within(
      reader.list(owner, spaceOf(owner, INBOX), writer, NOTICE, writerShare()),
      LOOK_PATIENCE_MS,
      unread,
    );
    if (!left.ok) return left.reason === "not_found" ? false : undefined;
    const ends = left.records.some(({ value }) => field(value, "kind") === "friend-ended" && isEndOf(value, record));
    return ends || (left.partial === true ? undefined : false);
  }

  /** Says no, or no longer, to each of `requests`, and takes those of `me`'s own back once that is said. */
  async function decline(me: Did, other: Did, requests: readonly Ref[], createdAt: string): Promise<Outcome> {
    const space = spaceOf(other, INBOX);
    for (const request of requests) {
      const record = responseTo(request, "declined", createdAt);
      const said = await foreign.put(me, space, RESPONSE, keyOf(request), record);
      if (!said.ok) return fail(said.failure);
    }
    return takeBack(me, other, requests);
  }

  /** Deletes those of `requests` that are `me`'s own from `other`'s inbox. */
  async function takeBack(me: Did, other: Did, requests: readonly Ref[]): Promise<Outcome> {
    for (const request of requests) {
      const id = keyOf(request);
      if (request.uri !== requestUri(me, other, id)) continue;
      const removed = await foreign.remove(me, spaceOf(other, INBOX), REQUEST, id);
      if (!removed.ok) return fail(removed.failure);
    }
    return OK;
  }

  return {
    portable,
    readRequest,
    readNotices,
    restsOn,
    ask,
    accept,
    isAccepted,
    isRefused,
    isEndedByNotice,
    decline,
    takeBack,
  };
}

/** Whether one of `refs` has the key `id`, whoever's request it is. */
export const hasKey = (refs: readonly Ref[], id: unknown) => refs.some((ref) => keyOf(ref) === id);
/** That of `refs` which is the request `id` of `asker`'s. */
export const refTo = (refs: readonly Ref[], asker: Did, id: unknown) =>
  refs.find((ref) => askedBy(ref, asker) && keyOf(ref) === id);
/** Whether `me` made the request `ref` themselves. */
export const askedBy = (ref: Ref, me: Did) => ref.uri.includes(`/self/${me}/`);

/**
 * Whose request the key `id` is in `value`, a friend record of `me`'s or a yes of theirs under way: both where the two
 * asked under one key, and none where it does not say. The requests other apps read say it themselves. Without them, a
 * request that waits is the member's, a yes says what it answers, and an accepted record keeps the other person's key
 * beside its own when the member said yes (`deliver`), and none when they were told of one (`applyFriend`).
 */
function askersOf(value: unknown, me: Did, id: string): readonly Asker[] {
  const refs = requestsOf(value).filter((ref) => keyOf(ref) === id);
  if (refs.length > 0) return refs.map((ref) => (askedBy(ref, me) ? "mine" : "theirs"));
  const responseTo = field(value, "responseTo");
  if (typeof responseTo === "string") return [responseTo === id ? "theirs" : "mine"];
  if (field(value, "requestId") !== id) return [];
  const state = field(value, "state");
  if (state === "pending") return ["mine"];
  const peer = field(value, "peerRequestId");
  if (state !== "accepted" || (peer !== undefined && peer !== id)) return [];
  return [peer === undefined ? "mine" : "theirs"];
}

/** What a page calls the friendship `record` of `me`'s, or the request that waits. */
export function nameIt(record: unknown, me: Did): Required<Name> {
  const id = idOf(record) ?? "";
  const [by = "unsaid"] = askersOf(record, me, id);
  return { id, by };
}

/**
 * Whether `name` is of `value`, a friend record of `me`'s or a yes of theirs under way. One that says whose request it is
 * is of none that is another's, or that does not say: what is over is an exception, as there is nothing left to end. One
 * that says it is not known is only of what does not say it either.
 */
export function isNamed(value: unknown, name: Name, me: Did): boolean {
  if (name.id === "" ? idOf(value) !== undefined : !ofAttempt(value, name.id)) return false;
  if (name.by === undefined) return true;
  const askers = askersOf(value, me, name.id);
  if (name.by === "unsaid") return askers.length === 0;
  return askers.includes(name.by) || (askers.length === 0 && field(value, "state") === "ended");
}
export const refOf = (request: unknown): Ref | undefined => requestsOf({ requests: [field(request, "ref")] })[0];
