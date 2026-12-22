// The member's inbox space: reading what others left there, and bringing the member's own records up to date from it.
import type { Did } from "../identity/index.ts";
import { PREFERENCES_COLLECTION, PREFERENCES_KEY, readPreferences } from "../profile/preferences.ts";
import type { Blocks } from "./blocks.ts";
import type { Context } from "./context.ts";
import type { Follows } from "./follows.ts";
import type { Friendships } from "./friendships.ts";
import {
  ANSWER,
  BLOCK,
  DECLINED,
  DELIVERY,
  FOLLOW,
  FRIEND,
  INBOX,
  NOTICE,
  OK,
  REQUEST,
  endingsFirst,
  fail,
  field,
  grantGone,
  idOf,
  sameAttempt,
  spaceOf,
  type Allowance,
  type Notice,
  type NoticeKind,
  type Outcome,
  type Read,
  type Request,
} from "./types.ts";

/** How many inbox writers are read at once. */
const READ_BATCH = 8;

/** How long one inbox read starts new batches of writers; the rest wait for the next load. */
const READ_BUDGET_MS = 15_000;

/**
 * What one writer may leave in one inbox read: far more than two people's requests and notices to each other come to
 * (a notice is about 300 bytes). Anyone may write there, so each has their own share and none can use up another's; a
 * writer past it is one whose host does not answer. All 1,000 writers the reader follows fit in memory at that.
 */
const writerShare = (): Allowance => ({ memory: 256 * 1024, records: 200 });

/** What `fetchInbox` read for each writer: their requests and notices. */
type Fetched = readonly {
  readonly writer: Did;
  readonly requests: Readonly<Record<"follow" | "friend", Read>>;
  readonly left: readonly { readonly value: unknown }[];
}[];

/** The fields the inbox uses, so a record's other content is not held while the rest is read. */
function used(value: unknown): Readonly<Record<string, unknown>> {
  const fields = ["subject", "kind", "createdAt", "requestId", "peerRequestId"];
  return Object.fromEntries(fields.map((name) => [name, field(value, name)]));
}
const usedOf = (read: Read): Read => (read.ok ? { ok: true, value: used(read.value) } : read);

/**
 * `read` for each item, READ_BATCH at a time, in the items' order, until `until` (a time in ms).
 * shortcut: items past the budget are skipped for this load; callers shuffle, so each load reaches a fresh few, but
 * an inbox with many slow writers needs several loads to be read whole. Keep a per-member cursor if that shows up.
 */
async function inBatches<T, R>(items: readonly T[], until: number, read: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let at = 0; at < items.length && Date.now() < until; at += READ_BATCH) {
    out.push(...(await Promise.all(items.slice(at, at + READ_BATCH).map(read))));
  }
  return out;
}

/** What a visit to the inbox found; `later` when a notice waits on a host that could not be reached. */
type Settled = { requests: Request[]; notices: Notice[]; later: boolean };

