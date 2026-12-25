// The member's inbox space: reading what others left there, and bringing the member's own records up to date from it.
import { within } from "../../utils/within.ts";
import type { Did } from "../../shared/identity/index.ts";
import { PREFERENCES_COLLECTION, PREFERENCES_KEY, readPreferences } from "../../shared/records/preferences.ts";
import { ALL_LISTS, type Blocks } from "./blocks.ts";
import type { Context, Watch } from "./context.ts";
import type { AdmittingList, LeftAdmission, Ended } from "./contracts.ts";
import { type Ref, refOf } from "./handshake.ts";
import {
  friendStands,
  DONE,
  type Finished,
  followsSince,
  isAnswered,
  isEnded,
  lostFollowers,
  nameOf,
  ofAttempt,
  settledBy,
  shownAs,
  STANDS,
  unnamed,
} from "./ended.ts";
import type { Acceptance, Friendships, Missing } from "./friendships.ts";
import { type Away, awayFrom, type Stopped } from "./place.ts";
import { NOTICE_MS } from "./follows.ts";
import {
  ANSWER,
  DECLINED,
  DELIVERY,
  FOLLOW,
  FRIEND,
  INBOX,
  NOTICE_KINDS,
  OK,
  UNREAD,
  endingsFirst,
  every,
  fail,
  field,
  followEvent,
  grantGone,
  idOf,
  isUnfinished,
  sameAttempt,
  spaceOf,
  withdrawn,
  type Notice,
  type NoticeKind,
  writerShare,
  type Outcome,
  type Read,
  type Request,
  type SpaceReading,
  stateOf,
  isYesTo,
} from "./types.ts";

/** How many inbox writers are named, and read, at once. */
const READ_BATCH = 8;

/**
 * How long one inbox read starts new batches of writers, and how long it then applies what they left. With
 * PAGE_PATIENCE_MS and the askers' names (modules/graph), a page load stays below the web's 30 s for a request.
 */
const READ_BUDGET_MS = 8_000;

/** When a follow the member could not be told of is told of again. */
const TELL_AGAIN_MS = 10 * 60_000;

/** How long a page load waits for one batch of writers; a host slower than that is left to `reconcile`. */
export const PAGE_PATIENCE_MS = 5_000;

/** How long a view of one relationship waits for the other account's host; a slower one is left to `reconcile`. */
export const SYNC_PATIENCE_MS = 3_000;

/** The most writers one read takes, so what they left fits in memory (150 MB at `writerShare` each). */
const MOST_WRITERS = 1_000;

/**
 * How many of a writer's notices of each kind one read applies, newest first. Each costs calls to the member's PDS, and
 * the newest ones hold where two people stand: the older ones are history.
 */
const NOTICES_OF_A_KIND = 5;

type Stored = { readonly value: unknown };

/** What one writer left: their friend request and notices. `unread` when some of it could not be read. */
type Left = {
  readonly writer: Did;
  readonly request: Read;
  readonly notices: readonly Stored[];
  readonly unread: boolean;
};
/** Writers named together after the cursor `from`, all of them in `names`; the blocked ones were not read. */
type Batch = { readonly from: string | undefined; readonly names: readonly Did[]; readonly writers: readonly Left[] };
/** What one read of the inbox in `space` took; `cursor` asks for the rest. */
export type Fetched = {
  readonly space: string;
  readonly batches: readonly Batch[];
  readonly cursor: string | undefined;
};

/** The fields the inbox uses, so a record's other content is not held while the rest is read. */
function used(value: unknown): Readonly<Record<string, unknown>> {
  const fields = ["subject", "kind", "createdAt", "requestId", "peerRequestId", "portable", "ref", "cid"];
  return Object.fromEntries(fields.map((name) => [name, field(value, name)]));
}
const usedOf = (read: Read): Read => (read.ok ? { ...read, value: used(read.value) } : read);

/**
 * What a visit to the inbox found. `later`: a notice waits on a host that could not be reached, and nothing else sees to
 * it (./place.ts). `unread`: a writer
 * could not be read. `cursor`: where to go on, when writers are left.
 */
type Settled = {
  readonly requests: Request[];
  readonly notices: Notice[];
  readonly later: boolean;
  readonly unread: boolean;
  readonly cursor?: string;
};

/** The notices that only take away. */
const ENDINGS: ReadonlySet<unknown> = new Set(["friend-ended", "follow-ended", "follower-removed", DECLINED]);

/** Of `fetched` only what takes away: no request either. The rest stays in the inbox for a later visit. */
export const endingsIn = (fetched: Fetched): Fetched => ({
  ...fetched,
  batches: fetched.batches.map((batch) => ({
    ...batch,
    writers: batch.writers.map((left) => ({
      ...left,
      request: { ok: false, reason: "not_found" },
      notices: left.notices.filter(({ value }) => ENDINGS.has(field(value, "kind"))),
    })),
  })),
});

/**
 * The notices of one writer worth applying, in the order they were left but endings first: the newest few of each kind,
 * and the newest of each that names one of `attempts`, so that no number of others keeps it from being read.
 */
