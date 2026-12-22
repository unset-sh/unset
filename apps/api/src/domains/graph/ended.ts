// Access a member took back, from the moment they asked until every record says the same. A removal is several writes to
// data servers that may be away, so it is recorded in Postgres before the first of them, and while it stands the person
// gets nothing through that relationship, whatever the records say. It only ever takes access away: no row, state or
// retry gives any (docs/decisions/0025). The records stay the only place that says who is connected to whom.
import type { Did } from "../identity/index.ts";
import type { Audience } from "../profile/audience.ts";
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
};

/** The record a relationship is in, by when it was made and its request id; null for none. */
export type Seen = string | null;
export const seenOf = (record: unknown): Seen =>
  record === undefined ? null : `${String(field(record, "createdAt"))} ${idOf(record) ?? ""}`;
/** Whether another app made `record` after the member asked for `ended`; `seen` is what there was then, if that is known. */
export const madeElsewhere = (record: unknown, { askedAt }: Ended, seen: Seen | undefined): boolean =>
  madeSince(field(record, "createdAt"), askedAt) && seenOf(record) !== seen;

/** What finishing one came to: its records say it too, or the row stands without anything left to try. */
export type Finished = "done" | "stands";
export const DONE = { ok: true as const, value: "done" as const };
export const STANDS = { ok: true as const, value: "stands" as const };

/** Every method throws when the store cannot answer. */
export type AccessEnded = {
  /** What either of two people ended with the other. */
  readonly between: (one: Did, other: Did) => Promise<readonly Ended[]>;
  /** What `did` ended with anyone, and anyone with them. */
  readonly of: (did: Did) => Promise<readonly Ended[]>;
  /**
   * Records what `actor` asks for now, all of `actions` or none, over an earlier ask for the same, with a visit by the
   * graph job in case the caller is cut off, and tells answers already on their way that the pages it closes have
   * changed. `finished` takes the visit back. `kept` is false when either account is erased or being erased: no row
   * names it then, so the caller has to finish `ended` itself.
   */
  readonly begin: (
    ask: Pick<Ended, "actor" | "other" | "askedAt"> & { readonly actions: readonly EndedAction[] },
  ) => Promise<{ readonly ended: readonly Ended[]; readonly kept: boolean; readonly finished: () => Promise<void> }>;
  /**
   * Names the last time either of two people ended anything, with anyone. It stays when what they ended is finished, so
   * someone who lets the other in compares it with the one from before they began, and what was ended since then wins.
   */
  readonly versions: (one: Did, other: Did) => Promise<string>;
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
export const followEndedBy = (ended: readonly Ended[], me: Did, other: string, createdAt: unknown): boolean =>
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
export const friendEndedBy = (ended: readonly Ended[], me: Did, other: string, record: unknown): boolean =>
  ended.some(
    ({ action, actor, other: about, attempt }) =>
      action === "end_friendship" &&
      ((actor === me && about === other) ||
        (actor === other && about === me && field(record, "state") === "accepted")) &&
      ofAttempt(record, attempt),
  );

/** Whether `me` blocked `other` and their records do not say so yet. */
export const blockEnded = (ended: readonly Ended[], me: Did, other: string): boolean =>
  ended.some((each) => each.action === "block" && each.actor === me && each.other === other);

/** Who is still on `me`'s followers list and is a follower no more. */
export const lostFollowers = (ended: readonly Ended[], me: Did): ReadonlySet<string> =>
  new Set(
    ended.flatMap(({ actor, other, action }) =>
      (action === "remove_follower" || action === "block") && actor === me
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
export function closedAudiences(ended: readonly Ended[], owner: Did, viewer: Did): ReadonlySet<Audience> {
  const closed = new Set<Audience>();
  for (const { actor, other, action } of ended) {
    if (actor !== owner || other !== viewer) continue;
    if (action === "remove_chosen") closed.add("chosen");
    if (action === "remove_follower") closed.add("followers");
  }
  return closed;
}
