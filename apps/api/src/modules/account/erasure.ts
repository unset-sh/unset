// Deleting a member's unset.sh account: everything unset.sh keeps about them goes and its access to their AT Protocol
// account ends. The account stays on their PDS, and so do its records unless the member asks for ?records=delete,
// which deletes every record unset.sh wrote there first. Step order and retry rules are in docs/domains.md.
import type { ErasedMember, ErasureId } from "./contracts.ts";
import type { AuthzFacts } from "../../shared/authz/index.ts";
import type { ChatAccountStore } from "../../domains/chat/account.ts";
import type { ChatAccountLifecycle } from "../../domains/chat/lifecycle.ts";
import type { Did } from "../../shared/identity/index.ts";

/** Why an erasure was queued: the member deleted their account, or the sign-up sweep found it abandoned. */
export type ErasureKind = "deletion" | "abandoned";

/** A sign-up that never agreed to the terms, with no sign-in for this long, is abandoned (Alex's 30-day rule). */
export const ABANDONED_AFTER = "30 days";

export type RetryOutcome = "done" | "returned" | "failed";

/**
 * Erasures not yet confirmed finished. One is recorded before its first step and stays until the retry finds the
 * member's user gone, or the member is back (`returned`); a retry and a sign-in for one DID never run at once.
 */
export type ErasedMembers = {
  /**
   * Records that `did`'s erasure began, and answers which one is on record now. A member's own deletion signs them out
   * everywhere with that same write (migration deletion_start), and its start never moves: asking again changes nothing.
   * One already queued as abandoned becomes a deletion that starts now. `asked`: whose deletion it is, and the request it
   * comes from. The request is used up in the same transaction. When it is no longer kept, cancelled or used, or the
   * account is another user's by now, this throws and nothing begins.
   */
  begin(did: Did, asked?: Pick<ErasedMember, "userId" | "request">): Promise<ErasureId>;
  /** Whether `erasure` is the one on record: until it is not, nothing the account that follows it has is there yet. */
  onRecord(did: Did, erasure: ErasureId): Promise<boolean>;
  /** Whether `did`'s account is erased or being erased. */
  leaving(did: Did): Promise<boolean>;
  /**
   * Queues `did` as an abandoned sign-up, if it still is one (ABANDONED_AFTER) in the moment it is queued: someone who
   * agreed or signed in since the sweep read them stays. Answers whether it is queued.
   */
  queueAbandoned(did: Did): Promise<boolean>;
  /** Every DID with an erasure on record. */
  queued(): Promise<readonly string[]>;
  /** Whether the member asked to be deleted and that is on record: until their user is gone, nobody signs in to it. */
  deleting(did: Did): Promise<boolean>;
  /** DIDs whose retry is due at `at`, the longest waiting first, at most `limit`. */
  due(at: Date, limit: number): Promise<readonly Did[]>;
  /**
   * Runs `work` on the erasure (when and why it began, whose account it is about, and which try this is), unless it is no longer due. "done"
   * forgets it and keeps the DID erased; "returned" forgets it too, the member being back, and leaves a DID already erased so until they agree to the terms; "failed" (or a throw) waits
   * longer before the next try. `held` aborts if either lock is lost, and `work` stops then. Answers
   * the outcome, or "skipped", also when another erasure, or none, is on record by then: nothing is changed.
   */
  retry(
    did: Did,
    at: Date,
    work: (erasure: {
      id: ErasureId;
      since: Date;
      kind: ErasureKind;
      attempt: number;
      /** Null for an erasure recorded before this was kept. */
      userId: string | null;
      held: AbortSignal;
    }) => Promise<RetryOutcome>,
  ): Promise<RetryOutcome | "skipped">;
  /**
   * Takes `did`'s erasure off record: an abandoned sign-up signed in again, or someone `signedUp` as a new user after
   * their old one was deleted. A deletion the member asked for is not taken off by a sign-in on the old user. A DID that
   * was erased stays so to everyone else until its member agrees to the terms (migration agreed_comes_back).
   */
  returned(did: Did, signedUp: boolean): Promise<void>;
  /**
   * Runs `work` for every erased member it has not yet succeeded for a day or more after their erasure, the earliest
   * first, in the DID's turn for an erasure and leaving out one who has come back. So each stays due however long the
   * jobs or `work`'s store were away. Answers for how many; when some failed it throws after the others. The lock can be
   * lost while `work` waits and the member come back: `still` says whether they are gone, for `work` to ask once it knows
   * what it would delete. `plugins` are those they had installed, kept until this is done with them. One who came back is
   * left alone, and is no failure.
   */
  again(
    work: (did: Did, still: () => Promise<boolean>, plugins: readonly string[]) => Promise<void>,
    signal: AbortSignal,
  ): Promise<number>;
  /** How many erased members `again` has not finished with a week after their erasure: someone has to look. */
  overdue(): Promise<number>;
  /** Runs `work` in the DID's turn for an erasure, which a retry has while it rechecks and erases. */
  serialize<T>(did: Did, work: () => Promise<T>): Promise<T>;
};

/**
 * The rows the API's own role keeps about a member, all deleted in one transaction (libs/postgres), which throws when
 * that erasure is no longer on record: a member who signed in again took it off.
 */
export type MemberRows = { forget(member: ErasedMember & { readonly erasure: ErasureId }): Promise<void> };

