// Access a member took back, from the moment they asked until every record says the same. A removal is several writes to
// data servers that may be away, so it is recorded in Postgres before the first of them, and while it stands the person
// gets nothing through that relationship, whatever the records say. It only ever takes access away: no row, state or
// retry gives any (docs/decisions/0025). The records stay the only place that says who is connected to whom.
import type { Did } from "../../shared/identity/index.ts";
import { type Audience, AUDIENCE_SPACES } from "../../shared/records/audience.ts";
import { field, idOf } from "./types.ts";

/** What the member asked for. Each says who loses what, which an "unfollow" and a "remove follower" do differently. */
export type EndedAction = "remove_chosen" | "remove_follower" | "unfollow" | "end_friendship" | "block";

/**
 * `pending`: writes of the member's own are left. `settling`: theirs are done, and the other person's records are still
 * to follow. `conflict`: a record was made anew elsewhere meanwhile, so only the member asking again ends it.
 */
export type EndedState = "pending" | "settling" | "conflict";

export type Ended = {
  readonly actor: Did;
  readonly other: Did;
  readonly action: EndedAction;
  /** Names this ask: whatever finishes an earlier one leaves it alone. */
  readonly version: string;
  /** When they asked, written as records write times. */
  readonly askedAt: string;
  readonly state: EndedState;
  /** The friendship it ends, by its request id, once that is known. */
  readonly attempt: string | null;
  /** The record they meant, read before this was recorded; undefined when it could not be read in time. */
  readonly record: Seen | undefined;
};

/** The record a relationship is in, by when it was made and its request id; null for none. */
export type Seen = { readonly at: string; readonly id?: string } | null;
export function seenOf(record: unknown): Seen {
  if (record === undefined) return null;
  const id = idOf(record);
  return { at: String(field(record, "createdAt")), ...(id === undefined ? {} : { id }) };
}
/** Whether `record` is the one `seen` names: a friendship by its request, which stays while the rest is brought up to date. */
export const isSeen = (record: unknown, seen: Seen): boolean =>
  seen !== null &&
  (seen.id === undefined
    ? idOf(record) === undefined && String(field(record, "createdAt")) === seen.at
    : ofAttempt(record, seen.id));
/**
 * Whether `record` is another than the one the member meant, so another app made it. Where there was none, or it could
 * not be read, only one made since they asked is.
 */
export const madeElsewhere = (record: unknown, { askedAt, record: meant }: Ended): boolean =>
  record !== undefined &&
  (meant === undefined || meant === null ? madeSince(field(record, "createdAt"), askedAt) : !isSeen(record, meant));

/** The lists of a member's that let the people on them in. */
export type AdmittingList = (typeof AUDIENCE_SPACES)[Audience];
/** `person` being put on `list` of `owner`. `made`: when the follow that this is for was made; null when it was there before. */
export type Admission = {
  readonly owner: Did;
  readonly person: Did;
  readonly list: AdmittingList;
  readonly made: string | null;
};
/**
 * One whose list is not checked yet: `stale` once either ended what it gives. The write may still be on its way, so the
 * list is looked at again in `againMs`; null when this look is the last.
 */
export type LeftAdmission = Admission & {
  readonly version: string;
  readonly stale: boolean;
  readonly againMs: number | null;
};
/** A list that may still name someone who was let in before that was ended, so it counts for nothing. */
export type StaleGrant = {
  readonly actor: Did;
  readonly other: Did;
  readonly action: "admit_followers" | "admit_friends" | "admit_chosen";
};
/** Everything recorded that takes access away. */
export type Closing = Ended | StaleGrant;
const GRANTED = { admit_followers: "followers", admit_friends: "friends", admit_chosen: "chosen" } as const;
const FOLLOWERS = AUDIENCE_SPACES.followers;
/** The lists each takes someone off: of whoever ended it, or of the other person. */
export const GIVES_UP: Readonly<
  Record<EndedAction, { readonly own: readonly AdmittingList[]; readonly theirs: readonly AdmittingList[] }>
