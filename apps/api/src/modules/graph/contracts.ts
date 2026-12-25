// What the graph routes call (src/modules/graph/graph.ts `createGraph`), and what the graph asks of the store of access a
// member took back (libs/postgres/access-ended.ts), with what that store has to know of each ask. No Elysia here.
import type { Did } from "../../shared/identity/index.ts";
import { type Audience, AUDIENCE_SPACES } from "../../shared/records/audience.ts";
import type { Failure, Graph } from "./graph.ts";

/** Why a graph call did not work; chat answers its lookups with the same words. */
export type { Failure };

export type GraphPort = Pick<
  Graph,
  | "side"
  | "access"
  | "relationship"
  | "blocked"
  | "sync"
  | "ask"
  | "end"
  | "answer"
  | "removeFollower"
  | "inbox"
  | "chosen"
  | "choose"
  | "safety"
  | "block"
  | "unblock"
  | "mute"
  | "hidden"
>;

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
  /**
   * The friendship it ends, by its request id, once that is known. With a block or an unfollow, that the other person is
   * still to be told (`TO_TELL`); with an unfollow that settles, what had ended when they were taken off (./inbox.ts).
   */
  readonly attempt: string | null;
  /** The record they meant, read before this was recorded; undefined when it could not be read in time. */
  readonly record: Seen | undefined;
};

/**
 * The `attempt` of a removal whose records no longer show that the other person has to be told: the blocked one is off
 * the followers list, or the follow is gone that was only found while finishing the unfollow.
 */
export const TO_TELL = {
  block: "followed",
  unfollow: "untold",
  remove_follower: null,
  remove_chosen: null,
  end_friendship: null,
} as const satisfies Readonly<Record<EndedAction, string | null>>;

/**
 * The `attempt` of a removal whose records are done, and what it changes besides them is not (./removals.ts). Someone else
 * may choose the id of a friendship, which is kept in the same place, so this is what no id can be (`idOf`).
 */
export const RECORDS_DONE = "\u00a7last";

/**
 * The record a relationship is in, by when it was made and its request id; null for none. `declined`: the member said no
 * to a request (./removals.ts `decline`), and the rest names what an earlier end of the same meant. With none, `at` is ""
 * and `id` the friendship a yes under way would have made. `at` is "" as well where only the name of the friendship the
 * member was shown is known (./friendships.ts `named`); `by` is then whose request that is, the member's or the other
 * person's, or that their record did not say it. `request`, beside `declined`, is the one request the no is to, as the page
 * showed it (./ended.ts `shownAs`); a row from before that was kept has none, and is a no to all they had asked until then.
 */
export type Seen = {
  readonly at: string;
  readonly id?: string;
  readonly by?: "mine" | "theirs" | "unsaid";
  readonly declined?: true;
  readonly request?: string;
} | null;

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

/** Whether the page of the other person shows whoever ended this less from now on too; the asker's own always counts. */
export const closesTheirs = (action: EndedAction): boolean => action === "unfollow" || action === "end_friendship";

/** Every method throws when the store cannot answer. */
export type AccessEnded = {
  /** What either of two people ended with the other, and what lets one of them in no more. */
  readonly between: (one: Did, other: Did) => Promise<readonly Closing[]>;
  /** The same for `did` and anyone. */
  readonly of: (did: Did) => Promise<readonly Closing[]>;
  /**
   * Records what `actor` asks for now, all of `actions` or none, over an earlier ask for the same, with a visit by the
   * graph job in case the caller is cut off, and tells answers already on their way that the pages it closes have
   * changed. What lets the person in and is not checked yet is `stale` from then on (`GIVES_UP`). `records` names what
   * they meant, where it is known; asked again with nothing left there, it stays what it was, and so does that someone is
   * still to be told (`TO_TELL`). `finished` takes the visit back. `kept` is false when either account is erased or being erased: no row
   * names it then, so the caller has to finish `ended` itself. Asked with `since` (`versions`), it records nothing and
   * answers null when either ended something after that. The `since` it answers is from right after this ask.
   */
  readonly begin: (
    ask: Pick<Ended, "actor" | "other" | "askedAt"> & {
      readonly actions: readonly EndedAction[];
      readonly records?: Readonly<Partial<Record<EndedAction, Seen | undefined>>>;
      readonly since?: string;
    },
  ) => Promise<{
    readonly ended: readonly Ended[];
    readonly kept: boolean;
    readonly since: string;
    readonly finished: () => Promise<void>;
  } | null>;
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
   * forgotten, as it is by `takenOff`, once the person is off the list again or, where they stay, was told of. Where
   * another attempt at the same is under way or was left behind, or this one is not `settled` because a write of it may
   * still land or its notice is not out yet, it stays, and the graph job looks at the list.
   */
  readonly admitting: (ask: Admission & { readonly since: string }) => Promise<{
    readonly stands: (settled: boolean) => Promise<boolean>;
    readonly takenOff: () => Promise<void>;
  } | null>;
  /** What was left behind of the lists of `owner`. */
  readonly admissions: (owner: Did) => Promise<readonly LeftAdmission[]>;
  /** Forgets `admission`; false when it is gone, was made anew, or has become `stale` since it was read. */
  readonly forget: (admission: LeftAdmission) => Promise<boolean>;
  /**
   * Notes that the other person of `ended` is still to be told (`TO_TELL`), with the latest ask for the same: one made
   * since finds the records as this one leaves them. False when none is unfinished.
   */
  readonly tellLater: (ended: Ended) => Promise<boolean>;
  /** Moves `ended` along; false when it is gone or was asked for again. */
  readonly update: (ended: Ended, now: Pick<Ended, "state" | "attempt">) => Promise<boolean>;
  /** Forgets `ended`; false when it is gone or was asked for again. */
  readonly clear: (ended: Ended) => Promise<boolean>;
};
