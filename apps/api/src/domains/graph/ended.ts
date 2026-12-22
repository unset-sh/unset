// Access a member took back, from the moment they asked until every record says the same. A removal is several writes to
// data servers that may be away, so it is recorded in Postgres before the first of them, and while it stands the person
// gets nothing through that relationship, whatever the records say. It only ever takes access away: no row, state or
// retry gives any (docs/decisions/0025). The records stay the only place that says who is connected to whom.
import type { Did } from "../identity/index.ts";
import type { Audience } from "../profile/audience.ts";

/** What the member asked for. Each says who loses what, which an "unfollow" and a "remove follower" do differently. */
export type EndedAction = "remove_chosen";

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
  readonly attempt: string | null;
};

/** Every method throws when the store cannot answer. */
export type AccessEnded = {
  /** What either of two people ended with the other. */
  readonly between: (one: Did, other: Did) => Promise<readonly Ended[]>;
  /** What `did` ended with anyone, and anyone with them. */
  readonly of: (did: Did) => Promise<readonly Ended[]>;
  /**
   * Records what `actor` asks for now, over an earlier ask for the same, with a visit by the graph job in case the
   * caller is cut off, and tells answers already on their way that the page of each in `pages` has changed.
   * `finished` takes the visit back.
   */
  readonly begin: (
    ask: Pick<Ended, "actor" | "other" | "action" | "askedAt">,
    pages: readonly Did[],
  ) => Promise<{ readonly ended: Ended; readonly finished: () => Promise<void> }>;
  /** Forgets `ended`; false when it is gone or was asked for again. */
  readonly clear: (ended: Ended) => Promise<boolean>;
};

/** Whose pages show someone less from the moment this is asked. */
export function pagesClosed({ actor }: Pick<Ended, "actor" | "other" | "action">): readonly Did[] {
  return [actor];
}

/** The audiences of `owner` whose pages `viewer` may not read, whatever the member lists still say. */
export function closedAudiences(ended: readonly Ended[], owner: Did, viewer: Did): ReadonlySet<Audience> {
  const closed = new Set<Audience>();
  for (const { actor, other, action } of ended) {
    if (action === "remove_chosen" && actor === owner && other === viewer) closed.add("chosen");
  }
  return closed;
}
