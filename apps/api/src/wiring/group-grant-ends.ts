// Taking back unset's access to communities whose member deleted their account or left: every minute, what is due is
// asked for at its community's server, and what was kept as long as it may be is dropped
// (libs/postgres/group-grant-ends.ts). A grant that did not move as its member left moves once the host says they have.
import type { EndedGrant, Revocation } from "../libs/atproto/group-host/revoke.ts";
import type { GrantEnd, GroupGrantEnds, Leaving } from "../libs/postgres/group-grant-ends.ts";
import type { MemberFailure, MembershipPort } from "../modules/communities/contracts.ts";
import { type Logger, warnOf } from "../shared/log/index.ts";
import { StoreError } from "../shared/store-error.ts";
import type { JobsWiring } from "./jobs.ts";

const EVERY_MS = 60_000;
/** Asked at once: a server that never answers holds up only the others of its batch, for ten seconds. */
const BATCH = 20;

type UnsavedDeps = {
  readonly log: Logger;
  readonly ends: Pick<GroupGrantEnds<EndedGrant>, "add">;
  readonly revoke: Deps["revoke"];
};

type Deps = {
  readonly log: Logger;
  readonly ends: Omit<GroupGrantEnds<EndedGrant>, "retire" | "leaving" | "add" | "overdue">;
  readonly revoke: (grant: EndedGrant, signal: AbortSignal) => Promise<Revocation>;
  /** Where someone stands with a community, by its host. Absent without a group host. */
  readonly standing?: NonNullable<MembershipPort>["standing"] | undefined;
  readonly now?: () => Date;
};

/** Failures after which the member is surely still in: the host was not asked, or keeps its only admin. */
const DID_NOT_LEAVE: readonly MemberFailure[] = ["last_admin", "session_ended", "scope_missing"];

/** How long a founding waits for the host to take back a grant that could not be saved. */
const UNSAVED_MS = 5_000;

/** Ends a grant that no row holds: at once if its server answers, else by the pass. Never throws. */
export function createUnsavedGrantEnd({ log, ends, revoke }: UnsavedDeps) {
  return async (grant: EndedGrant): Promise<void> => {
    const answer = await revoke(grant, AbortSignal.timeout(UNSAVED_MS));
    if (answer.outcome === "revoked") return;
    if (answer.outcome === "later") {
      try {
        await ends.add(grant, answer.notBefore);
        return;
      } catch {
        // Told below: Postgres, which could not save it either, is still away.
      }
    }
    log.warn("community.grant_unrevoked", {
      count: 1,
      reason: answer.outcome === "refused" ? "refused" : "never_kept",
    });
  };
}

/** `membership` whose `leave` also takes unset's grant for that member on the community out of use. */
export function endingGrants<M extends Pick<NonNullable<MembershipPort>, "leave">>(
  membership: M,
  {
    log,
    ends,
  }: { readonly log: Logger; readonly ends: Pick<GroupGrantEnds<EndedGrant>, "leaving" | "stays" | "retireOne"> },
): M {
  return {
    ...membership,
    leave: async (member, group) => {
      // First, while nothing has changed: once they have left, Postgres may be away.
      const leaving = await ends.leaving(member, group).catch((error: unknown) => {
        throw new StoreError("store.unavailable", { cause: error });
      });
      const left = await membership.leave(member, group);
      // They have left either way; the host ends the grant itself as they do.
      if (left.ok) await ends.retireOne(member, group).catch(warnOf(log, "community.grant_kept"));
      else if (leaving !== undefined && DID_NOT_LEAVE.includes(left.failure)) {
        // Only what this try noted: how an earlier one ended is for the pass to ask.
        await ends.stays(leaving).catch(warnOf(log, "community.grant_kept"));
      }
      return left;
    },
  };
}

export function createGrantEndPass({ log, ends, revoke, standing, now = () => new Date() }: Deps) {
  /** Whether the host has them in the community; undefined while it does not say, as for one who is signed out. */
  const isMember = async ({ member, group }: Leaving): Promise<boolean | undefined> => {
    const stands = await standing?.(member, group);
    return stands?.ok === true ? stands.value.status === "member" : undefined;
  };
  /**
   * Moves the grants of members who have left since. One the host says nothing of waits, but not for ever: its row names
   * the member and the community, and they asked for its end.
   */
  const endLeft = async () => {
    const check = async (leaving: Leaving & { readonly overdue: boolean }) => {
      const member = await isMember(leaving).catch((error: unknown) => {
        if (!leaving.overdue) throw error;
        return undefined;
      });
      if (member === true) await ends.stays(leaving);
      else if (member === false || leaving.overdue) await ends.retireOne(leaving.member, leaving.group);
      if (member === undefined && leaving.overdue)
        log.warn("community.leave_unconfirmed", { count: 1, reason: "no_answer" });
    };
    const leavers = await ends.takeLeaving(now(), BATCH);
    await Promise.all(leavers.map((leaving) => check(leaving).catch(warnOf(log, "community.grant_kept"))));
  };
  const end = async (grant: GrantEnd<EndedGrant>, signal: AbortSignal) => {
    const { id } = grant;
    // Kept for its next try, until its time is over.
    if ("closed" in grant) return grant.closed;
    const answer = await revoke(grant.value, signal);
    // Before it is gone, and by itself: another of its batch may fail.
    if (answer.outcome === "refused") log.warn("community.grant_unrevoked", { count: 1, reason: "refused" });
    if (answer.outcome !== "later") await ends.drop(id);
    else if (answer.notBefore !== undefined) await ends.notBefore(id, answer.notBefore);
    return answer.outcome;
  };
  return async (signal: AbortSignal): Promise<void> => {
    await endLeft();
    // Those that would outstay their time before the next pass go now.
    const { count, untried } = await ends.dropExpired(new Date(now().getTime() + EVERY_MS));
    if (count > untried) log.warn("community.grant_unrevoked", { count: count - untried, reason: "expired" });
    if (untried > 0) log.warn("community.grant_unrevoked", { count: untried, reason: "never_tried" });
    for (;;) {
      signal.throwIfAborted();
      const due = await ends.take(now(), BATCH);
      if (due.length === 0) return;
      const ended = await Promise.all(due.map((grant) => end(grant, signal)));
      const revoked = ended.filter((outcome) => outcome === "revoked").length;
      if (revoked > 0) log.info("community.grant_revoked", { count: revoked });
    }
  };
}

export function wireGrantEnds(deps: Deps, jobs: NonNullable<JobsWiring>) {
  const pass = createGrantEndPass(deps);
  return jobs.start({
    name: "community-grant-ends",
    sweeps: [{ id: "due", cron: "* * * * *" }],
    timeoutMs: 5 * EVERY_MS,
    run: (_id, signal) => pass(signal),
  });
}