export type ErasurePorts = {
  readonly chatAccounts: Pick<ChatAccountStore, "find">;
  /**
   * The chat lifecycle's erase (domains/chat/lifecycle.ts): the Matrix user deactivated and erased and the door's rows
   * deleted. Undefined where chat or its erase key is not configured.
   */
  readonly eraseChat: ChatAccountLifecycle["erase"] | undefined;
  /** Told when a chat row that is not pending goes without the lifecycle, chat not being configured. */
  readonly chatUnconfigured?: () => void;
  /**
   * Deletes what every plugin stored for the member (modules/plugins/stored.ts `forget`), whether or not plugins can
   * run. Throws while any may be left, which keeps the installations that name it. `still`: whether this erasure is on
   * record, asked once it is known what would be deleted.
   */
  readonly forgetPlugins: (did: Did, still: () => Promise<boolean>) => Promise<void>;
  readonly rows: MemberRows;
  /** Records the erasure before anything else, so the retry finds it whichever step stops it. */
  readonly erased: Pick<ErasedMembers, "begin" | "onRecord">;
  /**
   * Asked right before each step: whether this process still keeps the member's sign-ins out. A process that slept may
   * have let one in, and what that member has now is not the erasure's to take.
   */
  readonly stillAlone: () => Promise<boolean>;
  /** Signs every browser of the user out. A deletion did so as it started; an abandoned sign-up may still have one. */
  readonly endSessions: (userId: string) => Promise<void>;
  /** Revokes the AT Protocol grant and deletes its token set (libs/atproto/oauth/grant.ts `end`). */
  readonly endGrant: (did: Did, deadline: AbortSignal) => Promise<void>;
  /**
   * Takes unset's grants on communities that came through the member out of use, to be revoked at each community's
   * server within a day (libs/postgres/group-grant-ends.ts); the communities stay theirs.
   */
  readonly endGroupGrants: (did: Did, erasure: ErasureId) => Promise<void>;
  readonly facts: Pick<AuthzFacts, "forgetMember">;
  /**
   * Drops this process's cached DID document and handle verdict for the member once the erasure is done; other
   * processes' copies expire within IDENTITY_CACHE_TTL_S.
   */
  readonly forgetCaches?: (did: Did) => void;
};

/** The step that did not finish. Nothing after it ran; everything before it is done and safe to repeat. */
export type ErasureStep = "start" | "chat" | "groups" | "plugins" | "rows" | "grant" | "facts";

export class ErasureIncomplete extends Error {
  override readonly name = "ErasureIncomplete";
  readonly step: ErasureStep;
  constructor(step: ErasureStep, options?: ErrorOptions) {
    super(`erasure: ${step} did not finish`, options);
    this.step = step;
  }
}

async function stepOf<T>(name: ErasureStep, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (cause) {
    throw cause instanceof ErasureIncomplete ? cause : new ErasureIncomplete(name, { cause });
  }
}

/** Erases `member`, or throws ErasureIncomplete naming the step that failed. */
export async function eraseMember(ports: ErasurePorts, member: ErasedMember, deadline: AbortSignal): Promise<void> {
  const alone = async () => {
    if (!(await ports.stillAlone())) throw new Error("erasure: the sign-in turn is lost");
  };
  // On record, it would be finished later: also for a member who signed in again since they asked for it.
  const erasure: ErasureId =
    member.erasure ?? (await stepOf("start", () => alone().then(() => ports.erased.begin(member.did, member))));
  // Each later step starts only within the deadline, which a retry also ends when it loses its locks.
  const step = (name: ErasureStep, run: () => Promise<void>) =>
    stepOf(name, async () => {
      deadline.throwIfAborted();
      await alone();
      await run();
    });
  const chatAndRows = async () => {
    // First, since it waits for nobody and their servers are asked from here on.
    await step("groups", () => ports.endGroupGrants(member.did, erasure));
    await step("chat", async () => {
      // A live Matrix account would outlive its row, so it is erased first and a failure stops here. A row already marked
      // deleted is erased again; a pending row, or no chat configured, goes with the other rows.
      // shortcut: a pending row whose user the homeserver made just before a failed markReady leaves that empty,
      // keyless user behind; erase it through the lifecycle if the maker ever marks rows in one step with the create.
      const account = await ports.chatAccounts.find(member.did);
      if (account === null || account.state === "pending") return;
      if (ports.eraseChat === undefined) return void ports.chatUnconfigured?.();
      if (!(await ports.eraseChat(member.did))) throw new ErasureIncomplete("chat");
    });
    // Before the rows, whose installations a plugin's run needs.
    await step("plugins", () => ports.forgetPlugins(member.did, () => ports.erased.onRecord(member.did, erasure)));
    await step("rows", () => ports.rows.forget({ ...member, erasure }));
  };
  await chatAndRows();
  await step("grant", async () => {
    await ports.endSessions(member.userId);
    await ports.endGrant(member.did, deadline);
  });
  // A request from another browser could have made a row again while sessions were live; with the grant gone, one more
  // pass is final.
  await chatAndRows();
  await step("facts", async () => {
    await ports.facts.forgetMember(member.did);
    // The caller deletes the user next. With the lock gone, a sign-in may ride on it since: its grant would stay behind.
    deadline.throwIfAborted();
    await alone();
  });
  ports.forgetCaches?.(member.did);
}
