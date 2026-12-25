// Access a member took back, from the moment they asked until every record says the same. A removal is several writes to
// data servers that may be away, so it is recorded in Postgres before the first of them, and while it stands the person
// gets nothing through that relationship, whatever the records say. It only ever takes access away: no row, state or
// retry gives any (docs/decisions/0025). The records stay the only place that says who is connected to whom.
import type { Did } from "../../shared/identity/index.ts";
import type { Audience } from "../../shared/records/audience.ts";
import type { Closing, Ended, Seen, StaleGrant } from "./contracts.ts";
import { field, idOf, stateOf } from "./types.ts";

/**
 * Which friendship a page shows: the key of a request, and whose request it is. A key alone does not tell two apart, as
 * whoever was asked can ask back under the same one. `unsaid`: the record does not say it, and `id` is "" where it has
 * none either. Without `by` it is a key that unset itself goes by, and no page's.
 */
export type Name = { readonly id: string; readonly by?: Asker | "unsaid" };
/** Who made a request, as the member whose record it is sees it. */
export type Asker = "mine" | "theirs";
/** A name as a page has it and sends it back. */
export const nameText = ({ id, by }: Required<Name>): string => `${by}:${id}`;
/** Undefined for a key alone, which does not say which friendship was shown. */
export function nameIn(text: string): Required<Name> | undefined {
  const by = (["mine", "theirs", "unsaid"] as const).find((each) => text.startsWith(`${each}:`));
  return by === undefined ? undefined : { id: text.slice(by.length + 1), by };
}
/** The same friendship as the other person names it. */
export const fromTheirSide = ({ id, by }: Name): Name =>
  by === undefined ? { id } : { id, by: by === "mine" ? "theirs" : by === "theirs" ? "mine" : by };

/** A date is 32 characters at most, with microseconds and an offset; what is longer is no date, and has to fit in a row. */
const dateOf = (record: unknown): string => String(field(record, "createdAt")).slice(0, 32);
export function seenOf(record: unknown): Seen {
  if (record === undefined) return null;
  const id = idOf(record);
  return { at: dateOf(record), ...(id === undefined ? {} : { id }) };
}
/** The friendship an ending is about where nothing but its name was known, as the record could not be read or was gone. */
export const nameOnly = (seen: Seen | undefined): Name | undefined =>
  seen?.at === "" && seen.id !== undefined
    ? { id: seen.id, ...(seen.by === undefined ? {} : { by: seen.by }) }
    : undefined;
/** Whether `record` is the one `seen` names: a friendship by its request, which stays while the rest is brought up to date. */
export const isSeen = (record: unknown, seen: Seen): boolean =>
  seen !== null &&
  (seen.id === undefined ? idOf(record) === undefined && dateOf(record) === seen.at : ofAttempt(record, seen.id));
/**
 * Whether `record` is another than the one the member meant, so another app made it. Where there was none, or it could
 * not be read, only one made since they asked is.
 */
export const madeElsewhere = (record: unknown, { askedAt, record: meant }: Ended): boolean =>
  record !== undefined &&
  (meant === undefined || meant === null ? madeSince(field(record, "createdAt"), askedAt) : !isSeen(record, meant));

const GRANTED = { admit_followers: "followers", admit_friends: "friends", admit_chosen: "chosen" } as const;
export const isEnded = (each: Closing): each is Ended => !(each.action in GRANTED);
/** `ended` without what the decision under way settles (`Watch`). */
export const besides = (ended: readonly Closing[], settles: Ended | undefined): readonly Closing[] =>
  settles === undefined ? ended : ended.filter((each) => !isEnded(each) || each.version !== settles.version);

/**
 * What finishing one came to: its records say it too, or the row stands without anything left to try, or it stands
 * because the member has another record by now (`madeElsewhere`): that is not over until they say so. `untold`: all of it is
 * done, but the other person, whose server is away, does not know yet.
 */
