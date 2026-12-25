// Friendships: asking, answering and ending one, and the journal that finishes each step after a failure part way.
import { isDeepStrictEqual } from "node:util";
import type { Did } from "../../shared/identity/index.ts";
import { within } from "../../utils/within.ts";
import { PREFERENCES_COLLECTION, PREFERENCES_KEY, readPreferences } from "../../shared/records/preferences.ts";
import type { Context, Watch } from "./context.ts";
import type { Ended, Seen } from "./contracts.ts";
import {
  askedBy,
  hasKey,
  isAmong,
  isAsSent,
  isNamed,
  isOthers,
  keyOf,
  mineIn,
  LOOK_PATIENCE_MS,
  type Ref,
  refOf,
  refTo,
  requestRef,
  requestsOf,
  resting,
  nameIt,
} from "./handshake.ts";
import {
  CONFLICT,
  DONE,
  type Finished,
  besides,
  followEndedBy,
  friendEndedBy,
  friendStands,
  isAnswered,
  isEndOf,
  isEnded,
  isYesToShown,
  idShown,
  shownAs,
  fromTheirSide,
  type Name,
  nameIn,
  nameOnly,
  madeElsewhere,
  madeSince,
  ofAttempt,
  seenOf,
  STANDS,
  nameOf,
  isSeen,
  nameText,
} from "./ended.ts";
import { MEANT_PATIENCE_MS } from "./removals.ts";
import { askElsewhere, isOwnPart } from "./own-part.ts";
import type { Away } from "./place.ts";
import {
  ANSWER,
  BLOCK,
  DECLINED,
  DELIVERY,
  FOLLOW,
  FRIEND,
  FRIEND_REQUEST,
  INBOX,
  NOTICE,
  OK,
  UNREACHED,
  UNREAD_NOW,
  acceptanceEvent,
  datedBy,
  fail,
  field,
  grantGone,
  idOf,
  isUnfinished,
  requestEvent,
  sameAttempt,
  spaceOf,
  version,
  withdrawn,
  type Asked,
  type Kind,
  type Outcome,
  type Read,
  type State,
  isYesTo,
  CHANGED,
  type Changed,
  type Failure,
} from "./types.ts";

/** `record` of `me` as a page shows it: its state, with the name that ends exactly this one. */
const asShown = (state: State, record: unknown, me: Did): Asked => ({
  state,
  friendship: nameText(nameIt(record, me)),
});

/** What `me` means by the friendship they were shown (`named`), or that there is nothing to record. */
type Named = NonNullable<Seen> | "over" | "waits";
const peerOf = (record: unknown) => {
  const peerRequestId = field(record, "peerRequestId");
  return typeof peerRequestId === "string" ? { peerRequestId } : {};
};

const FRIENDS = "sh.unset.space.friends";
/** How many friendships of the earlier records one visit carries over, and how many responses it leaves again. */
/** How many friends missing from the list one visit asks about. */
const MENDED_AT_ONCE = 10;
/** How long the look under the member's lock waits. */
const AGAIN_PATIENCE_MS = 1_000;
const CARRIED_AT_ONCE = 10;
const REPEATED_AT_ONCE = 3;
/** A delivery in the member's journal. */
type Job = { readonly rkey: string; readonly value: unknown };
const OK_UNMOVED = { ok: true as const, value: false };

/** `items` from another place on each visit, so those a visit has no room for get their turn. */
const turned = <T>(items: readonly T[]): readonly T[] => {
  const from = items.length === 0 ? 0 : Date.now() % items.length;
  return [...items.slice(from), ...items.slice(0, from)];
};

/** A friend by `record`, the member's own, who is not on their friends list. */
export type Missing = { readonly other: Did; readonly record: unknown };
/** Whether that friendship is `over`, by what both sides left. */
export type Look = Missing & { readonly over: boolean };

/** That `other` accepted `request`, by their own record; `watching` is from before it was read. */
export type Acceptance = {
  readonly other: Did;
  readonly request: string;
  readonly at: string;
  /** The friendship's own id, another one where two requests crossed. */
  readonly accepted: string | undefined;
  /** The request, where they accepted the record other apps read. */
  readonly refs: readonly Ref[];
  readonly watching: Watch;
};

