// Founding a community and changing who is in it (docs/protocol/community.md). The community's account is the only
// writer of its records; this decides, for the member asking, what it may write. The member list and role records are
// the truth, read fresh for every change; OpenFGA holds a copy that gates the routes and can only refuse.
import type { Authorizer, Decision } from "../authz/index.ts";
import type { Did } from "../identity/index.ts";
import { parsedPage } from "../profile/public-page.ts";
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
  /** Whether unset holds `did` as a community. */
  holds(did: Did): Promise<boolean>;
  /** The member list with each one's role, or null when it could not be read. */
  members(community: Did): Promise<readonly Member[] | null>;
  /** Admits, re-roles or removes `member` (role null). False when the PDS did not take it all. */
  setMember(community: Did, member: Did, role: Role | null): Promise<boolean>;
  /**
   * Writes page `rkey` in `store` (null deletes it) only if the stored version is still `base` (null: no page yet).
   * The repo checks that itself (swapRecord); the member space cannot, so the caller holds the community's lock.
   */
  /** The community's public pages, from its repo; null when it could not be read. */
  publicPages(community: Did): Promise<readonly StoredPage[] | null>;
  putPage(
    community: Did,
    store: PageStore,
    rkey: string,
    record: Readonly<Record<string, unknown>> | null,
    base: string | null,
  ): Promise<{ ok: true; cid: string | null } | { ok: false; reason: "conflict" | "unavailable" }>;
};

/** A stored page: its key, the version an edit names as its base, and the record as stored. */
export type StoredPage = { readonly rkey: string; readonly cid: string | null; readonly value: unknown };

/** Where a community page lives: its repo (public) or its member space (members only). */
export type PageStore = "public" | "members";

/** A page edit: its name and place in the navigation, and its cards' entries as sh.unset.actor.page holds them. */
export type PageEdit = {
  readonly title?: string;
  readonly position?: number;
  readonly cards: readonly Readonly<Record<string, unknown>>[];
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
  /** The members-only pages, read as `viewer` with their own credential: the space host admits them or not. */
  readonly memberPages: (viewer: Did, community: Did) => Promise<readonly StoredPage[] | "forbidden" | null>;
  readonly serialise: <T>(community: Did, fn: () => Promise<T>) => Promise<T>;
  /** The domain community handles live under, such as `.staging.unset.name`. */
  readonly handleDomain: string;
};

/** A handle's first label: lowercase letters, digits and inner hyphens, 3 to 30 characters. */
const LABEL = /^[a-z0-9](?:[a-z0-9-]{1,28}[a-z0-9])$/;
const NAME_MAX = 64;

/** A page key: the Overview is `self`; others are short lowercase words, as record keys allow. */
const PAGE_KEY = /^(?:self|[a-z0-9][a-z0-9-]{0,62})$/;
const ADMIN_ROLES: readonly Role[] = ["admin", "owner"];

export type FoundRefusal = "name_invalid" | "handle_invalid" | "handle_taken";
export type ChangeRefusal = RoleRefusal | "forbidden";

type Unavailable = { readonly ok: false; readonly code: "unavailable" };
const unavailable: Unavailable = { ok: false, code: "unavailable" };
const refused = (decision: Decision) => (decision === "unavailable" ? unavailable : null);

export function createCommunities({ host, facts, authorizer, serialise, handleDomain, memberPages }: CommunityDeps) {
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

    /** How many members a community has, for anyone; `not_found` when unset holds no such community. */
    async summary(
      community: Did,
    ): Promise<{ ok: true; members: number } | { ok: false; code: "not_found" | "unavailable" }> {
      if (!(await host.holds(community))) return { ok: false, code: "not_found" };
      const members = await host.members(community);
      return members === null ? unavailable : { ok: true, members: members.length };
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

    /**
     * The community's pages: the public ones for anyone, and for a signed-in viewer the members-only ones the space
     * host lets them read (null when it does not admit them). The host decides, not OpenFGA.
     */
    async pages(
      viewer: Did | null,
      community: Did,
    ): Promise<
      | { ok: true; public: readonly StoredPage[]; members: readonly StoredPage[] | null }
      | { ok: false; code: "unavailable" }
    > {
      const [shown, hidden] = await Promise.all([
        host.publicPages(community),
        viewer === null ? Promise.resolve("forbidden" as const) : memberPages(viewer, community),
      ]);
      if (shown === null || hidden === null) return unavailable;
      return { ok: true, public: shown, members: hidden === "forbidden" ? null : hidden };
    },

    /**
     * Saves (or with `edit` null deletes) page `rkey` of `store`, for an admin, only over the version they loaded
     * (`base`, null for a new page): a save over a newer one is `conflict`, and the editor reloads. The Overview
     * (`self`) in the repo is never deleted. Deleting a page never deletes its cards (references.ts).
     */
    async savePage(
      actor: Did,
      community: Did,
      page: { readonly store: PageStore; readonly rkey: string; readonly base: string | null },
      edit: PageEdit | null,
    ): Promise<
      { ok: true; cid: string | null } | { ok: false; code: "forbidden" | "page_invalid" | "conflict" | "unavailable" }
    > {
      const decision = await authorizer.may(principal(actor), "edit_pages", { kind: "community", id: community });
      if (decision !== "allow") return refused(decision) ?? { ok: false, code: "forbidden" };
      if (!PAGE_KEY.test(page.rkey) || (edit === null && page.store === "public" && page.rkey === "self"))
        return { ok: false, code: "page_invalid" };
      let record: Record<string, unknown> | null = null;
      if (edit !== null) {
        record = {
          $type: "sh.unset.actor.page",
          cards: edit.cards,
          ...(edit.title === undefined ? {} : { title: edit.title }),
          ...(edit.position === undefined ? {} : { position: edit.position }),
          createdAt: new Date().toISOString(),
        };
        if (parsedPage(record) === undefined) return { ok: false, code: "page_invalid" };
      }
      return serialise(community, async () => {
        const members = await host.members(community);
        if (members === null) return unavailable;
        const role = members.find((member) => member.did === actor)?.role;
        if (role === undefined || !ADMIN_ROLES.includes(role)) return { ok: false, code: "forbidden" };
        const put = await host.putPage(community, page.store, page.rkey, record, page.base);
        if (put.ok) return put;
        return put.reason === "conflict" ? { ok: false, code: "conflict" } : unavailable;
      });
    },
  };
}

export type Communities = ReturnType<typeof createCommunities>;