export type Finished = "done" | "stands" | "conflict" | "untold";
export const DONE = { ok: true as const, value: "done" as const };
export const STANDS = { ok: true as const, value: "stands" as const };
export const UNTOLD = { ok: true as const, value: "untold" as const };
export const CONFLICT = { ok: true as const, value: "conflict" as const };

/** Whether `at`, a record's `createdAt`, is after `askedAt`. A record that does not say is taken for an older one. */
export const madeSince = (at: unknown, askedAt: string): boolean =>
  typeof at === "string" && Date.parse(at) > Date.parse(askedAt);

/**
 * Whether `record` is a follow that lets its owner in again after one that ended at `endedAt`: accepted, with a date that
 * can be read and is newer. Whoever is put back on a list for a follow found there, and not just asked for, is by this.
 */
export const followsSince = (record: unknown, endedAt: string): boolean =>
  stateOf(record) === "accepted" && madeSince(field(record, "createdAt"), endedAt);

/** What an answer calls `request` by: its id, or the version of one that has none. */
export const nameOf = (request: unknown): string | undefined => {
  const cid = field(request, "cid");
  return idOf(request) ?? (typeof cid === "string" ? cid : undefined);
};

/**
 * What a page calls the request it shows, and sends back to answer exactly that one: its id, which stays when it is written
 * again, or its version. The version also stands for an id with a quote or a backslash, which could be too long as JSON
 * for the row of an ending. Undefined for a request with neither, which is not shown.
 */
