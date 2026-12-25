// Who may read a page whose own record says it is public or for signed-in members: the one place this is decided, asked
// for every reader but the owner and for the listings search engines get. A
// page for followers, friends or chosen people is its space's to open, and asks `mayOpen` here first. A reason to hold
// every page of an owner's back that the authorizer does not know joins `opens` here, and one that holds
// only a level back (a restriction not carried out yet) joins `decide`.
import { type Authorizer, type Decision, ownProfile, type Principal, principalOf } from "./index.ts";
import type { Did } from "../identity/index.ts";

/**
 * What unset.sh holds about whoever a page belongs to. `member`: an account that signed in here. `outsider`: nothing at
 * all, which a read has established: no account, no erasure done or under way, no level recorded. `newcomer`: a member who
 * has not agreed to the terms yet: their page is as a member's, and they read as a visitor. `leaving`: erased
 * or being erased, also once they signed in again, until they agree to the terms; or a newcomer whose page is closed. `closed`: their page only: back from an
 * erasure and not read again yet, one nobody could read for a day, or traces without the account they
 * belong to. `inactive`: a member whose account its host reports deactivated, suspended or taken down.
 */
export type Standing = "member" | "newcomer" | "outsider" | "leaving" | "closed" | "inactive";
/** Each owner's standing in Postgres, in one read. Throws when it cannot tell. */
export type StandingsOf = (owners: readonly Did[]) => Promise<ReadonlyMap<Did, Standing>>;

/** Whether an owner of this standing shows their page to anyone else at all; not known for one that was not read. */
export function opens(standing: Standing | undefined): Decision {
  switch (standing) {
    case "member":
    case "newcomer":
    case "outsider":
      return "allow";
    case "leaving":
    case "closed":
    case "inactive":
      return "deny";
    // Not read, or a word this version does not know.
    default:
      return "unavailable";
  }
}

/** How someone of this standing, who is signed in, reads other people's pages: as a visitor does while inactive, leaving, or before they
 * agreed to the terms. */
export function readerOf(standing: Standing | undefined): "member" | "visitor" | "unknown" {
  if (standing === undefined) return "unknown";
  return standing === "inactive" || standing === "leaving" || standing === "newcomer" ? "visitor" : "member";
}

export type PublicPages = {
  /** `level` is what the page's own record says. */
  mayRead(principal: Principal, owner: Did, level: "public" | "signed-in"): Promise<Decision>;
  /**
   * Whether anything of the page may be shown to someone else at all, whatever level its record says. `allow` opens
   * nothing: the page's space, or the authorizer, still decides for whom.
   */
  mayOpen(owner: Did): Promise<Decision>;
  /** `readerOf` for `reader`'s standing now. */
  readsAs(reader: Did): Promise<"member" | "visitor" | "unknown">;
  /** Those of `owners` whose public page a visitor may read; one that cannot be decided is left out. */
  openToVisitors(owners: readonly Did[]): Promise<ReadonlySet<Did>>;
};

export function createPublicPages({
  authorizer,
  standings,
}: {
  readonly authorizer: Pick<Authorizer, "may">;
  readonly standings: StandingsOf;
}): PublicPages {
  const decide = async (
    principal: Principal,
    owner: Did,
    level: "public" | "signed-in",
    standing: Standing | undefined,
  ): Promise<Decision> => {
    const open = opens(standing);
    if (open !== "allow") return open;
    if (standing === "member" || standing === "newcomer" || level === "signed-in")
      return authorizer.may(principal, "read", ownProfile(owner));
    // Someone with public unset records who never signed in here: their record decides.
    return "allow";
  };
  const standingsOf = (owners: readonly Did[]) => standings(owners).catch((): ReadonlyMap<Did, Standing> => new Map());

  return {
    mayRead: async (principal, owner, level) =>
      decide(principal, owner, level, (await standingsOf([owner])).get(owner)),
    mayOpen: async (owner) => opens((await standingsOf([owner])).get(owner)),
    readsAs: async (reader) => readerOf((await standingsOf([reader])).get(reader)),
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