export function createInbox(
  { own, members, now, reader }: Context,
  follows: Follows,
  friendships: Friendships,
  blocks: Blocks,
) {
  const { hidden } = blocks;
  const { applyFriend, deliver, sendRequest } = friendships;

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
  ): Promise<Outcome<boolean | "later">> {
    if (kind === "friend-accepted" || kind === "friend-ended" || kind === DECLINED) {
      return applyFriend(me, from, kind, at, requestId, peerRequestId);
    }
    if (kind === "follow-ended") return followEnded(me, from, at);
    const held = await own.get(me, FOLLOW, from);
    if (!held.ok) return fail(held.failure);
    const created = field(held.value?.value, "createdAt");
    if (held.value === null || typeof created !== "string" || created > at) return { ok: true, value: false };
    if (kind === "follow-accepted") {
      const put = await own.put(me, FOLLOW, from, {
        $type: FOLLOW,
        subject: from,
        state: "accepted",
        createdAt: now(),
      });
      return put.ok ? { ok: true, value: true } : fail(put.failure);
    }
    if (kind === "follower-removed") {
      const removed = await own.remove(me, FOLLOW, from);
      return removed.ok ? { ok: true, value: true } : fail(removed.failure);
    }
    return { ok: true, value: false };
  }

  /**
   * Takes `from` off the member's followers once their follow ended at `at`, which `end` does at once unless the
   * member's grant was gone. Follows need no answer, so the follower's own record says whether the notice is history:
   * a follow made again since keeps them listed. An unreachable host fails, so the notice is read again; any other
   * read failure, such as a grant that is gone, changes nothing. "later" leaves the notice for the next visit, without
   * holding up the rest of it.
   */
  async function followEnded(me: Did, from: Did, at: string): Promise<Outcome<boolean | "later">> {
    const theirs = await own.get(from, FOLLOW, me);
    if (!theirs.ok) return { ok: true, value: theirs.failure === "pds_unreachable" ? "later" : false };
    const since = field(theirs.value?.value, "createdAt");
    if (theirs.value !== null && (typeof since !== "string" || since > at)) return { ok: true, value: false };
    const listed = await members.list(me, "sh.unset.space.followers");
    if (!listed.ok) return fail(listed.failure);
    const wasListed = listed.value.includes(from);
    const dropped = await members.remove(me, "sh.unset.space.followers", [from]);
    if (!dropped.ok) return fail(dropped.failure);
    const again = await own.get(from, FOLLOW, me);
    if (!again.ok) {
      if (wasListed) {
        const back = await members.add(me, "sh.unset.space.followers", [from]);
        if (!back.ok) return fail(back.failure);
      }
      return { ok: true, value: again.failure === "pds_unreachable" ? "later" : false };
    }
    const remade = field(again.value?.value, "createdAt");
    if (typeof remade !== "string" || remade <= at) return { ok: true, value: true };
    const blocked = await own.get(me, BLOCK, from);
    if (!blocked.ok) return fail(blocked.failure);
    if (blocked.value !== null) return { ok: true, value: true };
    const restored = await members.add(me, "sh.unset.space.followers", [from]);
    return restored.ok ? { ok: true, value: true } : fail(restored.failure);
  }

  /** The member's inbox space, made if it is not there yet. */
  async function ensureInbox(me: Did): Promise<Outcome<string>> {
    const made = await members.ensure(me, INBOX);
    return made.ok ? { ok: true, value: spaceOf(me, INBOX) } : fail(made.failure);
  }

  /**
   * What each writer left in the member's inbox space: the remote half of `inbox`. It writes nothing, so a caller
   * need not hold the member's lock while it waits on other people's hosts. `lenient` (a page load) gives up on a
   * slow or failing host and starts writers in random order, so slow ones cannot keep the rest unread; without it
   * (reconcile) every writer is read and a read error fails the call.
   */
  async function fetchInbox(me: Did, space: string, lenient = false): Promise<Outcome<Fetched>> {
    const writers = await reader.writers(me, space);
    if (!writers.ok) return fail(writers.reason === "unavailable" ? "pds_unreachable" : "failed");
    const shut = await hidden(me);
    if (!shut.ok) return shut;
    // A blocked account's records stay unread, written before the block or past a host that does not bar them.
    const open = writers.repos.filter((writer) => writer !== me && !shut.value.blocked.has(writer));
    if (lenient) {
      for (let i = open.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [open[i], open[j]] = [open[j] as Did, open[i] as Did];
      }
    }
    // A host that answers nothing costs that writer's notices and requests this load, not the whole inbox.
    const unreadable = { ok: false as const, reason: "unavailable" as const };
    const soft = <T>(work: Promise<T>) => (lenient ? work.catch(() => unreadable) : work);
    const until = lenient ? Date.now() + READ_BUDGET_MS : Infinity;
    const read = await inBatches(open, until, async (writer) => {
      const share = writerShare();
      const [follow, friend] = await Promise.all([
        soft(reader.read(me, space, writer, REQUEST.follow, "self", share)),
        soft(reader.read(me, space, writer, REQUEST.friend, "self", share)),
      ]);
      const left = await soft(reader.list(me, space, writer, NOTICE, share));
      return {
        writer,
        requests: { follow: usedOf(follow), friend: usedOf(friend) },
        left: left.ok ? left.records.map(({ value }) => ({ value: used(value) })) : [],
      };
    });
    return { ok: true, value: read };
  }

  /**
   * The member's inbox, from what `fetchInbox` read: friend requests not yet answered (follow requests left by an
   * older version are approved on the way), and the notices others left, which bring the member's own records up to
   * date. Everything here is the member's own records, so it runs under their lock.
   */
  async function settleInbox(me: Did, fetched: Fetched): Promise<Outcome<Settled>> {
    const shut = await hidden(me);
    if (!shut.ok) return shut;
    const { blocked, muted } = shut.value;
    const prefs = await own.get(me, PREFERENCES_COLLECTION, PREFERENCES_KEY);
    if (!prefs.ok) return fail(prefs.failure);
    const { friendRequests } = readPreferences(prefs.value?.value ?? null);
    const followers = friendRequests === "followers" ? await members.list(me, "sh.unset.space.followers") : undefined;
    if (followers !== undefined && !followers.ok) return fail(followers.failure);
    // Requests the member's friendRequests preference shuts out stay unread, wherever they were written from.
    const admitted = (writer: Did) =>
      friendRequests === "anyone" || (followers?.ok === true && followers.value.includes(writer));
    const requests: Request[] = [];
    const notices: Notice[] = [];
    let later = false;
    // What they lead to (an approval, a notice applied) is written one after another, since each write is a commit
    // to the member's own repo.
    for (const { writer, requests: sent, left } of fetched) {
      if (blocked.has(writer)) continue;
      const asked = await Promise.all(
        (["follow", "friend"] as const).map(async (kind) => {
          const request = sent[kind];
          const createdAt = request.ok ? field(request.value, "createdAt") : undefined;
          if (!request.ok || typeof createdAt !== "string" || field(request.value, "subject") !== me) return null;
          const answered = await own.get(me, ANSWER, `${kind}:${writer}`);
          const at = answered.ok && answered.value !== null ? field(answered.value.value, "createdAt") : undefined;
          const requestId = idOf(request.value);
          const answeredId = answered.ok && answered.value !== null ? idOf(answered.value.value) : undefined;
          const handled =
            requestId === undefined
              ? answeredId === undefined && typeof at === "string" && at >= createdAt
              : requestId === answeredId;
          return handled ? null : { kind, createdAt, requestId };
        }),
      );
      for (const record of endingsFirst(left)) {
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
        );
        if (!applied.ok) return applied;
        if (applied.value === "later") later = true;
        if (applied.value !== true || muted.has(writer) || kind === DECLINED) continue;
        notices.push({ did: writer, kind: kind as NoticeKind, createdAt });
      }
      for (const request of asked) {
        if (request === null) continue;
        if (request.kind === "follow") {
          await follows.answer(me, writer, true);
          continue;
        }
        const held = await own.get(me, FRIEND, writer);
        if (!held.ok) return fail(held.failure);
        if (
          held.value !== null &&
          field(held.value.value, "state") === "ended" &&
          sameAttempt(held.value.value, request.requestId)
        )
          continue;
        if (!muted.has(writer) && admitted(writer))
          requests.push({ did: writer, kind: request.kind, createdAt: request.createdAt });
      }
    }
    requests.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    notices.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    return { ok: true, value: { requests, notices, later } };
  }

  /**
   * Takes anyone the member blocked off their followers, friends and people chosen, and bars them from the inbox, where
   * a block stopped before it got that far. Answers whether anything was repaired.
   */
  async function repairLists(me: Did): Promise<Outcome<boolean>> {
    const shut = await hidden(me);
    if (!shut.ok) return shut;
    if (shut.value.blocked.size === 0) return { ok: true, value: false };
    let moved = false;
    for (const type of ["sh.unset.space.followers", "sh.unset.space.friends", "sh.unset.space.chosen"] as const) {
      const listed = await members.list(me, type);
      if (!listed.ok) return fail(listed.failure);
      const stray = listed.value.filter((did) => shut.value.blocked.has(did));
      if (stray.length === 0) continue;
      const removed = await members.remove(me, type, stray);
      if (!removed.ok) return fail(removed.failure);
      moved = true;
    }
    const barred = await members.barred(me);
    if (!barred.ok) return fail(barred.failure);
    const unbarred = [...shut.value.blocked].filter((did) => !barred.value.includes(did));
    if (unbarred.length === 0) return { ok: true, value: moved };
    const bar = await members.bar(me, unbarred);
    return bar.ok ? { ok: true, value: true } : fail(bar.failure);
  }

  /** The member's inbox, read now (a caller that already holds the lock). */
  async function inbox(me: Did): Promise<Outcome<Settled>> {
    const space = await ensureInbox(me);
    if (!space.ok) return space;
    const fetched = await fetchInbox(me, space.value);
    return fetched.ok ? settleInbox(me, fetched.value) : fetched;
  }

  /**
   * Retry portable deliveries, consume inbox updates and take blocked accounts off the member's lists; used by the
   * standalone worker too. Its value says what the visit saw when nothing moved: unanswered requests, notices and
   * requests still waiting on the other side. Null when a delivery went out or a list was repaired, so the next visit
   * should come soon.
   */
  async function reconcile(me: Did): Promise<Outcome<string | null>> {
    const deliveries = await own.list(me, DELIVERY);
    if (!deliveries.ok) return fail(deliveries.failure);
    let pending = false;
    for (const record of endingsFirst(deliveries.value)) {
      const held = await own.get(me, DELIVERY, record.rkey);
      if (!held.ok) return fail(held.failure);
      if (held.value === null) continue;
      const sent = await deliver(me, record.rkey, held.value.value);
      if (!sent.delivered) pending = true;
      if (!sent.local.ok) return sent.local;
    }
    const friends = await own.list(me, FRIEND);
    if (!friends.ok) return fail(friends.failure);
    const waiting: string[] = [];
    for (const record of friends.value) {
      if (field(record.value, "state") !== "pending") continue;
      const id = idOf(record.value);
      const at = field(record.value, "createdAt");
      if (id !== undefined && typeof at === "string") {
        waiting.push(`${record.rkey}:${id}`);
        const sent = await sendRequest(me, record.rkey as Did, id, at);
        if (!sent.ok && grantGone(sent.failure)) return sent;
        if (!sent.ok) pending = true;
      }
    }
    const settled = await inbox(me);
    if (!settled.ok) return settled;
    const repaired = await repairLists(me);
    if (!repaired.ok) return repaired;
    if (pending || settled.value.later) return fail("pds_unreachable");
    if (deliveries.value.length > 0 || repaired.value) return { ok: true, value: null };
    const seen = [...settled.value.requests, ...settled.value.notices].map(
      (item) => `${item.did}:${item.kind}:${item.createdAt}`,
    );
    return { ok: true, value: JSON.stringify([waiting, seen]) };
  }

  /**
   * Brings the member's side with `other` up to date from the notices `other` left in the member's inbox, without
   * reading the rest of it: a profile shows the follow accepted, or ended, as soon as it is.
   */
  async function sync(me: Did, other: Did): Promise<Outcome> {
    const blocked = await own.get(me, BLOCK, other);
    if (!blocked.ok) return fail(blocked.failure);
    if (blocked.value !== null) return OK;
    const left = await reader.list(me, spaceOf(me, INBOX), other, NOTICE, writerShare());
    if (!left.ok) return left.reason === "unavailable" ? fail("pds_unreachable") : OK;
    for (const record of endingsFirst(left.records)) {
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
        );
        if (!applied.ok) return applied;
      }
    }
    return OK;
  }

  return { ensureInbox, fetchInbox, settleInbox, inbox, reconcile, sync };
}