> = {
  remove_chosen: { own: [AUDIENCE_SPACES.chosen], theirs: [] },
  remove_follower: { own: [FOLLOWERS], theirs: [] },
  unfollow: { own: [], theirs: [FOLLOWERS] },
  end_friendship: { own: [AUDIENCE_SPACES.friends], theirs: [AUDIENCE_SPACES.friends] },
  block: { own: Object.values(AUDIENCE_SPACES), theirs: [] },
};
export const isEnded = (each: Closing): each is Ended => !(each.action in GRANTED);

/** What finishing one came to: its records say it too, or the row stands without anything left to try. */
export type Finished = "done" | "stands";
export const DONE = { ok: true as const, value: "done" as const };
export const STANDS = { ok: true as const, value: "stands" as const };

/** Every method throws when the store cannot answer. */
export type AccessEnded = {
  /** What either of two people ended with the other, and what lets one of them in no more. */
  readonly between: (one: Did, other: Did) => Promise<readonly Closing[]>;
  /** The same for `did` and anyone. */
  readonly of: (did: Did) => Promise<readonly Closing[]>;
  /**
   * Records what `actor` asks for now, all of `actions` or none, over an earlier ask for the same, with a visit by the
   * graph job in case the caller is cut off, and tells answers already on their way that the pages it closes have
   * changed. What lets the person in and is not checked yet is `stale` from then on (`GIVES_UP`). `records` names what they meant, where it is known; asked again with nothing left there, it stays what it
   * was. `finished` takes the visit back. `kept` is false when either account is erased or being erased: no row
   * names it then, so the caller has to finish `ended` itself.
   */
  readonly begin: (
    ask: Pick<Ended, "actor" | "other" | "askedAt"> & {
      readonly actions: readonly EndedAction[];
      readonly records?: Readonly<Partial<Record<EndedAction, Seen | undefined>>>;
    },
  ) => Promise<{ readonly ended: readonly Ended[]; readonly kept: boolean; readonly finished: () => Promise<void> }>;
  /**
   * Names the last time either of two people ended anything, with anyone. It stays when what they ended is finished, so
   * someone who lets the other in compares it with the one from before they began, and what was ended since then wins.
   * An erasure counts as well, and so does coming back after one.
   */
  readonly versions: (one: Did, other: Did) => Promise<string>;
  /**
   * Records that `person` is about to be put on a list, with a visit to `owner` by the graph job in case the caller is
   * cut off; null, and nothing recorded, when either ended something since `since` (`versions`) or their account is
   * being erased. `stands`, asked once the list was written, is whether neither ended it meanwhile. If so it is
   * forgotten, as it is by `takenOff`, once the person is off the list again. Where another attempt at the same is under
   * way or was left behind, or this one is not `settled` because a write of it may still land, it stays, and the graph
   * job looks at the list.
   */
  readonly admitting: (ask: Admission & { readonly since: string }) => Promise<{
    readonly stands: (settled: boolean) => Promise<boolean>;
    readonly takenOff: () => Promise<void>;
  } | null>;
  /** What was left behind of the lists of `owner`. */
  readonly admissions: (owner: Did) => Promise<readonly LeftAdmission[]>;
  /** Forgets `admission`; false when it is gone, was made anew, or has become `stale` since it was read. */
  readonly forget: (admission: LeftAdmission) => Promise<boolean>;
  /** Moves `ended` along; false when it is gone or was asked for again. */
  readonly update: (ended: Ended, now: Pick<Ended, "state" | "attempt">) => Promise<boolean>;
  /** Forgets `ended`; false when it is gone or was asked for again. */
  readonly clear: (ended: Ended) => Promise<boolean>;
};

/** Whether the page of the other person shows whoever ended this less from now on too; the asker's own always counts. */
export const closesTheirs = (action: EndedAction): boolean => action === "unfollow" || action === "end_friendship";

/** Whether `at`, a record's `createdAt`, is after `askedAt`. A record that does not say is taken for an older one. */
export const madeSince = (at: unknown, askedAt: string): boolean =>
  typeof at === "string" && Date.parse(at) > Date.parse(askedAt);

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