function newest<T extends Stored>(records: readonly T[], attempts: ReadonlySet<string>): T[] {
  const at = ({ value }: T) => String(field(value, "createdAt"));
  const latestFirst = [...records].sort((a, b) => (at(a) < at(b) ? 1 : -1));
  const kept = new Set(
    NOTICE_KINDS.flatMap((kind) =>
      latestFirst.filter(({ value }) => field(value, "kind") === kind).slice(0, NOTICES_OF_A_KIND),
    ),
  );
  for (const kind of NOTICE_KINDS)
    for (const attempt of attempts) {
      const naming = latestFirst.find(
        ({ value }) => field(value, "kind") === kind && [idOf(value), field(value, "peerRequestId")].includes(attempt),
      );
      if (naming !== undefined) kept.add(naming);
    }
  return endingsFirst(records.filter((record) => kept.has(record)));
}

/**
 * What `reconcile` answers; `place` is what the next one goes on from (./place.ts), and `againMs` when a list has to be
 * looked at once more, or a server asked again.
 */
export type Visit = Outcome<string | null> & { readonly place?: string; readonly againMs?: number };

/** The same of the part that reads the inbox; `stopped` is where, when writers are left. */
type Part = Outcome<string | null> & { readonly stopped?: Stopped; readonly missing?: readonly Missing[] };

/** What `reconcile` sent before it reads the inbox. */
type Sent = {
  /** Whether the host of the member's account serves it; the visit only takes away while it does not. */
  readonly active: boolean;
  readonly space: string;
  /** Whom the member still waits on, and with which request. */
  readonly waiting: readonly { readonly other: Did; readonly request: string }[];
  readonly delivered: boolean;
  readonly pending: boolean;
  /** Something waits for a new sign-in, or for someone else's: it is looked at again within the hour. */
  readonly waits: boolean;
};

