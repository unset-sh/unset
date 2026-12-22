// Who may read a page whose own record says it is public or for signed-in members: the one place this is decided, asked
// for every reader but the owner and for the listings search engines get, and the same whichever authorizer decides. A
// page for followers, friends or chosen people is its space's to open, and asks `mayOpen` here first. A reason to hold
// every page of an owner's back that no authorizer knows (an account's status) joins `notClosed` here, and one that holds
// only a level back (a restriction not carried out yet) joins `decide`.
import { type Authorizer, type Decision, ownProfile, type Principal, principalOf } from "./index.ts";
import type { Did } from "../identity/index.ts";

/**
 * What unset.sh holds about whoever a page belongs to. `member`: an account that signed in here. `outsider`: nothing at
 * all, which a read has established: no account, no erasure done or under way, no level recorded. `closed`: erased or
 * being erased, back from it with their page not read again yet, a page nobody could read for a day, or traces without the account they
 * belong to.
 */
export type Standing = "member" | "outsider" | "closed";

export type PublicPages = {
  /** `level` is what the page's own record says. */
  mayRead(principal: Principal, owner: Did, level: "public" | "signed-in"): Promise<Decision>;
  /**
   * Whether anything of the page may be shown to someone else at all, whatever level its record says. `allow` opens
   * nothing: the page's space, or the authorizer, still decides for whom.
   */
  mayOpen(owner: Did): Promise<Decision>;
  /** Those of `owners` whose public page a visitor may read; one that cannot be decided is left out. */
  openToVisitors(owners: readonly Did[]): Promise<ReadonlySet<Did>>;
};

export function createPublicPages({
  authorizer,
  standings,
  recorded,
}: {
  readonly authorizer: Pick<Authorizer, "may">;
  /** Each owner's standing in Postgres, in one read. Throws when it cannot tell. */
  readonly standings: (owners: readonly Did[]) => Promise<ReadonlyMap<Did, Standing>>;
  /** OpenFGA, whose facts can be older than those in Postgres; asked only about an outsider. */
  readonly recorded: Pick<Authorizer, "may">;
}): PublicPages {
  const notClosed = (standing: Standing | undefined): Decision => {
    if (standing === undefined) return "unavailable";
    return standing === "closed" ? "deny" : "allow";
  };
  const decide = async (
    principal: Principal,
    owner: Did,
    level: "public" | "signed-in",
    standing: Standing | undefined,
  ): Promise<Decision> => {
    const open = notClosed(standing);
    if (open !== "allow") return open;
    if (standing === "member" || level === "signed-in") return authorizer.may(principal, "read", ownProfile(owner));
    // Someone with public unset records who never signed in here: their record decides, if OpenFGA knows nothing of them
    // either. It would let them read their own page had it an owner or a level for it (one for the owner alone leaves
    // only the owner), so a denial says it holds neither.
    const known = await recorded.may(principalOf({ did: owner }), "read", ownProfile(owner));
    if (known === "unavailable") return "unavailable";
    return known === "deny" ? "allow" : "deny";
  };
  const standingsOf = (owners: readonly Did[]) => standings(owners).catch((): ReadonlyMap<Did, Standing> => new Map());

  return {
    mayRead: async (principal, owner, level) =>
      decide(principal, owner, level, (await standingsOf([owner])).get(owner)),
    mayOpen: async (owner) => notClosed((await standingsOf([owner])).get(owner)),
    async openToVisitors(owners) {
      if (owners.length === 0) return new Set();
      const known = await standingsOf(owners);
      const decided = await Promise.all(
        owners.map(async (owner) =>
          (await decide(principalOf(null), owner, "public", known.get(owner))) === "allow" ? [owner] : [],
        ),
      );
      return new Set(decided.flat());
    },
  };
}