export const shownAs = ({
  value,
  cid,
}: {
  readonly value: unknown;
  readonly cid?: string | null;
}): string | undefined => {
  const id = idOf(value);
  if (id !== undefined && !/["\\]/.test(id)) return `id:${id}`;
  return typeof cid === "string" ? `cid:${cid}` : undefined;
};
/** The id in the name `shown`; undefined where it is a version. */
export const idShown = (shown: string): string | undefined => (shown.startsWith("id:") ? shown.slice(3) : undefined);
/** Whether `yes`, a delivery of the member's, is to the request `shown`. One that keeps no id counts for any without one. */
export const isYesToShown = (yes: unknown, shown: string): boolean => {
  const name = shownAs({ value: { requestId: field(yes, "responseTo") ?? field(yes, "requestId") } });
  return name === undefined ? idShown(shown) === undefined : name === shown;
};

/**
 * Whether the member's `answer` to someone answers `request` of theirs: it names it, or it answers all they asked `until`
 * then, as lifting a block does. Without ids on either side their times decide.
 */
const answersIt = (answer: unknown, request: unknown): boolean => {
  const [id, named] = [idOf(request), idOf(answer)];
  if (named !== undefined && nameOf(request) === named) return true;
  const until = field(answer, "until") ?? (id === undefined && named === undefined ? field(answer, "createdAt") : null);
  const at = field(request, "createdAt");
  return typeof until === "string" && typeof at === "string" && !madeSince(at, until);
};

/**
 * Whether `request`, dated after `now` by a clock that is ahead, may be from before the block that `answer` lifted: its
 * server was away then, so the answer could not name it. Whoever reads it first names it (`settleInbox`).
 */
export const unnamed = (answer: unknown, request: unknown, now: string): boolean =>
  typeof field(answer, "until") === "string" &&
  idOf(answer) === undefined &&
  nameOf(request) !== undefined &&
  madeSince(field(request, "createdAt"), now);

export const isAnswered = (answer: unknown, request: unknown, now: string): boolean =>
  answersIt(answer, request) || unnamed(answer, request, now);

/**
 * Whether `me`'s follow of `other`, made at `createdAt`, has ended whatever the record says: `me` ended it, or `other`
 * took them off or blocked them. After the latter two a new follow is a new one: anyone may follow anyone, and one who
 * is blocked is not told.
 */
export const followEndedBy = (ended: readonly Closing[], me: Did, other: string, createdAt: unknown): boolean =>
  ended.some(
    (each) =>
      (each.action === "unfollow" &&
        each.actor === me &&
        each.other === other &&
        // Settling, the follow that ended is gone, and only the other's list is left.
        (each.state !== "settling" || !madeSince(createdAt, each.askedAt))) ||
      ((each.action === "remove_follower" || each.action === "block") &&
        each.actor === other &&
        each.other === me &&
        !madeSince(createdAt, each.askedAt)),
  );

/** Whether `record` belongs to the friendship `attempt`, by its own request id or by the one the other person sent. */
export const ofAttempt = (record: unknown, attempt: string | null): boolean =>
  attempt === null || idOf(record) === attempt || field(record, "peerRequestId") === attempt;

/**
 * Whether `ending`, a notice or the other person's record, is about the friendship `record`. Without ids, which only the
 * oldest records lack, it is when it is not from before it.
 */
export const isEndOf = (ending: unknown, record: unknown): boolean => {
  const [theirs, ours] = [idOf(ending), idOf(record)];
  if (theirs === undefined && ours === undefined)
    return String(field(ending, "createdAt")) >= String(field(record, "createdAt"));
  return (theirs !== undefined && ofAttempt(record, theirs)) || (ours !== undefined && ofAttempt(ending, ours));
};

/**
 * Whether `me`'s friendship with `other`, as `record` has it, has ended whatever the record says. Until it is known which
 * one was ended, any between them has; after that a new one is not touched. A request `me` waits on is only over when
 * `me` withdrew it.
 */
export const friendEndedBy = (ended: readonly Closing[], me: Did, other: string, record: unknown): boolean =>
  ended.some(
    (each) =>
      each.action === "end_friendship" &&
      ((each.actor === me && each.other === other) ||
        (each.actor === other && each.other === me && field(record, "state") === "accepted")) &&
      ofAttempt(record, each.attempt),
  );

/** Whether `record`, `me`'s friendship with `other`, holds: accepted, and ended by neither. */
export const friendStands = (ended: readonly Closing[], me: Did, other: string, record: unknown): boolean =>
  field(record, "state") === "accepted" && !friendEndedBy(ended, me, other, record);

/**
 * Whether the friendship `record` answers `request` too: it is of the same attempt, or from before the two became
 * friends, as one of two that crossed is. One asked for since is by somebody whose own side no longer has the friendship.
 */
export const settledBy = (record: unknown, request: unknown): boolean => {
  const [id, since] = [idOf(request), field(record, "createdAt")];
  if (id !== undefined && ofAttempt(record, id)) return true;
  return typeof since === "string" && !madeSince(field(request, "createdAt"), since);
};

/** Whether `me` blocked `other` and their records do not say so yet. */
export const blockEnded = (ended: readonly Closing[], me: Did, other: string): boolean =>
  ended.some((each) => each.action === "block" && each.actor === me && each.other === other);

/** Who is still on `me`'s followers list and is a follower no more. */
export const lostFollowers = (ended: readonly Closing[], me: Did): ReadonlySet<string> =>
  new Set(
    ended.flatMap(({ actor, other, action }) =>
      (action === "remove_follower" || action === "block" || action === "admit_followers") && actor === me
        ? [other]
        : action === "unfollow" && other === me
          ? [actor]
          : [],
    ),
  );

/**
 * The audiences of `owner` whose pages `viewer` may not read, whatever the member lists still say. What the viewer ended
 * shows in their own side (`followEndedBy`), which a page for followers or friends asks as well, and whom the owner
 * blocked is asked first of all (`safety`).
 */
export function closedAudiences(ended: readonly Closing[], owner: Did, viewer: Did): ReadonlySet<Audience> {
  const closed = new Set<Audience>();
  for (const { actor, other, action } of ended) {
    if (actor !== owner || other !== viewer) continue;
    if (action === "remove_chosen") closed.add("chosen");
    if (action === "remove_follower") closed.add("followers");
    if (action in GRANTED) closed.add(GRANTED[action as StaleGrant["action"]]);
  }
  return closed;
}