export function createFriendships({
  ports,
  own,
  foreign,
  members,
  now,
  reader,
  tell,
  untell,
  takeOff,
  followers: followersOf,
  ended: endings,
  blocked: hasBlocked,
  watch,
  admit,
  handshake,
}: Context) {
  const { readRequest, restsOn } = handshake;

  /**
   * Whether `me`'s friendRequests preference (sh.unset.preferences) lets `from` ask, read with `me`'s grant. Someone who
   * is `shut` out by a block is answered as if it had only taken them off the followers: a follow they made since looks
   * made to them, and counts here. Anything else would tell them of the block.
   */
  async function admits(me: Did, from: Did, shut: boolean): Promise<Outcome<boolean>> {
    const stored = await own.get(me, PREFERENCES_COLLECTION, PREFERENCES_KEY);
    if (!stored.ok) return fail(stored.failure);
    const { friendRequests } = readPreferences(stored.value?.value ?? null);
    if (friendRequests !== "followers") return { ok: true, value: friendRequests === "anyone" };
    // Read for someone shut out as well: a list that cannot be read is an answer too.
    const followers = await followersOf(me);
    if (!followers.ok) return fail(followers.failure);
    if (shut) {
      const [follow, block] = await Promise.all([own.get(from, FOLLOW, me), own.get(me, BLOCK, from)]);
      if (!follow.ok) return fail(follow.failure);
      if (!block.ok) return fail(block.failure);
      const made = field(follow.value?.value, "createdAt");
      const since = field(block.value?.value, "createdAt");
      const over = followEndedBy(await endings.between(from, me), from, me, made);
      return {
        ok: true,
        value: follow.value !== null && !over && (typeof since !== "string" || madeSince(made, since)),
      };
    }
    return { ok: true, value: followers.value.includes(from) };
  }

  /**
   * Leaves the request in `other`'s inbox, in the record other apps read, or in the one before it while those are off. A
   * member who has not agreed to the new one yet has to sign in again: until then it is not sent.
   */
  async function sendRequest(me: Did, other: Did, requestId: string, createdAt: string): Promise<Outcome> {
    const asked = await handshake.ask(me, other, requestId, createdAt);
    if (asked.ok || handshake.portable) return asked;
    const sent = await foreign.put(me, spaceOf(other, INBOX), FRIEND_REQUEST, "self", {
      $type: FRIEND_REQUEST,
      subject: other,
      requestId,
      createdAt,
    });
    return sent.ok ? OK : fail(sent.failure);
  }

  async function queue(
    me: Did,
    other: Did,
    kind: string,
    at: string,
    requestId?: string,
    responseTo?: string,
    peerRequestId?: string,
    requests: readonly Ref[] = [],
  ) {
    const key = ports.newKey();
    const value = {
      $type: DELIVERY,
      subject: other,
      kind,
      createdAt: at,
      ...version(requestId),
      ...(responseTo === undefined ? {} : { responseTo }),
      ...(peerRequestId === undefined ? {} : { peerRequestId }),
      ...resting(...requests),
    };
    const kept = await own.put(me, DELIVERY, key, value);
    return kept.ok ? { ok: true as const, key, value } : fail(kept.failure);
  }

  /**
   * Takes delivery `key` to `other` out of the journal, and keeps whose inbox its notice went to. It was the only record of
   * the notice's key, which is needed to delete it with what unset saved, also where another app left something in the same
   * inbox (../account/erasure.ts). A yes that is given up may have been sent too, its answer lost. An open private space
   * takes deletes alone: what would let someone in goes all the same.
   */
  async function deliveryOver(me: Did, other: Did, key: string, createdAt: string) {
    const kept = await own.put(me, DELIVERY, key, {
      $type: DELIVERY,
      subject: other,
      kind: "friend-notice",
      createdAt,
    });
    return kept.ok || kept.failure !== "failed" ? kept : own.remove(me, DELIVERY, key);
  }

  /**
   * Tells `did` what `job` says of the requests it names, in the records other apps read. `notice` when it names none, or
   * those records are off: then a notice says it. `contradicted`: another response of the member's lies in the place of
   * this yes, or `did` withdrew the request. `unknown`: one of the two cannot be read now. It is looked at anew each
   * time, whatever the member's own records noted before: another app may have written a no since.
   */
  async function respond(
    me: Did,
    did: Did,
    job: unknown,
    at: string,
  ): Promise<Outcome<"said" | "notice" | "contradicted" | "unknown">> {
    const [kind, requests] = [field(job, "kind"), requestsOf(job)];
    const answered = refTo(requests, did, field(job, "responseTo"));
    const unnamed = kind === "friend-ended" ? requests.length === 0 : answered === undefined;
    if (unnamed || !handshake.portable) return { ok: true, value: "notice" };
    if (kind !== "friend-accepted") {
      const said = await handshake.decline(me, did, kind === DECLINED ? [answered as Ref] : requests, at);
      return said.ok ? { ok: true, value: "said" } : said;
    }
    const withdrew = await handshake.isRefused(reader, me, did, [answered as Ref]);
    if (withdrew !== false) return { ok: true, value: withdrew === true ? "contradicted" : "unknown" };
    const made = await handshake.accept(me, did, answered as Ref, at);
    if (!made.ok) return made;
    if (made.value) return { ok: true, value: "said" };
    const same = await handshake.isAccepted(reader, me, did, answered as Ref);
    return { ok: true, value: !same.ok ? "unknown" : same.value ? "said" : "contradicted" };
  }

  /**
   * Takes back a yes that cannot be said, so the request is answered with the no that lies there. `noted`: the member's
   * record of the friendship, where it says so already, which ends as well.
   */
  async function giveUpAccepting(
    me: Did,
    did: Did,
    key: string,
    answered: string | undefined,
    at: string,
    noted: unknown,
  ): Promise<Outcome> {
    const kept = await own.put(me, ANSWER, `friend:${did}`, {
      $type: ANSWER,
      subject: did,
      kind: "friend",
      answer: "denied",
      createdAt: at,
      ...version(answered),
    });
    if (!kept.ok) return fail(kept.failure);
    const over = noted === undefined ? OK : await endFriend(me, did, noted);
    if (!over.ok) return over;
    const removed = await deliveryOver(me, did, key, at);
    return fail(removed.ok ? "failed" : removed.failure);
  }

  /**
   * A pending local write intent stays in the owner's PDS until local effects and delivery both finish. `waits`: nothing
   * failed that trying again soon would mend, but the member has to sign in again, or someone else's inbox to be read.
   */
  async function deliver(
    me: Did,
    key: string,
    value: unknown,
    asked?: Watch,
  ): Promise<{ local: Outcome; delivered: boolean; waits?: boolean }> {
    const other = field(value, "subject");
    const kind = field(value, "kind");
    const at = field(value, "createdAt");
    const requestId = idOf(value);
    const peerRequestId = field(value, "peerRequestId");
    const peer = typeof peerRequestId === "string" ? { peerRequestId } : {};
    if (!isUnfinished(value)) return { local: OK, delivered: true };
    if (
      typeof other !== "string" ||
      !other.startsWith("did:") ||
      other === me ||
      typeof at !== "string" ||
      (kind !== "friend-accepted" && kind !== "friend-ended" && kind !== DECLINED)
    ) {
      return { local: fail("failed"), delivered: false };
    }
    const did = other as Did;
    const watching = asked ?? (await watch(me, did));
    const held = await own.get(me, FRIEND, did);
    if (!held.ok) return { local: fail(held.failure), delivered: false };
    const current = held.value?.value;
    if (kind === "friend-ended") {
      const jobs = await own.list(me, DELIVERY);
      if (!jobs.ok) return { local: fail(jobs.failure), delivered: false };
      for (const job of jobs.value) {
        if (
          field(job.value, "subject") !== did ||
          field(job.value, "kind") !== "friend-accepted" ||
          !sameAttempt(job.value, requestId)
        )
          continue;
        const removed = await deliveryOver(me, did, job.rkey, at);
        if (!removed.ok) return { local: fail(removed.failure), delivered: false };
      }
    }
    if (kind === "friend-ended" && (held.value === null || sameAttempt(current, requestId))) {
      // The tombstone makes every late acceptance inert, even if the membership write must be retried.
      const ended = await own.put(me, FRIEND, did, {
        $type: FRIEND,
        subject: did,
        state: "ended",
        createdAt: at,
        ...version(requestId),
        ...resting(...(await restsOn(me, did, current))),
      });
      // Whether or not it was taken: a private space that is open to others takes none.
      const dropped = await takeOff(me, [FRIENDS], [did]);
      if (!ended.ok) return { local: fail(ended.failure), delivered: false };
      if (!dropped.ok) return { local: fail(dropped.failure), delivered: false };
    }
    // Ended since it was accepted: finishing that takes this out of the journal.
    if (kind === "friend-accepted" && (await endedMeanwhile(me, did, requestId, watching)))
      return { local: fail("failed"), delivered: false };
    let untold = true;
    if (kind === "friend-accepted" || kind === DECLINED) {
      const responseTo = field(value, "responseTo");
      const asked = typeof responseTo === "string" ? responseTo : requestId;
      untold = await untell(me, did, requestEvent(me, did, asked), at);
      const answered = await own.put(me, ANSWER, `friend:${did}`, {
        $type: ANSWER,
        subject: did,
        kind: "friend",
        answer: kind === DECLINED ? "denied" : "approved",
        createdAt: at,
        ...version(asked),
      });
      if (!answered.ok) return { local: fail(answered.failure), delivered: false };
    }
    let said: "said" | "notice" | undefined;
    if (kind === "friend-accepted") {
      const blocked = await hasBlocked(me, did);
      if (!blocked.ok) return { local: fail(blocked.failure), delivered: false };
      if (
        blocked.value ||
        (field(current, "state") === "ended" && sameAttempt(current, requestId)) ||
        (held.value !== null && !sameAttempt(current, requestId) && field(current, "state") === "accepted")
      ) {
        const removed = await deliveryOver(me, did, key, at);
        return { local: removed.ok ? OK : fail(removed.failure), delivered: false };
      }
      if (held.value !== null && !sameAttempt(current, requestId)) {
        const incoming = await readRequest(reader, me, did);
        if (!incoming.ok) return { local: fail("pds_unreachable"), delivered: false };
        const candidate =
          field(current, "state") === "ended"
            ? field(incoming.value, "subject") === me
              ? idOf(incoming.value)
              : undefined
            : await canonicalPending(me, did, current);
        if (candidate !== requestId) {
          const removed = await deliveryOver(me, did, key, at);
          return { local: removed.ok ? OK : fail(removed.failure), delivered: false };
        }
      }
      // Where other apps read it first: nobody is let in on a yes that is not there, or that a no stands in place of.
      const yes = await respond(me, did, value, at);
      if (!yes.ok) return { local: yes, delivered: false, waits: yes.failure === "scope_missing" };
      if (yes.value === "unknown") return { local: fail("pds_unreachable"), delivered: false, waits: true };
      if (yes.value === "contradicted") {
        const responseTo = field(value, "responseTo");
        const answered = typeof responseTo === "string" ? responseTo : requestId;
        const noted = field(current, "state") === "accepted" && sameAttempt(current, requestId) ? current : undefined;
        return {
          local: await giveUpAccepting(me, did, key, answered, at, noted),
          delivered: false,
        };
      }
      said = yes.value;
      const accepted = await own.put(me, FRIEND, did, {
        $type: FRIEND,
        subject: did,
        state: "accepted",
        createdAt: at,
        ...version(requestId),
        ...peer,
        // Where both asked it rests on both, so that ending it answers either.
        ...resting(
          ...(field(current, "state") === "ended" ? [] : await restsOn(me, did, current)),
          ...requestsOf(value),
        ),
      });
      if (!accepted.ok) return { local: fail(accepted.failure), delivered: false };
      const admitted = await admit(me, did, "sh.unset.space.friends", watching);
      if (!admitted.ok) return { local: fail(admitted.failure), delivered: false };
    }
    // Only ending something is held to a few seconds: the member's own part of that is done.
    const asking = <T>(call: () => Promise<T>, unasked: Awaited<T>) =>
      kind === "friend-ended" ? askElsewhere(call, unasked) : call();
    if (said === undefined) {
      const told = await asking(() => respond(me, did, value, at), UNREACHED);
      if (!told.ok) return { local: OK, delivered: false, waits: told.failure === "scope_missing" };
      said = told.value === "notice" ? "notice" : "said";
    }
    if (said === "notice") {
      const notice = {
        $type: NOTICE,
        subject: did,
        kind,
        createdAt: at,
        ...version(requestId),
        ...peer,
      };
      const sent = await asking(() => foreign.put(me, spaceOf(did, INBOX), NOTICE, key, notice), UNREACHED);
      if (!sent.ok) return { local: OK, delivered: false };
    }
    if (kind === "friend-ended" && sameAttempt(current, requestId)) {
      const withdrawn = await asking(() => foreign.remove(me, spaceOf(did, INBOX), FRIEND_REQUEST, "self"), UNREACHED);
      if (!withdrawn.ok && withdrawn.failure !== "failed") return { local: OK, delivered: false };
    }
    // The journal is all that says that the request's notice is still there.
    if (!untold) return { local: OK, delivered: false };
    const removed = await deliveryOver(me, did, key, at);
    if (!removed.ok) return { local: fail(removed.failure), delivered: false };
    if (kind === "friend-accepted") await tell(did, "friend_accepted", me, acceptanceEvent(me, did, requestId));
    return { local: OK, delivered: true };
  }

  /**
   * Whether either of the two ended the friendship `requestId`, or one that is not known yet, and it is unfinished, besides
   * what the decision under way settles.
   */
  const endedMeanwhile = async (
    me: Did,
    other: Did,
    requestId: string | undefined,
    { settles }: Pick<Watch, "settles"> = {},
  ): Promise<boolean> =>
    besides(await endings.between(me, other), settles).some(
      (each) => each.action === "end_friendship" && ofAttempt({ requestId }, each.attempt),
    );

  /** Ends the friendship or request `record` is about, and no other made meanwhile (`deliver` compares). */
  async function endFriend(me: Did, other: Did, record: unknown, among?: readonly Job[]): Promise<Outcome> {
    const jobs = among === undefined ? await own.list(me, DELIVERY) : { ok: true as const, value: among };
    if (!jobs.ok) return fail(jobs.failure);
    const accepting = jobs.value.find(
      (record) => field(record.value, "subject") === other && field(record.value, "kind") === "friend-accepted",
    );
    if (record === undefined && !accepting) return OK;
    // An acceptance begun after the last friendship ended is of a newer one.
    const over = record === undefined || field(record, "state") === "ended";
    const current = over ? (accepting?.value ?? record) : record;
    const requestId = idOf(current);
    const existing = jobs.value.find(
      (record) =>
        field(record.value, "subject") === other &&
        field(record.value, "kind") === "friend-ended" &&
        sameAttempt(record.value, requestId),
    );
    if (existing) return settle(me, existing.rkey, existing.value);
    if (field(current, "state") === "ended") return OK;
    const job = await queue(
      me,
      other,
      "friend-ended",
      now(),
      requestId,
      undefined,
      typeof field(current, "peerRequestId") === "string" ? String(field(current, "peerRequestId")) : requestId,
      // A yes that was said before the friendship was noted is taken back as well.
      [...(await restsOn(me, other, current)), ...requestsOf(accepting?.value)],
    );
    if (!job.ok) {
      // A private space that is open to others takes no record, and that keeps nobody on the list. Tried again either way.
      await takeOff(me, [FRIENDS], [other]);
      return job;
    }
    return settle(me, job.key, job.value);
  }

  /**
   * The same for all there is between the two when the member ends it: `record`, and each approval still in the journal,
   * which may be of a request that crossed the member's own and so have another id. What tells of an earlier end is sent.
   * `name`: all that is known of what the member meant. Where `record` is over or gone, an approval of another friendship
   * is not theirs to end. So the approvals go before the record: tried again, it would no longer say that they were meant.
   */
  async function endEvery(me: Did, other: Did, record: unknown, name?: Name): Promise<Outcome> {
    const listed = await own.list(me, DELIVERY);
    if (!listed.ok) return fail(listed.failure);
    const jobs = listed.value.filter(({ value }) => field(value, "subject") === other);
    const of = (kind: string) => jobs.filter(({ value }) => field(value, "kind") === kind);
    const over = record === undefined || field(record, "state") === "ended";
    const isMeant = ({ value }: Job) => !over || name === undefined || isNamed(value, name, me);
    const [approvals, ends] = [of("friend-accepted").filter(isMeant), of("friend-ended")];
    const ended = new Set([idOf(over ? (approvals[0]?.value ?? record) : record)]);
    for (const approval of approvals) {
      if (ended.has(idOf(approval.value))) continue;
      const also = await endFriend(me, other, undefined, [approval, ...ends]);
      if (!also.ok) return also;
      ended.add(idOf(approval.value));
    }
    const done = await endFriend(me, other, record, [...approvals, ...ends]);
    if (!done.ok) return done;
    for (const { rkey, value } of ends) {
      if (ended.has(idOf(value))) continue;
      const sent = await settle(me, rkey, value);
      if (!sent.ok) return sent;
    }
    return OK;
  }

  async function settle(me: Did, key: string, value: unknown, asked?: Watch): Promise<Outcome> {
    const { local, delivered } = await deliver(me, key, value, asked);
    // The port logs its own failure; the graph job's look at everyone finds the delivery anyway.
    // ast-grep-ignore: no-silent-catch
    if ((!local.ok || !delivered) && !isOwnPart()) await ports.pending?.(me).catch(() => undefined);
    return local;
  }

  /** Crossing requests choose the same attempt only after explicit acceptance, regardless of delivery order. */
  async function canonicalPending(me: Did, other: Did, current: unknown, asked?: Read): Promise<string | undefined> {
    const mine = idOf(current);
    const incoming = asked ?? (await readRequest(reader, me, other));
    if (!incoming.ok || field(incoming.value, "subject") !== me) return mine;
    const theirs = idOf(incoming.value);
    const answered = await own.get(me, ANSWER, `friend:${other}`);
    if (!answered.ok) return mine;
    if (
      answered.value !== null &&
      isAnswered(answered.value.value, incoming.value, now()) &&
      String(field(answered.value.value, "createdAt")) < String(field(current, "createdAt"))
    )
      return mine;
    return mine !== undefined && theirs !== undefined ? [mine, theirs].sort()[0] : mine;
  }

  /**
   * What `other`'s own record says of the request `me` waits on, read with their grant: the notice that tells may be lost,
   * with a data server or a repo that was moved. It writes nothing, so no lock is needed. Null when they did not accept.
   */
  async function readAcceptance(me: Did, other: Did, request: string): Promise<Acceptance | null> {
    if (!(await ports.isMember(other))) return null;
    // Taken first: what they end after their record was read is not in it.
    const watching = await watch(me, other);
    const held = await own.get(other, FRIEND, me);
    const record = held.ok ? held.value?.value : undefined;
    const at = field(record, "createdAt");
    if (typeof at !== "string" || field(record, "state") !== "accepted" || !ofAttempt(record, request)) return null;
    const noted = requestsOf(record);
    const refs = mineIn(noted, me, other, request);
    // What they accepted, or were accepted for, is a request of their own under the same key.
    if (refs.length === 0 && hasKey(noted, request)) return null;
    return { other, request, at, accepted: idOf(record), refs, watching };
  }

  /**
   * Brings `me`'s side in line with what `readAcceptance` found, under their lock. That may be old by now: nothing
   * changes unless `me` still waits on that request and neither ended anything since. Answers whether it did.
   */
  async function applyAcceptance(me: Did, acceptance: Acceptance): Promise<Outcome<boolean | "waits">> {
    const { other, request, at, accepted, refs, watching } = acceptance;
    const held = await own.get(me, FRIEND, other);
    if (!held.ok) return fail(held.failure);
    const waits = field(held.value?.value, "state") === "pending" && idOf(held.value?.value) === request;
    if (!waits || !(await watching.unchanged())) return { ok: true, value: false };
    for (const ref of refs) if (!(await isAsSent(ref, held.value?.value, me, other))) return { ok: true, value: false };
    return applyFriend(me, other, "friend-accepted", at, accepted, request, refs, watching);
  }

  /**
   * Compares `me`'s friends list with their own records, which say who belongs on it: a write may have failed in between.
   * Whoever is there without a friendship goes. Whoever is `missing` is put back once it is known that neither ended it
   * (`lookFor`, `putBack`), which takes other people's servers. Whoever the member blocked, with another app too, is a
   * friend no more, so lifting that block brings nobody back.
   */
  async function mendFriends(me: Did): Promise<Outcome<{ moved: boolean; missing: readonly Missing[] }>> {
    const [records, listed] = [await own.list(me, FRIEND), await members.list(me, FRIENDS)];
    if (!records.ok) return fail(records.failure);
    if (!listed.ok) return fail(listed.failure);
    const friends = new Map(
      records.value
        .filter(({ value }) => field(value, "state") === "accepted")
        .map(({ rkey, value }) => [rkey, value] as const),
    );
    const strays = listed.value.filter((did) => !friends.has(did));
    if (strays.length > 0) {
      const removed = await takeOff(me, [FRIENDS], strays);
      if (!removed.ok) return fail(removed.failure);
    }
    const there = new Set(listed.value);
    const missing = [...friends].flatMap(([did, record]) => (there.has(did) ? [] : [{ other: did as Did, record }]));
    return { ok: true, value: { moved: strays.length > 0, missing } };
  }

  /** Whether either of the two ended the friendship `record`, with any app; undefined while that cannot be read. */
  async function isOver(me: Did, other: Did, record: unknown, patience: number): Promise<boolean | undefined> {
    const requests = requestsOf(record);
    const looks = Promise.all([
      handshake.isRefused(reader, me, other, requests),
      handshake.isRefused(reader, other, me, requests),
      handshake.isEndedByNotice(reader, me, other, record),
      handshake.isEndedByNotice(reader, other, me, record),
      isOverFor(other, me, record),
    ]);
    const found: readonly (boolean | undefined)[] = await within<readonly (boolean | undefined)[]>(looks, patience, [
      undefined,
    ]);
    return found.includes(true) ? true : found.includes(undefined) ? undefined : false;
  }

  /**
   * What other people's servers say of some of `missing`, asked at once and without the member's lock. One that does not
   * answer is asked again on its own time (`away`), so each visit goes on with those after it. `more`: some are left.
   */
  async function lookFor(
    me: Did,
    missing: readonly Missing[],
    away: Away,
  ): Promise<{ readonly looks: readonly Look[]; readonly more: boolean }> {
    const due = turned(missing.filter(({ other }) => !away.waits(other)));
    const now = due.slice(0, MENDED_AT_ONCE);
    const looks = await Promise.all(
      now.map(async ({ other, record }): Promise<Look | undefined> => {
        const over = await away.ask(other, async () => {
          const said = await isOver(me, other, record, LOOK_PATIENCE_MS);
          return said === undefined ? fail("pds_unreachable") : { ok: true, value: said };
        });
        return over.ok ? { other, record, over: over.value } : undefined;
      }),
    );
    const known = looks.filter((look) => look !== undefined);
    // Where none is known and none could be noted either, the next visit would only ask the same again.
    const goesOn = known.length > 0 || now.some(({ other }) => away.waits(other));
    return { looks: known, more: due.length > now.length && goesOn };
  }

  /**
   * Whether `owner`'s own record says that the friendship `record` is over; undefined when that cannot be read, or it says
   * something else than unset writes. That there is none says nothing of an ending.
   */
  async function isOverFor(owner: Did, me: Did, record: unknown): Promise<boolean | undefined> {
    const unread = { ok: false, failure: "pds_unreachable" } as const;
    const held = await within(own.get(owner, FRIEND, me), LOOK_PATIENCE_MS, unread);
    if (!held.ok) return undefined;
    if (held.value === null) return false;
    const theirs = held.value.value;
    const state = field(theirs, "state");
    if (state !== "ended") return state === "accepted" || state === "pending" ? false : undefined;
    // One without an id may be of this friendship as well.
    return isEndOf(theirs, record) || (idOf(theirs) === undefined && idOf(record) !== undefined ? undefined : false);
  }

  /**
   * Under the member's lock: ends the friendships that `looks` found over, and puts the other friends back on the list.
   * The looks may be old by now, so all of it is read again before anyone is let in. That has little time: their servers
   * answered a moment ago. Nor is anyone whose friendship either ends meanwhile, or who is erased (`admit`).
   */
  async function putBack(me: Did, looks: readonly Look[]): Promise<Outcome<boolean>> {
    const again = await Promise.all(
      looks.map(async (look) => {
        const watching = await watch(me, look.other);
        const over = look.over || (await isOver(me, look.other, look.record, AGAIN_PATIENCE_MS));
        return { ...look, over, watching };
      }),
    );
    let moved = false;
    for (const { other, record, watching, over } of again) {
      const held = await own.get(me, FRIEND, other);
      if (!held.ok) return fail(held.failure);
      // Another friendship by now, or none: the next visit looks at that one.
      if (!isDeepStrictEqual(held.value?.value, record)) continue;
      if (friendEndedBy(await endings.between(me, other), me, other, record)) continue;
      const blocked = await hasBlocked(me, other);
      if (!blocked.ok) return fail(blocked.failure);
      if (blocked.value || over === undefined) continue;
      if (over) {
        const done = await endFriend(me, other, record);
        if (!done.ok) return done;
        moved = true;
        continue;
      }
      const added = await admit(me, other, FRIENDS, watching);
      // Refused: one of the two ended something meanwhile, or is erased. The next visit looks again.
      if (!added.ok && added.failure !== "failed") return fail(added.failure);
      moved ||= added.ok;
    }
    return { ok: true, value: moved };
  }

  /**
   * What a response other apps read says of `me`'s record, as the notice it stands for: an acceptance of the request `me`
   * waits on names the friendship as both do where two requests crossed, and a no to it ends no friendship. Null when it
   * accepts another version of the request than `me` sent, and when it is about one under the same key that is not of this
   * friendship. A no to any version counts: it only ever takes access away.
   */
  async function noticeOf(
    me: Did,
    other: Did,
    kind: "friend-accepted" | "friend-ended",
    id: string,
    ref: Ref,
  ): Promise<Outcome<{ kind: string; requestId: string } | null>> {
    const held = await own.get(me, FRIEND, other);
    if (!held.ok) return fail(held.failure);
    const current = held.value?.value;
    if (kind === "friend-accepted" && !(await isAsSent(ref, current, me, other))) return { ok: true, value: null };
    if (kind === "friend-ended" && isOthers(await handshake.restsOn(me, other, current), ref))
      return { ok: true, value: null };
    const waits = field(current, "state") === "pending" && idOf(current) === id;
    if (!waits) return { ok: true, value: { kind, requestId: id } };
    if (kind === "friend-ended") return { ok: true, value: { kind: DECLINED, requestId: id } };
    // Their record is under the same id only if this knows whether their request crossed.
    const asked = await readRequest(reader, me, other);
    if (!asked.ok && asked.reason === "unavailable") return fail("pds_unreachable");
    return {
      ok: true,
      value: { kind, requestId: (await canonicalPending(me, other, current, asked)) ?? id },
    };
  }

  /**
   * The ids of the requests that `me`'s side with `other` stands on now: what a notice has to name to change it. Where
   * there is no record yet, those of an acceptance that has begun.
   */
  async function attemptsWith(me: Did, other: Did): Promise<Outcome<ReadonlySet<string>>> {
    const held = await own.get(me, FRIEND, other);
    if (!held.ok) return fail(held.failure);
    let standing: readonly unknown[] = [held.value?.value];
    if (held.value === null) {
      const jobs = await own.list(me, DELIVERY);
      if (!jobs.ok) return fail(jobs.failure);
      standing = jobs.value.map(({ value }) => value).filter((job) => field(job, "subject") === other);
    }
    const ids = standing.flatMap((record) => [
      idOf(record),
      field(record, "peerRequestId"),
      ...requestsOf(record).map(keyOf),
    ]);
    return { ok: true, value: new Set(ids.filter((id) => typeof id === "string")) };
  }

  /**
   * Accepts `request` of `other`'s in the record other apps read, where they are friends already by earlier records, and
   * notes it. True when it was for this friendship.
   */
  async function carryResponse(me: Did, other: Did, request: unknown): Promise<Outcome<boolean>> {
    const [ref, id] = [refOf(request), idOf(request)];
    if (ref === undefined || id === undefined) return { ok: true, value: false };
    const held = await own.get(me, FRIEND, other);
    if (!held.ok) return fail(held.failure);
    const record = held.value?.value;
    if (field(record, "state") !== "accepted" || !ofAttempt(record, id)) return { ok: true, value: false };
    const requests = requestsOf(record);
    // One under the key of a request noted already is not accepted unasked, whoever's that is.
    if (hasKey(requests, id) || (await endedMeanwhile(me, other, idOf(record)))) return { ok: true, value: true };
    const said = await handshake.accept(me, other, ref, now());
    // They stay friends by the earlier records, and it is carried over once the member has signed in again.
    if (!said.ok) return said.failure === "scope_missing" ? { ok: true, value: true } : said;
    const kept = await own.put(me, FRIEND, other, {
      ...(record as object),
      ...resting(...requests, ref),
    });
    return kept.ok ? { ok: true, value: true } : fail(kept.failure);
  }

  /**
   * Has `me`'s friendships stand in the records other apps read, with `me`'s own grant alone. One only the earlier records
   * hold gets its request from whoever asked; their friend accepts it on their own visit (`carryResponse`). A few of the
   * responses are left again on each visit: they may be lost, with a data server that was moved. True when one was carried.
   */
  async function carryOver(me: Did): Promise<Outcome<boolean>> {
    if (!handshake.portable) return OK_UNMOVED;
    const [records, answers] = [await own.list(me, FRIEND), await own.list(me, ANSWER)];
    if (!records.ok) return fail(records.failure);
    if (!answers.ok) return fail(answers.failure);
    const friends = records.value.filter(({ value }) => field(value, "state") === "accepted");
    const approved = (other: string, record: unknown) =>
      answers.value.some(
        ({ rkey, value }) =>
          rkey === `friend:${other}` && field(value, "answer") === "approved" && ofAttempt(record, idOf(value) ?? ""),
      );
    const bare = friends.filter(
      ({ rkey, value }) => requestsOf(value).length === 0 && idOf(value) !== undefined && !approved(rkey, value),
    );
    let carried = false;
    for (const { rkey, value } of turned(bare).slice(0, CARRIED_AT_ONCE)) {
      const other = rkey as Did;
      const [id, createdAt] = [idOf(value) as string, String(field(value, "createdAt"))];
      if (await endedMeanwhile(me, other, id)) continue;
      const asked = await handshake.ask(me, other, id, createdAt);
      if (!asked.ok && asked.failure === "scope_missing") return OK_UNMOVED;
      // One the data server will not take holds up nobody else.
      if (!asked.ok && asked.failure === "failed") continue;
      if (!asked.ok) return asked;
      const ref = await requestRef(me, other, id, createdAt);
      const kept = await own.put(me, FRIEND, other, { ...(value as object), ...resting(ref) });
      if (!kept.ok) return fail(kept.failure);
      carried = true;
    }
    const said = friends.flatMap(({ rkey, value }) =>
      requestsOf(value)
        .filter((ref) => !askedBy(ref, me))
        .map((ref) => ({ other: rkey as Did, ref, at: String(field(value, "createdAt")) })),
    );
    for (const { other, ref, at } of turned(said).slice(0, REPEATED_AT_ONCE)) {
      if (await endedMeanwhile(me, other, undefined)) continue;
      const again = await handshake.accept(me, other, ref, at);
      if (!again.ok && again.failure === "scope_missing") return { ok: true, value: carried };
      if (!again.ok && again.failure !== "failed") return again;
    }
    return { ok: true, value: carried };
  }

  /** Ends the friendship `me`'s record still has with someone they blocked, where another app made the block. */
  async function endBlocked(me: Did, other: Did): Promise<Outcome> {
    const held = await own.get(me, FRIEND, other);
    if (!held.ok) return fail(held.failure);
    return held.value === null || field(held.value.value, "state") === "ended"
      ? OK
      : endEvery(me, other, held.value.value);
  }

  /** Asks `other` to be friends; the friendship holds once they approve, and the member's side waits as pending. */
  async function ask(me: Did, other: Did, { settles }: Watch): Promise<Outcome<Asked>> {
    const blocked = await hasBlocked(me, other);
    if (!blocked.ok) return fail(blocked.failure);
    if (blocked.value) return fail("blocked");
    // As for a follow, a request to someone who blocked the member looks sent and waits on the member's side, also after
    // an unblock. It is sent as anyone else's, by the same reads and writes, so nothing that fails tells them of the block:
    // their inbox hides a blocked writer, and nobody is notified (`tell`). With their grant gone it goes on.
    const blockedBy = await hasBlocked(other, me);
    if (!blockedBy.ok && !grantGone(blockedBy.failure)) return fail(blockedBy.failure);
    const held = await own.get(me, FRIEND, other);
    if (!held.ok) return fail(held.failure);
    let value = held.value?.value;
    // `other` ended it, and the member's record does not say so yet: asking begins a new one, as after an ended one.
    const over = friendEndedBy(besides(await endings.between(me, other), settles), me, other, value);
    let state = over ? "ended" : field(value, "state");
    if (state === "accepted") return { ok: true, value: asShown("accepted", value, me) };
    if (state === "pending") {
      const request = idOf(value);
      const found = request === undefined ? null : await readAcceptance(me, other, request);
      const accepted = found === null ? { ok: true as const, value: false } : await applyAcceptance(me, found);
      if (!accepted.ok) return accepted;
      if (accepted.value === true) return { ok: true, value: { state: "accepted" } };
      if (found !== null) {
        // Their yes may have been followed by a no, which ended this request: asking begins a new one then too.
        const after = await own.get(me, FRIEND, other);
        if (!after.ok) return fail(after.failure);
        value = after.value?.value;
        state = field(value, "state");
      }
    }
    const pendingRecord = (requestId: string, createdAt: string) => ({
      $type: FRIEND,
      subject: other,
      state: "pending",
      requestId,
      createdAt,
    });
    const shut = blockedBy.ok && blockedBy.value;
    const discovered = await reader.discoverInbox(other);
    if (!discovered.ok) return fail(discovered.reason === "unavailable" ? "pds_unreachable" : "inbox_missing");
    if (discovered.space !== spaceOf(other, INBOX)) return fail("inbox_missing");
    // Refused up front when `other`'s preference can be read; their inbox hides it anyway when it cannot.
    const open = await admits(other, me, shut);
    if (!open.ok && !grantGone(open.failure)) return fail(open.failure);
    if (open.ok && !open.value) return fail("requests_closed");
    // The portable pending record precedes delivery. Retrying never creates a different attempt.
    if (state === "ended") {
      const revoked = await takeOff(me, [FRIENDS], [other]);
      if (!revoked.ok) return fail(revoked.failure);
      // One they turned down still lies there. While these records are off there is none.
      const old = await handshake.takeBack(me, other, requestsOf(value));
      if (!old.ok && (handshake.portable || old.failure !== "scope_missing")) return old;
    }
    const pending = state === "pending";
    const requestId = pending ? (idOf(value) ?? ports.newKey()) : ports.newKey();
    const createdAt =
      pending && typeof field(value, "createdAt") === "string" ? String(field(value, "createdAt")) : now();
    const record = pendingRecord(requestId, createdAt);
    const kept = await own.put(me, FRIEND, other, record);
    if (!kept.ok) return fail(kept.failure);
    const sent = await sendRequest(me, other, requestId, createdAt);
    if (!sent.ok) return sent;
    // One from before a block they lifted stays hidden, so it is not announced either.
    const answer = pending ? await own.get(other, ANSWER, `friend:${me}`) : null;
    if (answer?.ok !== true || !isAnswered(answer.value?.value, { requestId, createdAt }, now()))
      await tell(other, "friend_request", me, requestEvent(other, me, requestId));
    return { ok: true, value: asShown("pending", record, me) };
  }

  /**
   * Withdraws a request or ends a friendship the member ended: `other` off the list, then their own records, which tells
   * the other account. The list first, as a private space that is open to others takes no record (docs/protocol/spaces.md).
   * `other` still has it as accepted until they read that, so it stands (`settling`) until their records say the same
   * (`settleEnd`). One another app made since is not ended.
   */
  async function finishEnd(ended: Ended, offList: () => Promise<Outcome>): Promise<Outcome<Finished>> {
    const { actor: me, other } = ended;
    const declined = ended.record?.declined === true;
    const off = await offList();
    // As in `finishUnfollow`: an acceptance on its way would otherwise land after this found none.
    const settled = await own.refuseLate(me);
    if (!settled.ok) return fail(settled.failure);
    if (!off.ok) return off;
    const said = declined ? await finishNo(ended) : OK;
    if (!said.ok) return said;
    const held = await own.get(me, FRIEND, other);
    if (!held.ok) return fail(held.failure);
    const record = held.value?.value;
    const state = field(record, "state");
    const name = nameOnly(ended.record);
    // A no is to the request, not to what the member has with them besides, such as a request of their own.
    if (declined && ended.record?.at === "" && state !== "ended" && !isSeen(record, ended.record)) return DONE;
    // The member named the one they ended, unread, and it is not this one: that stays, and the visit lists them again.
    if (!declined && name !== undefined && record !== undefined && state !== "ended" && !isNamed(record, name, me))
      return DONE;
    if (state !== "ended" && madeElsewhere(record, ended)) {
      // Its record stays for the member to say, and nobody stays on the list for it: the other person may have written
      // the date or the id in it.
      const off = await takeOff(me, [FRIENDS], [other]);
      if (!off.ok) return fail(off.failure);
      await endings.update(ended, { state: "conflict", attempt: null });
      return CONFLICT;
    }
    const done = await endEvery(me, other, record, name);
    if (!done.ok) return done;
    // An earlier try may have ended the record and got no further.
    const asked = state === "pending" || state === "ended";
    const event = requestEvent(other, me, idOf(record));
    if (asked && !(await askElsewhere(() => untell(other, me, event, ended.askedAt), true))) return fail("failed");
    // With the member's own record gone, the other person may still have the friendship.
    const attempt = record === undefined ? name?.id : idOf(record);
    if (attempt === undefined || !(await ports.isMember(other))) return DONE;
    const theirs = await askElsewhere(() => own.get(other, FRIEND, me), UNREACHED);
    if (theirs.ok && !holds(theirs.value?.value, attempt, ended)) return DONE;
    // They accepted, so a request of their own that crossed this one is spent, and is not there to be answered later.
    const spent = await spend(me, other);
    if (!spent.ok) return spent;
    return (await endings.update(ended, { state: "settling", attempt })) ? STANDS : fail("failed");
  }

  /** Takes `other` off the member's friends. A no to a request takes off only whom a yes let in (`finishNo`). */
  const unfriend = ({ actor: me, other, record }: Ended): Promise<Outcome> =>
    record?.declined === true && record.at === "" ? Promise.resolve(OK) : takeOff(me, [FRIENDS], [other]);

  /**
   * The no of `ended` (./removals.ts `decline`): the request is answered with it, and a yes from before it is taken back
   * wherever it got to, as ending that friendship does. A yes to another request is taken back only where the one the no
   * is to is there: the other one is gone then.
   */
  async function finishNo(ended: Ended): Promise<Outcome> {
    const { actor: me, other, askedAt } = ended;
    const listed = await own.list(me, DELIVERY);
    if (!listed.ok) return fail(listed.failure);
    const jobs = listed.value.filter(({ value }) => field(value, "subject") === other);
    const left = await readRequest(reader, me, other);
    const shown = ended.record?.request;
    // Only reading it tells whether a request without an id is still the one that was shown, so the no waits until then.
    const hasNoId = shown !== undefined && idShown(shown) === undefined;
    if (hasNoId && !left.ok && left.reason !== "not_found")
      return fail(left.reason === "unavailable" ? "pds_unreachable" : "failed");
    const lies = left.ok && shown !== undefined && shownAs(left) === shown;
    const isToAnother = ({ value }: Job) => shown !== undefined && !isYesToShown(value, shown);
    const approvals = jobs.filter(
      (job) =>
        isYesTo(job.value, other) && !madeSince(field(job.value, "createdAt"), askedAt) && (lies || !isToAnother(job)),
    );
    const ends = jobs.filter(({ value }) => field(value, "kind") === "friend-ended");
    if (approvals.length > 0) {
      const off = await takeOff(me, [FRIENDS], [other]);
      if (!off.ok) return fail(off.failure);
    }
    // Taking back a yes notes a no to what it was to, so the no to the request that is there comes after.
    const before = await takeBackYes(me, ended, approvals.filter(isToAnother), ends);
    if (!before.ok) return before;
    const noted = await own.get(me, ANSWER, `friend:${other}`);
    if (!noted.ok) return fail(noted.failure);
    const last = field(noted.value?.value, "createdAt");
    // One noted since is of this no as well, or of what they asked later: not where the request it is to is still there.
    const isNoted =
      typeof last === "string" &&
      !madeSince(askedAt, last) &&
      !(lies && idOf(noted.value?.value) !== nameOf(left.ok ? left.value : undefined));
    // A no by its time alone could be to a later one, so there is none to a request without an id that is gone.
    const replaced = (left.ok || hasNoId) && shown !== undefined && !lies;
    if (!replaced && !isNoted) {
      const no =
        shown === undefined
          ? await noToAll(me, other, left, askedAt, field(approvals[0]?.value, "responseTo"))
          : await noToShown(me, other, left, askedAt, shown);
      if (!no.ok) return no;
      const answered = await own.put(me, ANSWER, `friend:${other}`, no.value);
      if (!answered.ok) return fail(answered.failure);
    }
    return takeBackYes(
      me,
      ended,
      approvals.filter((job) => !isToAnother(job)),
      ends,
    );
  }

  /** Takes back each of `approvals`, wherever it got to, for the no of `ended`. */
  async function takeBackYes(me: Did, ended: Ended, approvals: readonly Job[], ends: readonly Job[]): Promise<Outcome> {
    if (approvals.length === 0) return OK;
    const { other } = ended;
    const held = await own.get(me, FRIEND, other);
    if (!held.ok) return fail(held.failure);
    const record = held.value?.value;
    for (const approval of approvals) {
      // Said to a request, it took over the record another app made, which is for the member to decide about.
      const takesOver =
        ended.record?.at !== "" &&
        field(record, "state") !== "ended" &&
        madeElsewhere(record, ended) &&
        sameAttempt(record, idOf(approval.value)) &&
        idOf(record) !== field(approval.value, "responseTo");
      // The notice and the place on the list come after that record, so without it nobody heard of the yes, but for a
      // response, which the no replaces: it is then a no like any other.
      const noted = field(record, "state") === "accepted" && sameAttempt(record, idOf(approval.value));
      const over =
        takesOver || !noted
          ? await turnInto(me, other, approval)
          : await endFriend(me, other, undefined, [approval, ...ends]);
      if (!over.ok) return over;
    }
    return OK;
  }

  /** Says no where `approval` said yes, and ends nothing else. */
  async function turnInto(me: Did, other: Did, approval: Job): Promise<Outcome> {
    const responseTo = field(approval.value, "responseTo");
    const id = typeof responseTo === "string" ? responseTo : undefined;
    const job = await queue(me, other, DECLINED, now(), id, id, id, requestsOf(approval.value));
    if (!job.ok) return job;
    const said = await settle(me, job.key, job.value);
    if (!said.ok) return said;
    const over = await deliveryOver(me, other, approval.rkey, now());
    return over.ok ? OK : fail(over.failure);
  }

  /**
   * A no to all `other` asked until `askedAt`, and by name to the one in `me`'s inbox: from before, or `accepted` in vain.
   * What told of that one is taken back before it is answered, as nobody looks for it after.
   */
  async function noToAll(
    me: Did,
    other: Did,
    left: Read,
    askedAt: string,
    accepted: unknown,
  ): Promise<Outcome<Readonly<Record<string, unknown>>>> {
    const lies = left.ok && field(left.value, "subject") === me ? left.value : undefined;
    const meant =
      !madeSince(field(lies, "createdAt"), askedAt) || (accepted !== undefined && nameOf(lies) === accepted);
    const request = meant ? lies : undefined;
    if (request !== undefined && !(await untell(me, other, requestEvent(me, other, idOf(request)), askedAt)))
      return fail("failed");
    return {
      ok: true,
      value: {
        $type: ANSWER,
        subject: other,
        kind: "friend",
        answer: "denied",
        createdAt: askedAt,
        until: askedAt,
        ...version(nameOf(request)),
      },
    };
  }

  /** A no to the one request `shown`; one that has an id also while `left`, what `other` left in the inbox, cannot be read. */
  async function noToShown(
    me: Did,
    other: Did,
    left: Read,
    askedAt: string,
    shown: string,
  ): Promise<Outcome<Readonly<Record<string, unknown>>>> {
    const id = idShown(shown) ?? (left.ok ? nameOf(left.value) : undefined);
    if ((id !== undefined || left.ok) && !(await untell(me, other, requestEvent(me, other, id), askedAt)))
      return fail("failed");
    return {
      ok: true,
      value: {
        $type: ANSWER,
        subject: other,
        kind: "friend",
        answer: "denied",
        createdAt: askedAt,
        ...version(id),
      },
    };
  }

  /** The yes of `me`'s to `other` that is under way; null for none. */
  async function approving(me: Did, other: Did): Promise<Outcome<{ readonly yes: unknown } | null>> {
    const jobs = await own.list(me, DELIVERY);
    if (!jobs.ok) return fail(jobs.failure);
    const yes = jobs.value.find(({ value }) => isYesTo(value, other));
    return { ok: true, value: yes === undefined ? null : { yes: yes.value } };
  }

  /** Whether the request `other` left in `me`'s inbox is the one `shown`. */
  async function isThere(me: Did, other: Did, shown: string): Promise<Outcome<boolean>> {
    const left = await readRequest(reader, me, other);
    if (!left.ok && left.reason !== "not_found")
      return fail(left.reason === "unavailable" ? "pds_unreachable" : "failed");
    return { ok: true, value: left.ok && shownAs(left) === shown };
  }

  /** Marks the request `other` left in `me`'s inbox as answered, with a no. */
  async function spend(me: Did, other: Did): Promise<Outcome> {
    const left = await askElsewhere(() => readRequest(reader, me, other), UNREAD_NOW);
    if (!left.ok) return left.reason === "unavailable" ? fail("pds_unreachable") : OK;
    const kept = await own.put(me, ANSWER, `friend:${other}`, {
      $type: ANSWER,
      subject: other,
      kind: "friend",
      answer: "denied",
      createdAt: now(),
      ...version(idOf(left.value)),
    });
    return kept.ok ? OK : fail(kept.failure);
  }

  /** Whether the other person's `record` has the friendship `attempt` that `ended` is about, still accepted. */
  const holds = (record: unknown, attempt: string, ended: Ended) => {
    const name = nameOnly(ended.record);
    const meant = name?.id === attempt ? fromTheirSide(name) : { id: attempt };
    return field(record, "state") === "accepted" && isNamed(record, meant, ended.other);
  };

  const see = async (me: Did, other: Did): Promise<Seen | undefined> => {
    const held = await own.get(me, FRIEND, other);
    return held.ok ? seenOf(held.value?.value) : undefined;
  };

  /**
   * What `me` ends by ending `friendship`, which they were shown: "over" when that is done already. Nothing when they have
   * another one with `other` by now, which they have not seen, or do not say which one they mean. While their server is away, or their record is gone, only
   * the name is known, and `finishEnd` ends nothing else. It says less than an ending that is not finished yet, so it does
   * not take the place of one: "waits" when that one covers it.
   */
  async function named(me: Did, other: Did, friendship: string): Promise<Outcome<Named, Failure | Changed>> {
    // ast-grep-ignore: no-silent-catch
    const reading = own.get(me, FRIEND, other).catch(() => undefined);
    const held = await within(reading, MEANT_PATIENCE_MS, undefined);
    const record = held?.ok === true ? held.value?.value : undefined;
    const shown = nameIn(friendship);
    if (shown === undefined) return CHANGED;
    const name = { at: "", ...shown };
    if (record !== undefined && !isNamed(record, shown, me)) return CHANGED;
    if (record !== undefined && field(record, "state") !== "ended") return { ok: true, value: seenOf(record) ?? name };
    // ast-grep-ignore: no-silent-catch
    const rows = await endings.between(me, other).catch(() => undefined);
    if (rows === undefined) return fail("failed");
    const before = rows.filter(isEnded).find((each) => each.action === "end_friendship" && each.actor === me);
    // Settling, `me`'s side is done, and a yes under way by now is to a newer request.
    if (before === undefined || before.state === "settling")
      return { ok: true, value: record === undefined ? name : "over" };
    const meant = before.record;
    const declined = meant?.declined === true;
    // The friendship shown is over, and what is left to do is what the earlier press began.
    if (record !== undefined)
      return { ok: true, value: (declined || nameOnly(meant) === undefined ? seenOf(record) : meant) ?? name };
    // A no is to a request of theirs, and to no other friendship; nor does one name say anything of another.
    const covers = meant?.id === shown.id && (declined ? shown.by !== "mine" : meant.by === shown.by);
    if ((declined || nameOnly(meant) !== undefined) && !covers) return UNREACHED;
    return { ok: true, value: declined ? "waits" : (meant ?? "waits") };
  }

  /** Ends the side of the friend whose friendship someone else ended, for a notice that did not. */
  async function settleEnd(ended: Ended): Promise<Outcome<Finished>> {
    const { actor, other: me, attempt, askedAt } = ended;
    const held = await own.get(me, FRIEND, actor);
    if (!held.ok) return fail(held.failure);
    if (attempt === null || !holds(held.value?.value, attempt, ended)) return DONE;
    const applied = await applyFriend(me, actor, "friend-ended", askedAt, attempt);
    return applied.ok ? DONE : applied;
  }

  /** Whether the two are friends by `me`'s own records. A yes of `me`'s still under way is `graph.ts`'s to take back. */
  async function befriended(me: Did, other: Did): Promise<Outcome<boolean>> {
    const held = await own.get(me, FRIEND, other);
    if (!held.ok) return fail(held.failure);
    // A no settles nothing, so what an earlier end still waits for counts.
    const over = await endings.between(me, other);
    return { ok: true, value: friendStands(over, me, other, held.value?.value) };
  }

  /**
   * Takes a request `other` left for one that `me`'s friendship with them has answered, so it is not there again after.
   * What told of it goes first: answered, the request is not looked at again.
   */
  async function settleRequest(me: Did, other: Did, request: unknown): Promise<Outcome> {
    const at = now();
    if (!(await untell(me, other, requestEvent(me, other, idOf(request)), at))) return fail("failed");
    const kept = await own.put(me, ANSWER, `friend:${other}`, {
      $type: ANSWER,
      subject: other,
      kind: "friend",
      answer: "approved",
      createdAt: at,
      ...version(nameOf(request)),
    });
    return kept.ok ? OK : fail(kept.failure);
  }

  /**
   * Answers the friend request the member was `shown` (./ended.ts `shownAs`). `sync` first brings their records up to date
   * from the inbox. Where that request is withdrawn, answered or replaced by now, or a yes is to one that the member's own
   * preference hides, it is `friendship_changed` and nothing is written about what lies there. Answered, the request is no
   * longer waiting, so its pointer goes too; a new request from them is announced again.
   */
  async function answer(
    me: Did,
    other: Did,
    approved: boolean,
    shown: string,
    sync: (me: Did, other: Did) => Promise<Outcome<readonly { readonly value: unknown }[]>>,
    watching: Watch,
  ): Promise<Outcome<undefined, Failure | Changed>> {
    if (me === other) return fail("self");
    const blocked = await hasBlocked(me, other);
    if (!blocked.ok) return fail(blocked.failure);
    if (blocked.value) return fail("blocked");
    const synced = await sync(me, other);
    if (!approved) {
      // Their yes to the member's own request may have come after the page was drawn: a no is to a request, and ends no
      // friendship. It is said even when their server is away, and the member's own records are not.
      const friends = await befriended(me, other);
      if (!friends.ok) return friends;
      if (friends.value) return fail("already_friends");
    }
    if (!synced.ok) return synced;
    // Before it is read: a request that comes later is not the one answered.
    const answeredAt = now();
    const incoming = await readRequest(reader, me, other);
    if (incoming.ok ? shownAs(incoming) !== shown : incoming.reason === "not_found") return CHANGED;
    if (!incoming.ok) return fail(incoming.reason === "unavailable" ? "pds_unreachable" : "failed");
    const at = field(incoming.value, "createdAt");
    if (field(incoming.value, "subject") !== me || typeof at !== "string") return fail("failed");
    const incomingId = idOf(incoming.value);
    if (withdrawn(synced.value, me, incomingId) || (await endedMeanwhile(me, other, incomingId, watching)))
      return CHANGED;
    const held = await own.get(me, FRIEND, other);
    if (!held.ok) return fail(held.failure);
    const current = held.value?.value;
    if (field(current, "state") === "ended" && sameAttempt(current, incomingId)) return CHANGED;
    const prior = await own.get(me, ANSWER, `friend:${other}`);
    if (!prior.ok) return fail(prior.failure);
    const priorValue = prior.value?.value;
    const already = isAnswered(priorValue, incoming.value, now());
    if (already && field(priorValue, "answer") !== (approved ? "approved" : "denied")) return CHANGED;
    const requestId =
      field(current, "state") === "pending" && incomingId !== undefined && idOf(current) !== undefined
        ? [incomingId, idOf(current) as string].sort()[0]
        : field(current, "state") === "accepted"
          ? idOf(current)
          : incomingId;
    const kind = approved ? "friend-accepted" : DECLINED;
    const jobs = await own.list(me, DELIVERY);
    if (!jobs.ok) return fail(jobs.failure);
    const existing = jobs.value.find(
      (record) =>
        field(record.value, "subject") === other &&
        field(record.value, "kind") === kind &&
        sameAttempt(record.value, approved ? requestId : incomingId),
    );
    // A yes that is under way has to be taken back first (./removals.ts `decline`).
    if (!approved && jobs.value.some(({ value }) => isYesTo(value, other))) return fail("failed");
    // Said again after an answer that was lost, a yes stands whatever the preference says by now. One that waits for the
    // member's word (`settles`) is given anew.
    const repeated = (existing !== undefined || already) && watching.settles === undefined;
    if (approved && !repeated) {
      const open = await admits(me, other, false);
      if (!open.ok) return open;
      if (!open.value) return CHANGED;
    }
    if (existing) return settle(me, existing.rkey, existing.value, watching);
    if (already)
      return (await untell(me, other, requestEvent(me, other, incomingId), answeredAt)) ? OK : fail("failed");
    // Journal the user's decision before any access or notification writes; the worker can finish it after a crash.
    const createdAt = now();
    const ref = refOf(incoming.value);
    const request = ref === undefined ? [] : [ref];
    const job = await queue(
      me,
      other,
      kind,
      createdAt,
      approved ? requestId : incomingId,
      incomingId,
      incomingId,
      request,
    );
    if (!job.ok) return job;
    const answered = await own.put(me, ANSWER, `friend:${other}`, {
      $type: ANSWER,
      subject: other,
      kind: "friend",
      answer: approved ? "approved" : "denied",
      createdAt,
      ...version(incomingId),
    });
    if (!answered.ok) return fail(answered.failure);
    return settle(me, job.key, job.value, watching);
  }

  /**
   * The requests an accepted friendship notes. One that is accepted in the earlier record names none; the member's own
   * is sent once more then, while `current` still says when it was made, and stays as it is where it lies already.
   */
  async function restingOn(
    me: Did,
    other: Did,
    current: unknown,
    refs: readonly Ref[],
  ): Promise<Outcome<readonly Ref[]>> {
    const noted = [...requestsOf(current), ...refs];
    const [id, createdAt] = [idOf(current), field(current, "createdAt")];
    const waits = field(current, "state") === "pending" && id !== undefined && typeof createdAt === "string";
    if (!handshake.portable || noted.length > 0 || !waits) return { ok: true, value: noted };
    const asked = await handshake.ask(me, other, id, createdAt);
    if (asked.ok) return { ok: true, value: [await requestRef(me, other, id, createdAt)] };
    // Without the permission, or where the data server will not take it, the friendship stands on the earlier records.
    return asked.failure === "scope_missing" || asked.failure === "failed" ? { ok: true, value: [] } : asked;
  }

  /**
   * `from` left word in `me`'s inbox that a friendship is over: `ending`, a refusal or a notice. When another app wrote
   * that, unset still has them as friends on `from`'s side, whose own sign-in may not read what they left in this inbox,
   * and whose list lets `me` read elsewhere. So it is recorded as ended by them (./ended.ts): it holds at once, and their
   * own visit, asked for here, brings their records and list in line. Only for the friendship `ending` is about.
   */
  async function endTheirs(
    from: Did,
    me: Did,
    ending: {
      readonly requestId?: string;
      readonly peerRequestId?: string;
      readonly createdAt: string;
    },
  ): Promise<void> {
    if (!(await ports.isMember(from))) return;
    const { requestId: id, createdAt: at } = ending;
    const known = (await endings.between(from, me)).some(
      (each) => each.action === "end_friendship" && each.actor === from && ofAttempt({ requestId: id }, each.attempt),
    );
    if (known) return;
    const held = await within(own.get(from, FRIEND, me), LOOK_PATIENCE_MS, UNREACHED);
    const record = held.ok ? held.value?.value : undefined;
    const named = isEndOf(ending, record) || hasKey(requestsOf(record), id);
    if (held.ok && !(field(record, "state") === "accepted" && named)) return;
    // Unread, a record without an id is known by its date alone: what they made after `ending` is another one.
    const unread = id === undefined ? undefined : { at, id };
    await endings.begin({
      actor: from,
      other: me,
      actions: ["end_friendship"],
      askedAt: id === undefined ? at : now(),
      records: { end_friendship: held.ok ? seenOf(record) : unread },
    });
    // The port logs its own failure, and `begin` asked for a visit as well.
    // ast-grep-ignore: no-silent-catch
    await ports.pending?.(from).catch(() => undefined);
  }

  /** Whether it changed the member's side. `waits`: a yes that counts once both people's responses can be read. */
  async function applyFriend(
    me: Did,
    from: Did,
    kind: string,
    sentAt: string,
    requestId?: string,
    peerRequestId?: string,
    refs: readonly Ref[] = [],
    asked?: Watch,
  ): Promise<Outcome<boolean | "waits">> {
    const watching = asked ?? (await watch(me, from));
    // `from` chose the date.
    const at = datedBy(sentAt, now());
    const held = await own.get(me, FRIEND, from);
    if (!held.ok) return fail(held.failure);
    if (held.value === null) {
      if (kind !== "friend-ended") return { ok: true, value: false };
      // The notice may have been read before the member's records went, so it brings none back: a request it ends is
      // passed over for the notice itself (`withdrawn`). Only an acceptance begun and not yet applied needs the record.
      const jobs = await own.list(me, DELIVERY);
      if (!jobs.ok) return fail(jobs.failure);
      const accepting = jobs.value.some(
        ({ value }) =>
          field(value, "subject") === from &&
          field(value, "kind") === "friend-accepted" &&
          sameAttempt(value, requestId),
      );
      if (!accepting) return { ok: true, value: false };
    }
    const current = held.value?.value;
    const created = field(current, "createdAt");
    let matches = held.value === null || sameAttempt(current, requestId);
    if (
      !matches &&
      requestId !== undefined &&
      peerRequestId !== undefined &&
      field(current, "state") === "pending" &&
      idOf(current) === peerRequestId &&
      (kind === "friend-accepted" || kind === "friend-ended")
    )
      matches = true;
    // A peer may withdraw its original request before learning the canonical crossing identity. An ended record matches
    // too: taking away the access may have failed after it was written.
    if (
      !matches &&
      kind === "friend-ended" &&
      requestId !== undefined &&
      ["accepted", "ended"].includes(String(field(current, "state"))) &&
      field(current, "peerRequestId") === requestId
    )
      matches = true;
    if (!matches || (requestId === undefined && (typeof created !== "string" || created > at))) {
      return { ok: true, value: false };
    }
    if (kind === "friend-ended" || kind === DECLINED) {
      if (kind === DECLINED && field(current, "state") !== "pending") return { ok: true, value: false };
      // Before the member's own record says so, as an ending is applied only once.
      if (field(current, "state") !== "ended")
        await endTheirs(from, me, {
          createdAt: at,
          ...version(requestId),
          ...(peerRequestId === undefined ? {} : { peerRequestId }),
        });
      // Of two requests that crossed they may have refused one while the member accepted the other. The no holds for both,
      // so that yes is taken back through the journal: by it they would become friends on their side alone.
      const yes = requestsOf(current).some((ref) => askedBy(ref, from) && !isAmong(refs, ref));
      if (kind === "friend-ended" && refs.length > 0 && field(current, "state") === "accepted" && yes) {
        const over = await endFriend(me, from, current);
        return over.ok ? { ok: true, value: true } : over;
      }
      const ended = await own.put(me, FRIEND, from, {
        $type: FRIEND,
        subject: from,
        state: "ended",
        createdAt: at,
        ...version(idOf(current) ?? requestId),
        ...peerOf(current),
        ...resting(...(await restsOn(me, from, current))),
      });
      // As in `deliver`, whether or not it was taken.
      const dropped = await takeOff(me, [FRIENDS], [from]);
      if (!ended.ok) return fail(ended.failure);
      return dropped.ok ? { ok: true, value: true } : fail(dropped.failure);
    }
    if (field(current, "state") === "ended" || (await endedMeanwhile(me, from, requestId, watching)))
      return { ok: true, value: false };
    const blocked = await hasBlocked(me, from);
    if (!blocked.ok) return fail(blocked.failure);
    if (blocked.value) return { ok: true, value: false };
    // Read again on each visit. Whoever is missing from the list is put back by `mendFriends`, which looks for a no first.
    const noted = requestsOf(current);
    const known = refs.every((ref) => isAmong(noted, ref));
    if (field(current, "state") === "accepted" && known) return { ok: true, value: true };
    // Either may have said no since with another app: whatever told of this yes, a notice or their own record, may be older.
    // The member's own no lies in the other inbox. While one of the two cannot be read, nobody is let in.
    const requests = [...(await restsOn(me, from, current)), ...refs];
    const [theirs, mine] = await Promise.all([
      handshake.isRefused(reader, me, from, requests),
      handshake.isRefused(reader, from, me, requests),
    ]);
    if (theirs === true) {
      const no = field(current, "state") === "pending" ? DECLINED : "friend-ended";
      const over = await applyFriend(me, from, no, now(), idOf(current) ?? requestId, peerRequestId, requests);
      return over.ok ? { ok: true, value: false } : over;
    }
    if (mine === true) {
      const over = await endFriend(me, from, current);
      return over.ok ? { ok: true, value: false } : over;
    }
    if (theirs === undefined || mine === undefined) return { ok: true, value: "waits" };
    const asRecorded = await restingOn(me, from, current, refs);
    if (!asRecorded.ok) return asRecorded;
    // Read again it is the same friendship, by the date and the ids it had.
    const again = field(current, "state") === "accepted" && typeof created === "string";
    const ownId = idOf(current);
    const accepted = await own.put(me, FRIEND, from, {
      $type: FRIEND,
      subject: from,
      state: "accepted",
      createdAt: again ? datedBy(created, now()) : at,
      ...version(requestId),
      // The member's own request, where the acceptance has another id: ending either ends this.
      ...(ownId === undefined || ownId === requestId ? peerOf(current) : { peerRequestId: ownId }),
      ...resting(...asRecorded.value),
    });
    if (!accepted.ok) return fail(accepted.failure);
    const added = await admit(me, from, "sh.unset.space.friends", watching);
    return added.ok ? { ok: true, value: true } : fail(added.failure);
  }

  return {
    ask,
    unfriend,
    finishEnd,
    see,
    named,
    settleEnd,
    answer,
    applyFriend,
    readAcceptance,
    applyAcceptance,
    mendFriends,
    lookFor,
    putBack,
    endBlocked,
    deliver,
    noticeOf,
    attemptsWith,
    carryResponse,
    carryOver,
    sendRequest,
    approving,
    isThere,
    settleRequest,
  };
}

export type Friendships = ReturnType<typeof createFriendships>;

/** Whether `one` and `other` are friends: both sides accepted. A side that cannot be read counts as not friends. */
export async function areFriends(
  side: (me: Did, other: Did, kind: Kind) => Promise<Outcome<State>>,
  one: Did,
  other: Did,
): Promise<boolean> {
  const sides = await Promise.all([side(one, other, "friend"), side(other, one, "friend")]);
  return sides.every((read) => read.ok && read.value === "accepted");
}