export function createInbox(
  {
    ports,
    own,
    members,
    takeOff,
    now,
    reader,
    visit,
    ended,
    blocked: hasBlocked,
    followers: followersOf,
    watch,
    watchFrom,
    admit,
    tell,
    handshake,
  }: Context,
  friendships: Friendships,
  blocks: Blocks,
) {
  const { everyBlocked, everyMuted } = blocks;
  const { readNotices, readRequest } = handshake;
  const { applyFriend, deliver, endBlocked, sendRequest } = friendships;
  /**
   * Brings the member's records in line with one notice from `from`, sent at `at`. Answers whether the notice is one
   * this version knows and that matches something the member did; any other is ignored, as the lexicon says. A
   * notice older than the record it would change is history (a friendship ended, then made again) and changes nothing,
   * so reading the inbox again is safe.
   */
  async function apply(
    me: Did,
    from: Did,
    kind: unknown,
    at: string,
    requestId?: string,
    peerRequestId?: string,
    ref?: Ref,
    until?: number,
    away?: Away,
  ): Promise<Outcome<boolean | "later" | "quiet" | "waits">> {
    if (ref !== undefined && requestId !== undefined && (kind === "friend-accepted" || kind === "friend-ended")) {
      const notice = await friendships.noticeOf(me, from, kind, requestId, ref);
      if (!notice.ok) return notice;
      if (notice.value === null) return { ok: true, value: false };
      const applied = await applyFriend(me, from, notice.value.kind, at, notice.value.requestId, requestId, [ref]);
      return applied.ok && applied.value === true && notice.value.kind === DECLINED
        ? { ok: true, value: "quiet" }
        : applied;
    }
    if (kind === "friend-accepted" || kind === "friend-ended" || kind === DECLINED) {
      return applyFriend(me, from, kind, at, requestId, peerRequestId);
    }
    if (kind === "follow-ended") return followEnded(me, from, at, away, until);
    const held = await own.get(me, FOLLOW, from);
    if (!held.ok) return fail(held.failure);
    const created = field(held.value?.value, "createdAt");
    if (held.value === null || typeof created !== "string" || created > at) return { ok: true, value: false };
    if (kind === "follow-accepted") {
      // The date stays the member's: an ending knows the follow by it.
      const put = await own.put(me, FOLLOW, from, {
        $type: FOLLOW,
        subject: from,
        state: "accepted",
        createdAt: created,
      });
      return put.ok ? { ok: true, value: true } : fail(put.failure);
    }
    if (kind === "follower-removed") {
      const removed = await own.remove(me, FOLLOW, from);
      return removed.ok ? { ok: true, value: true } : fail(removed.failure);
    }
    return { ok: true, value: false };
  }

  const readFollow = async (from: Did, to: Did) => {
    const held = await own.get(from, FOLLOW, to);
    return held.ok ? held : fail(held.failure);
  };

  /**
   * Takes `from` off the member's followers once their follow ended at `at`, which `end` does at once unless the
   * member's grant was gone. Follows need no answer, so the follower's own record says whether the notice is history:
   * an accepted follow made again since keeps them listed, one still pending or without a date does not. An unreachable host fails, so the notice is read again; any other
   * read failure, such as a grant that is gone, changes nothing. "later" leaves the notice for the next visit, without
   * holding up the rest of it. `known`: what says that the follow of then is gone (`settleUnfollow`).
   *
   * They may follow again while they are being taken off, so their record is read once more after that. Unread, they
   * stay off: nobody is let in on a follow that nobody saw. That this is still to be seen is on record then, and the
   * visit that reads it lists them again.
   *
   * Anyone may leave such a notice, and the server that is asked is theirs. So one from somebody who is not listed, and
   * whose follow did not end here either, asks it nothing, and a server is not waited for past `until`. One that did
   * not answer is asked again when `away` says.
   */
  async function followEnded(
    me: Did,
    from: Did,
    at: string,
    away = awayFrom(me),
    until = Date.now() + READ_BUDGET_MS,
    known?: Ended,
  ): Promise<Outcome<boolean | "later">> {
    const late = fail("pds_unreachable");
    const theirFollow = () =>
      away.ask(from, async () => {
        const left = until - Date.now();
        return left <= 0 ? late : within(readFollow(from, me), left, late);
      });
    const watching = await watch(me, from);
    const listed = await members.list(me, "sh.unset.space.followers");
    if (!listed.ok) return fail(listed.failure);
    const wasListed = listed.value.includes(from);
    if (known === undefined && !wasListed && !lostFollowers(await ended.of(me), me).has(from))
      return { ok: true, value: false };
    const theirs = await theirFollow();
    if (!theirs.ok && (known === undefined || theirs.failure === "pds_unreachable"))
      return { ok: true, value: theirs.failure === "pds_unreachable" ? "later" : false };
    if (theirs.ok && followsSince(theirs.value?.value, at))
      return known === undefined || known.attempt === null || wasListed
        ? { ok: true, value: false }
        : followsAgain(me, from, watchFrom(me, from, known.attempt));
    const dropped = await takeOff(me, ["sh.unset.space.followers"], [from]);
    if (!dropped.ok) return dropped;
    const again = await theirFollow();
    if (!again.ok) {
      if (again.failure !== "pds_unreachable") return { ok: true, value: true };
      if (wasListed) await seeLater(me, from, at, watching);
      return { ok: true, value: "later" };
    }
    if (!followsSince(again.value?.value, at)) return { ok: true, value: true };
    return followsAgain(me, from, watching);
  }

  /** Lists `from` again for a follow that is there, unless either ended anything since `watching` was taken. */
  async function followsAgain(me: Did, from: Did, watching: Watch): Promise<Outcome<true>> {
    const blocked = await hasBlocked(me, from);
    if (!blocked.ok) return fail(blocked.failure);
    if (blocked.value || !(await watching.unchanged())) return { ok: true, value: true };
    const restored = await admit(me, from, "sh.unset.space.followers", watching);
    return restored.ok ? { ok: true, value: true } : fail(restored.failure);
  }

  /**
   * Records that `from`, whose follow ended at `at`, is off the member's list and may follow again: as their own ending
   * of it, which waits for the member's visit, with what had ended by then (`Watch`). One that either ended since stands.
   */
  async function seeLater(me: Did, from: Did, at: string, { since }: Watch): Promise<void> {
    // The port logs its own failure; the look at everyone who has something unfinished finds it anyway.
    // ast-grep-ignore: no-silent-catch
    await ports.pending?.(me).catch(() => undefined);
    const held = (await ended.between(from, me))
      .filter(isEnded)
      .find((each) => each.actor === from && each.action === "unfollow");
    if (held !== undefined) {
      if (held.state === "settling") await ended.update(held, { state: "settling", attempt: since });
      return;
    }
    // Whoever wrote the notice chose its time.
    const today = now();
    const askedAt = Date.parse(at) <= Date.parse(today) ? at : today;
    const begun = await ended.begin({ actor: from, other: me, actions: ["unfollow"], askedAt, since });
    if (begun === null || !begun.kept) return;
    for (const each of begun.ended) await ended.update(each, { state: "settling", attempt: begun.since });
    await begun.finished();
  }

  /**
   * Takes whoever unfollowed the member off their list, where the follower's own request could not. It stands while their
   * server does not answer.
   */
  async function settleUnfollow(known: Ended, away: Away): Promise<Outcome<Finished>> {
    const applied = await followEnded(known.other, known.actor, known.askedAt, away, undefined, known);
    if (!applied.ok) return applied;
    if (applied.value !== "later") return DONE;
    return away.has(known.actor) ? STANDS : fail("pds_unreachable");
  }

  /** Whether both still want what `admission` gives, by their records; someone chosen is wanted until taken off. */
  async function wanted({ owner, person, list, stale }: LeftAdmission, away: Away): Promise<Outcome<boolean | "away">> {
    if (stale) return { ok: true, value: false };
    if (list === "sh.unset.space.chosen") return { ok: true, value: true };
    if (list === "sh.unset.space.friends") {
      const held = await own.get(owner, FRIEND, person);
      return held.ok ? { ok: true, value: field(held.value?.value, "state") === "accepted" } : fail(held.failure);
    }
    const held = await away.ask(person, () => readFollow(person, owner));
    if (held.ok) return { ok: true, value: held.value !== null && stateOf(held.value.value) === "accepted" };
    // The follow was made before the list was written, and nobody can have ended it here without that grant.
    if (held.failure !== "pds_unreachable") return { ok: true, value: true };
    return away.has(person) ? { ok: true, value: "away" } : fail(held.failure);
  }

  /** Takes off again a follow that `stale` made and that ended before it was finished. */
  async function dropFollow({ owner, person, made }: LeftAdmission, away: Away): Promise<Outcome<"away" | undefined>> {
    if (made === null) return OK;
    const held = await away.ask(person, () => readFollow(person, owner));
    if (!held.ok && held.failure === "pds_unreachable")
      return away.has(person) ? { ok: true, value: "away" } : fail(held.failure);
    if (!held.ok) return OK;
    if (field(held.value?.value, "createdAt") !== made) return OK;
    const removed = await own.remove(person, FOLLOW, owner);
    return removed.ok || removed.failure !== "pds_unreachable" ? OK : fail(removed.failure);
  }

  /**
   * Takes whoever is not wanted off the list `admission` is about, and tells `owner` of a follow in case nobody has yet:
   * its event is told of once. One that cannot be told now is tried again for a week. When to look again; null once it is forgotten, or when it waits for the server of whoever
   * was let in (`away`).
   */
  async function settleAdmission(admission: LeftAdmission, away: Away): Promise<Outcome<number | null>> {
    const { owner, person, list, made, stale, againMs } = admission;
    const keep = await wanted(admission, away);
    if (!keep.ok) return keep;
    if (keep.value === "away") return { ok: true, value: null };
    if (!keep.value) {
      const off = await takeOff(owner, [list], [person]);
      if (!off.ok) return off;
      const listed = await members.list(owner, list);
      if (!listed.ok) return fail(listed.failure);
      if (listed.value.includes(person)) return fail("failed");
      const dropped = stale ? await dropFollow(admission, away) : OK;
      if (!dropped.ok) return dropped;
      if (dropped.value === "away") return { ok: true, value: null };
    } else if (made !== null) {
      const told = await tell(owner, "new_follower", person, followEvent(person, owner, made), { kept: true });
      // Not a failure of the visit: it can be the follower's own sign-in that is over, and nobody else is to wait for that.
      if (told === "not_now" && Date.parse(now()) - Date.parse(made) < NOTICE_MS)
        return { ok: true, value: Math.min(TELL_AGAIN_MS, againMs ?? Infinity) };
    }
    if (againMs !== null) return { ok: true, value: againMs };
    // One that was ended meanwhile is looked at again.
    return { ok: true, value: (await ended.forget(admission)) ? null : 0 };
  }

  /**
   * Checks the member's lists for whoever was being let in when the process died, and takes off who is not wanted
   * there. Nobody is ever added. When to look again; one that fails does not hold up the others.
   */
  async function settleAdmissions(me: Did, away: Away): Promise<Outcome<number | null>> {
    let result: Outcome<number | null> = { ok: true, value: null };
    for (const admission of await ended.admissions(me)) {
      const done = await settleAdmission(admission, away);
      if (!done.ok) result = done;
      else if (result.ok && done.value !== null)
        result = { ok: true, value: Math.min(done.value, result.value ?? done.value) };
    }
    return result;
  }

  /** The member's inbox space, made if it is not there yet. */
  async function ensureInbox(me: Did): Promise<Outcome<string>> {
    const made = await members.ensure(me, INBOX);
    return made.ok ? { ok: true, value: spaceOf(me, INBOX) } : fail(made.failure);
  }

  /**
   * The `newest` of what `writer` left. Of the records other apps read there is one for each request there ever was, and a
   * no to any of them is of one kind, so where there are more than a few it matters which the member's side stands on.
   */
  async function worthApplying(me: Did, writer: Did, left: readonly Stored[]): Promise<Outcome<readonly Stored[]>> {
    if (!handshake.portable || left.length <= NOTICES_OF_A_KIND) return { ok: true, value: newest(left, new Set()) };
    const attempts = await friendships.attemptsWith(me, writer);
    return attempts.ok ? { ok: true, value: newest(left, attempts.value) } : attempts;
  }

  /** What `writer` left in `space`. A host that fails, or takes longer than `patience`, costs only its own writer. */
  async function readWriter(
    from: SpaceReading,
    me: Did,
    space: string,
    writer: Did,
    patience: number | undefined,
  ): Promise<Left> {
    const share = writerShare();
    const unreadable = { ok: false as const, reason: "unavailable" as const };
    const ask = async () => {
      const request = await readRequest(from, me, writer, share).catch(() => unreadable);
      const left = await readNotices(from, me, writer, share).catch(() => unreadable);
      return {
        writer,
        // One of the notices may withdraw the request, so it waits until they can be read.
        request: left.ok || left.reason === "not_found" ? usedOf(request) : unreadable,
        notices: left.ok ? left.records.map(({ value }) => ({ value: used(value) })) : [],
        unread: [request, left].some((read) => !read.ok && read.reason !== "not_found"),
      };
    };
    return within(ask(), patience, { writer, request: unreadable, notices: [], unread: true });
  }

  /**
   * What the writers after `from` left in the member's inbox space: the remote half of `inbox`. It writes nothing, so
   * a caller need not hold the member's lock while it waits on other people's hosts. Anyone writes an inbox, from as
   * many accounts as they like, so it takes the writers it has time and room for and says where to go on.
   */
  async function fetchInbox(me: Did, space: string, from?: string, patience?: number): Promise<Outcome<Fetched>> {
    const shut = await everyBlocked(me);
    if (!shut.ok) return shut;
    const until = Date.now() + READ_BUDGET_MS;
    const inbox = visit();
    const batches: Batch[] = [];
    let cursor = from;
    let read = 0;
    do {
      const page = await inbox.writers(me, space, READ_BATCH, cursor);
      if (!page.ok && batches.length > 0) break;
      if (!page.ok) return fail(page.reason === "unavailable" ? "pds_unreachable" : "failed");
      // A blocked account's records stay unread, written before the block or past a host that does not bar them.
      const open = page.repos.filter((writer) => writer !== me && !shut.value.has(writer));
      const writers = await Promise.all(open.map((writer) => readWriter(inbox, me, space, writer, patience)));
      batches.push({ from: cursor, names: page.repos, writers });
      cursor = page.cursor;
      read += open.length;
    } while (cursor !== undefined && read < MOST_WRITERS && Date.now() < until);
    return { ok: true, value: { space, batches, cursor } };
  }

  /**
   * The cursor that asks for `writer` and those after them in `batch`: the host's own after the names before. If one
   * of those wrote again meanwhile, the order moved and the whole batch is read again.
   */
  async function cursorBefore(me: Did, space: string, batch: Batch, writer: Did): Promise<string | undefined> {
    const done = batch.names.slice(0, batch.names.indexOf(writer));
    if (done.length === 0) return batch.from;
    const page = await reader.writers(me, space, done.length, batch.from);
    return page.ok && page.cursor !== undefined && page.repos.every((name) => done.includes(name))
      ? page.cursor
      : batch.from;
  }

  /**
   * The member's inbox, from what `fetchInbox` read: friend requests not yet answered, and the notices others left,
   * which bring the member's own records up to date. Everything here is the member's own records, so it runs under
   * their lock; past its time it leaves the writers it has not begun for the next visit. A writer whose request or
   * notices fail to settle is tried again later, and holds up nobody else.
   */
  async function settleInbox(me: Did, fetched: Fetched, away = awayFrom(me)): Promise<Outcome<Settled>> {
    const [shut, quiet] = await Promise.all([everyBlocked(me), everyMuted(me)]);
    if (!shut.ok) return shut;
    const blocked = shut.value;
    // Unread, what others ended is taken in all the same, and the visit fails after that.
    const muted = quiet.ok ? quiet.value : new Set<string>();
    const over = await ended.of(me);
    const prefs = await own.get(me, PREFERENCES_COLLECTION, PREFERENCES_KEY);
    if (!prefs.ok) return fail(prefs.failure);
    const { friendRequests } = readPreferences(prefs.value?.value ?? null);
    const followers = friendRequests === "followers" ? await followersOf(me) : undefined;
    if (followers !== undefined && !followers.ok) return fail(followers.failure);
    // Requests the member's friendRequests preference shuts out stay unread, wherever they were written from.
    const admitted = (writer: Did) =>
      friendRequests === "anyone" || (followers?.ok === true && followers.value.includes(writer));
    // By writer: one who wrote again during the read is listed twice.
    const requests = new Map<string, Request>();
    const notices: Notice[] = [];
    let later = false;
    let unread = false;
    let cursor = fetched.cursor;
    const until = Date.now() + READ_BUDGET_MS;
    /**
     * Whether the member's yes to `writer` failed part way and only they can say it again: what they ended before still
     * waits for their word, which keeps the graph job from finishing it (./ended.ts).
     */
    const approvedInVain = async (writer: Did) => {
      const waits = over.some(
        (each) =>
          each.action === "end_friendship" && each.actor === me && each.other === writer && each.state === "conflict",
      );
      if (!waits) return false;
      const jobs = await own.list(me, DELIVERY);
      if (!jobs.ok) return fail(jobs.failure);
      return jobs.value.some(({ value }) => isYesTo(value, writer));
    };
    // What the notices lead to is written one after another, since each write is a commit to the member's own repo.
    const settle = async ({ writer, request, notices: left }: Left): Promise<Outcome> => {
      if (blocked.has(writer)) return OK;
      let asked: { createdAt: string; requestId: string | undefined } | undefined;
      let again = false;
      const sentAt = request.ok ? field(request.value, "createdAt") : undefined;
      if (request.ok && typeof sentAt === "string" && field(request.value, "subject") === me) {
        const answered = await own.get(me, ANSWER, `friend:${writer}`);
        if (!answered.ok) return fail(answered.failure);
        const requestId = idOf(request.value);
        const [answer, today] = [answered.value?.value, now()];
        const answeredNow = isAnswered(answer, request.value, today);
        const vain = answeredNow ? await approvedInVain(writer) : false;
        if (typeof vain !== "boolean") return vain;
        again = vain;
        if (!answeredNow || again) asked = { createdAt: sentAt, requestId };
        else if (unnamed(answer, request.value, today)) {
          const named = await own.put(me, ANSWER, `friend:${writer}`, {
            ...(answer as object),
            requestId: nameOf(request.value),
          });
          if (!named.ok) return fail(named.failure);
        }
      }
      const worth = await worthApplying(me, writer, left);
      if (!worth.ok) return worth;
      for (const record of worth.value) {
        const kind = field(record.value, "kind");
        const createdAt = field(record.value, "createdAt");
        if (field(record.value, "subject") !== me || typeof createdAt !== "string") continue;
        const applied = await apply(
          me,
          writer,
          kind,
          createdAt,
          idOf(record.value),
          typeof field(record.value, "peerRequestId") === "string"
            ? String(field(record.value, "peerRequestId"))
            : undefined,
          field(record.value, "portable") === true ? refOf(record.value) : undefined,
          until,
          away,
        );
        if (!applied.ok) return applied;
        if (applied.value === "later" && !away.has(writer)) later = true;
        if (applied.value === "waits") unread = true;
        if (applied.value !== true || muted.has(writer) || kind === DECLINED) continue;
        notices.push({ did: writer, kind: kind as NoticeKind, createdAt });
      }
      if (request.ok && !again && !withdrawn(left, me, idOf(request.value))) {
        const carried = await friendships.carryResponse(me, writer, request.value);
        if (!carried.ok) return carried;
        if (carried.value) return OK;
      }
      if (asked === undefined || withdrawn(left, me, asked.requestId)) return OK;
      const held = await own.get(me, FRIEND, writer);
      if (!held.ok) return fail(held.failure);
      const mine = held.value?.value;
      if (request.ok && !again && settledBy(mine, request.value) && friendStands(over, me, writer, mine))
        return friendships.settleRequest(me, writer, request.value);
      const ended = held.value !== null && field(held.value.value, "state") === "ended";
      if (ended && sameAttempt(held.value?.value, asked.requestId)) return OK;
      const { requestId } = asked;
      const taken = over.some(
        (each) => each.action === "end_friendship" && each.actor === writer && ofAttempt({ requestId }, each.attempt),
      );
      const shown = request.ok ? shownAs(request) : undefined;
      if (shown === undefined) return OK;
      // One they said no to while their server was away is answered with the next visit.
      const declined = over.some(
        (each) =>
          each.action === "end_friendship" &&
          each.actor === me &&
          each.other === writer &&
          each.state === "pending" &&
          each.record?.declined === true &&
          (each.record.request === undefined || each.record.request === shown),
      );
      if (!taken && !declined && !muted.has(writer) && admitted(writer))
        requests.set(writer, { did: writer, kind: "friend", createdAt: asked.createdAt, request: shown });
      return OK;
    };
    let begun = false;
    settling: for (const batch of fetched.batches) {
      for (const left of batch.writers) {
        if (begun && Date.now() >= until) {
          cursor = await cursorBefore(me, fetched.space, batch, left.writer);
          // No cursor names the start, so the next visit has to begin again.
          if (cursor === undefined) later = true;
          break settling;
        }
        begun = true;
        if (left.unread) unread = true;
        const settled = await settle(left).catch(() => fail("failed"));
        if (settled.ok) continue;
        if (grantGone(settled.failure)) return settled;
        if (settled.failure === "pds_unreachable") later = true;
        else unread = true;
      }
    }
    if (!quiet.ok) return quiet;
    const asked = [...requests.values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    notices.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    const rest = cursor === undefined ? {} : { cursor };
    return { ok: true, value: { requests: asked, notices, later, unread, ...rest } };
  }

  /**
   * Takes anyone the member blocked off their followers, friends and people chosen, bars them from the inbox, and ends
   * their friendship: a block may have stopped before it got that far, or another app made it. One of these that fails
   * keeps none of the others from being tried. Answers whether anything was repaired.
   */
  async function repairLists(me: Did): Promise<Outcome<boolean>> {
    const shut = await everyBlocked(me);
    if (!shut.ok) return shut;
    const blocked = shut.value;
    if (blocked.size === 0) return { ok: true, value: false };
    let moved = false;
    const repair = async (work: Promise<{ readonly ok: true } | ReturnType<typeof fail>>): Promise<Outcome> => {
      const done = await work;
      moved ||= done.ok;
      return done.ok ? OK : fail(done.failure);
    };
    const strays = async (list: AdmittingList): Promise<Outcome> => {
      const listed = await members.list(me, list);
      if (!listed.ok) return fail(listed.failure);
      const stray = listed.value.filter((did) => blocked.has(did));
      return stray.length === 0 ? OK : repair(takeOff(me, [list], stray));
    };
    const unbarred = async (): Promise<Outcome> => {
      const barred = await members.barred(me);
      if (!barred.ok) return fail(barred.failure);
      const left = [...blocked].filter((did) => !barred.value.includes(did));
      return left.length === 0 ? OK : repair(members.bar(me, left));
    };
    const out = await every([...ALL_LISTS.map(strays), unbarred()]);
    // After all that keeps them out: a private space that is open to others takes no record of it.
    const friends = await own.list(me, FRIEND);
    if (!friends.ok) return fail(friends.failure);
    let over: Outcome = OK;
    for (const { rkey, value } of friends.value) {
      if (!blocked.has(rkey) || field(value, "state") === "ended") continue;
      const done = await repair(endBlocked(me, rkey as Did));
      if (!done.ok) over = done;
    }
    if (!out.ok) return out;
    if (!over.ok) return over;
    return { ok: true, value: moved };
  }

  /**
   * The first part of `reconcile`, under the member's lock: retries what the member's side still has to send. Whether
   * their account is active is asked before each step: from when it is not, only endings are sent and no inbox is made.
   */
  async function sendPending(me: Did): Promise<Outcome<Sent>> {
    let active = true;
    const stillActive = async () => (active &&= await ports.active(me));
    const deliveries = await own.list(me, DELIVERY);
    if (!deliveries.ok) return fail(deliveries.failure);
    let pending = false;
    let delivered = false;
    // What waits for a new sign-in, or for someone else's, holds up nothing else and is not tried every few seconds.
    let waits = false;
    let failed: ReturnType<typeof fail> | undefined;
    const onlyEndings = (): Outcome<Sent> => ({
      ok: true,
      value: { active: false, space: spaceOf(me, INBOX), waiting: [], delivered, pending, waits },
    });
    for (const record of endingsFirst(deliveries.value.filter(({ value }) => isUnfinished(value)))) {
      const ends = ENDINGS.has(field(record.value, "kind"));
      if (!ends && (failed !== undefined || !(await stillActive()))) continue;
      const kept = await own.get(me, DELIVERY, record.rkey);
      if (!kept.ok) return fail(kept.failure);
      if (kept.value === null) continue;
      const sent = await deliver(me, record.rkey, kept.value.value);
      if (sent.waits === true) {
        waits = true;
        continue;
      }
      // Theirs to send on their return, and no reason to leave the endings.
      if (!sent.delivered && !ends && !(await stillActive())) continue;
      delivered = true;
      if (!sent.delivered) pending = true;
      if (sent.local.ok) continue;
      // The other endings do not wait for this one, and nobody is let in before it.
      failed ??= sent.local;
      if (!ends || grantGone(sent.local.failure)) break;
    }
    if (failed !== undefined) return failed;
    if (!(await stillActive())) return onlyEndings();
    const friends = await own.list(me, FRIEND);
    if (!friends.ok) return fail(friends.failure);
    const waiting: { other: Did; request: string }[] = [];
    for (const record of friends.value) {
      if (field(record.value, "state") !== "pending") continue;
      const id = idOf(record.value);
      const at = field(record.value, "createdAt");
      if (id !== undefined && typeof at === "string") {
        if (!(await stillActive())) return onlyEndings();
        waiting.push({ other: record.rkey as Did, request: id });
        const sent = await sendRequest(me, record.rkey as Did, id, at);
        if (!sent.ok && sent.failure === "scope_missing" && handshake.portable) {
          waits = true;
          continue;
        }
        if (!sent.ok && grantGone(sent.failure)) return sent;
        if (!sent.ok) pending = true;
      }
    }
    if (!(await stillActive())) return onlyEndings();
    const space = await ensureInbox(me);
    if (!space.ok) return space;
    return { ok: true, value: { active, space: space.value, waiting, delivered, pending, waits } };
  }

  /**
   * Asks those the member still waits on whether they accepted: the notice may be lost. Other people's servers answer, so
   * it runs outside the lock, for as long as one inbox read may. Where it begins differs from visit to visit, so servers
   * that never answer do not keep the ones after them from being asked. One not reached counts as not accepted.
   */
  async function fetchAcceptances(me: Did, { waiting }: Sent): Promise<readonly Acceptance[]> {
    const until = Date.now() + READ_BUDGET_MS;
    const first = waiting.length === 0 ? 0 : Date.now() % waiting.length;
    const order = [...waiting.slice(first), ...waiting.slice(0, first)];
    const found: Acceptance[] = [];
    for (let at = 0; at < order.length && Date.now() < until; at += READ_BATCH) {
      const asked = order
        .slice(at, at + READ_BATCH)
        .map(({ other, request }) =>
          within(friendships.readAcceptance(me, other, request), PAGE_PATIENCE_MS, null).catch(() => null),
        );
      for (const each of await Promise.all(asked)) if (each !== null) found.push(each);
    }
    return found;
  }

  /** Applies what `fetchAcceptances` found, once every notice was: whether the member's side moved, or one waits. */
  async function settleAcceptances(
    me: Did,
    found: readonly Acceptance[],
  ): Promise<Outcome<{ readonly moved: boolean; readonly waits: boolean }>> {
    let moved = false;
    let waits = false;
    for (const each of found) {
      const applied = await friendships.applyAcceptance(me, each);
      if (!applied.ok) return applied;
      moved ||= applied.value === true;
      waits ||= applied.value === "waits";
    }
    return { ok: true, value: { moved, waits } };
  }

  /**
   * The last part of `reconcile`, under the member's lock: applies what `fetchNext` read. `repaired` is what
   * `repairLists` came to before it. Its value says what the visit saw when nothing moved: unanswered requests, notices and requests
   * still waiting on the other side. Null when a delivery went out, a list was repaired or writers are left, so the
   * next visit should come soon, and then `stopped` is where; UNREAD when a writer could not be read or settled.
   */
  async function settleNext(
    me: Did,
    sent: Sent,
    fetched: Fetched,
    acceptances: readonly Acceptance[],
    repaired: Outcome<boolean>,
    from: Stopped | undefined,
    away: Away,
  ): Promise<Part> {
    const settled = await settleInbox(me, fetched, away);
    if (!settled.ok) return { ...settled, ...(from === undefined ? {} : { stopped: from }) };
    const later = settled.value.later || from?.later === true;
    const unread = settled.value.unread || from?.unread === true;
    const { cursor } = settled.value;
    const rest = cursor === undefined ? {} : { stopped: { cursor, later, unread } };
    if (!repaired.ok) return { ...repaired, ...rest };
    if (cursor !== undefined) return { ok: true, value: null, ...rest };
    const accepted = await settleAcceptances(me, acceptances);
    if (!accepted.ok) return accepted;
    const mended = await friendships.mendFriends(me);
    if (!mended.ok) return mended;
    const carried = sent.active ? await friendships.carryOver(me) : { ok: true as const, value: false };
    if (!carried.ok) return carried;
    const { missing } = mended.value;
    if (sent.pending || later) return { ...fail("pds_unreachable"), missing };
    if (sent.delivered || repaired.value || accepted.value.moved || mended.value.moved || carried.value)
      return { ok: true, value: null, missing };
    if (unread || sent.waits || accepted.value.waits) return { ok: true, value: UNREAD, missing };
    const seen = [...settled.value.requests, ...settled.value.notices].map(
      (item) => `${item.did}:${item.kind}:${item.createdAt}`,
    );
    const value = JSON.stringify([sent.waiting.map(({ other, request }) => `${other}:${request}`), seen]);
    return { ok: true, value, missing };
  }

  /**
   * The notices `other` left in the member's inbox, none when the member blocked them: the remote half of `sync`. It
   * writes nothing, so the member's lock need not be held while `other`'s host takes up to `patience`.
   */
  async function noticesFrom(me: Did, other: Did, patience?: number): Promise<Outcome<readonly Stored[]>> {
    const blocked = await hasBlocked(me, other);
    if (!blocked.ok) return fail(blocked.failure);
    if (blocked.value) return { ok: true, value: [] };
    const asked = readNotices(reader, me, other, writerShare());
    const left = await within(asked, patience, { ok: false, reason: "unavailable" });
    if (left.ok) return { ok: true, value: left.records };
    return left.reason === "unavailable" ? fail("pds_unreachable") : { ok: true, value: [] };
  }

  /**
   * Brings the member's side with `other` in line with `notices`, under the member's lock. They may be old by now, so
   * the block is read again here, and `apply` compares each with the member's record as it is.
   */
  async function applyNotices(me: Did, other: Did, notices: readonly Stored[]): Promise<Outcome> {
    const blocked = await hasBlocked(me, other);
    if (!blocked.ok) return fail(blocked.failure);
    if (blocked.value) return OK;
    // An ended follow changes the member's followers, not this side, and takes a read of `other`'s own records to apply.
    const mine = notices.filter(({ value }) => field(value, "kind") !== "follow-ended");
    const worth = await worthApplying(me, other, mine);
    if (!worth.ok) return worth;
    for (const record of worth.value) {
      const createdAt = field(record.value, "createdAt");
      if (field(record.value, "subject") === me && typeof createdAt === "string") {
        const applied = await apply(
          me,
          other,
          field(record.value, "kind"),
          createdAt,
          idOf(record.value),
          typeof field(record.value, "peerRequestId") === "string"
            ? String(field(record.value, "peerRequestId"))
            : undefined,
          field(record.value, "portable") === true ? refOf(record.value) : undefined,
        );
        if (!applied.ok) return applied;
      }
    }
    return OK;
  }

  /**
   * Brings the member's side with `other` up to date from the notices `other` left in the member's inbox, without
   * reading the rest of it, for a step that holds the lock already. Answers those notices.
   */
  async function sync(me: Did, other: Did): Promise<Outcome<readonly Stored[]>> {
    const left = await noticesFrom(me, other);
    if (!left.ok) return left;
    const applied = await applyNotices(me, other, left.value);
    return applied.ok ? left : applied;
  }

  return {
    ensureInbox,
    fetchInbox,
    settleInbox,
    sendPending,
    fetchAcceptances,
    repairLists,
    settleNext,
    noticesFrom,
    applyNotices,
    sync,
    settleUnfollow,
    settleAdmissions,
  };
}
