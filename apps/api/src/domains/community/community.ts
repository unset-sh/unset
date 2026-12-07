// Founding a community and changing who is in it (docs/protocol/community.md). The community's account is the only
// writer of its records; this decides, for the member asking, what it may write. The member list and role records are
// the truth, read fresh for every change; OpenFGA holds a copy that gates the routes and can only refuse.
import type { Authorizer, Decision } from "../authz/index.ts";
import type { Did } from "../identity/index.ts";
import { type Role, type RoleRefusal, roleChange } from "./roles.ts";

export type Member = { readonly did: Did; readonly role: Role };

/** The community's account on its PDS: unset acts as it. */
export type CommunityHost = {
  /** A new account under `handle` with its member space, `founder` admitted as owner, and its profile. */
  found(input: {
    readonly handle: string;
    readonly founder: Did;
    readonly name: string;
  }): Promise<{ ok: true; did: Did } | { ok: false; reason: "handle_taken" | "unavailable" }>;
  /** The member list with each one's role, or null when it could not be read. */
  members(community: Did): Promise<readonly Member[] | null>;
  /** Admits, re-roles or removes `member` (role null). False when the PDS did not take it all. */
  setMember(community: Did, member: Did, role: Role | null): Promise<boolean>;
};

export type CommunityFacts = {
  recordRole(community: Did, member: Did, role: Role): Promise<void>;
  forgetRole(community: Did, member: Did): Promise<void>;
};

export type CommunityDeps = {
  readonly host: CommunityHost;
  readonly facts: CommunityFacts;
  readonly authorizer: Authorizer;
  /** One change per community at a time across replicas, so two admins never act on the same stale list. */
  readonly serialise: <T>(community: Did, fn: () => Promise<T>) => Promise<T>;
  /** The domain community handles live under, such as `.staging.unset.name`. */
  readonly handleDomain: string;
};

/** A handle's first label: lowercase letters, digits and inner hyphens, 3 to 30 characters. */
const LABEL = /^[a-z0-9](?:[a-z0-9-]{1,28}[a-z0-9])$/;
const NAME_MAX = 64;

export type FoundRefusal = "name_invalid" | "handle_invalid" | "handle_taken";
export type ChangeRefusal = RoleRefusal | "forbidden";

type Unavailable = { readonly ok: false; readonly code: "unavailable" };
const unavailable: Unavailable = { ok: false, code: "unavailable" };
const refused = (decision: Decision) => (decision === "unavailable" ? unavailable : null);

export function createCommunities({ host, facts, authorizer, serialise, handleDomain }: CommunityDeps) {
  const principal = (did: Did) => ({ kind: "member" as const, did });
  return {
    async found(
      founder: Did,
      input: { readonly name: string; readonly label: string },
    ): Promise<{ ok: true; did: Did; handle: string } | { ok: false; code: FoundRefusal | "unavailable" }> {
      const name = input.name.trim();
      if (name === "" || [...name].length > NAME_MAX || /\p{Cc}/u.test(name))
        return { ok: false, code: "name_invalid" };
      if (!LABEL.test(input.label)) return { ok: false, code: "handle_invalid" };
      const handle = `${input.label}${handleDomain}`;
      const founded = await host.found({ handle, founder, name });
      if (!founded.ok) return founded.reason === "handle_taken" ? { ok: false, code: "handle_taken" } : unavailable;
      await facts.recordRole(founded.did, founder, "owner");
      return { ok: true, did: founded.did, handle };
    },

    /** The member list, for a member of the community. */
    async members(
      viewer: Did,
      community: Did,
    ): Promise<{ ok: true; members: readonly Member[] } | { ok: false; code: "forbidden" | "unavailable" }> {
      const decision = await authorizer.may(principal(viewer), "read", { kind: "community", id: community });
      if (decision !== "allow") return refused(decision) ?? { ok: false, code: "forbidden" };
      const members = await host.members(community);
      if (members === null) return unavailable;
      // The copy said yes; the list is the truth.
      return members.some((member) => member.did === viewer) ? { ok: true, members } : { ok: false, code: "forbidden" };
    },

    /** Moves `target` to `next` (null removes them, or is leaving when they are the actor). */
    async change(
      actor: Did,
      community: Did,
      target: Did,
      next: Role | null,
    ): Promise<{ ok: true } | { ok: false; code: ChangeRefusal | "unavailable" }> {
      const decision = await authorizer.may(principal(actor), "read", { kind: "community", id: community });
      if (decision !== "allow") return refused(decision) ?? { ok: false, code: "forbidden" };
      return serialise(community, async () => {
        const members = await host.members(community);
        if (members === null) return unavailable;
        const roleOf = (did: Did) => members.find((member) => member.did === did)?.role ?? null;
        const current = roleOf(target);
        const allowed = roleChange({ actor, actorRole: roleOf(actor), target, current, next });
        if (!allowed.ok) return allowed;
        if (current === next) return { ok: true };
        if (!(await host.setMember(community, target, next))) return unavailable;
        if (next === null) await facts.forgetRole(community, target);
        else await facts.recordRole(community, target, next);
        return { ok: true };
      });
    },
  };
}

export type Communities = ReturnType<typeof createCommunities>;
