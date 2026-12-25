// The caller's bookmarks: pages, communities, cards, records and links they or their plugins saved, kept in their own
// private space (service.ts). Listing names who holds each one, from public profiles and unset's group host. It never
// looks a protected page or card up: opening it asks the page, which decides with today's access.
import { Elysia, t } from "elysia";
import type { Authorizer } from "../../shared/authz/index.ts";
import type { Bookmarks, SavedBookmark, SaveFailure } from "./service.ts";
import { parseTarget } from "./targets.ts";
import type { Did } from "../../shared/identity/index.ts";
import { authz } from "../../shared/http/route-guards.ts";
import { ALWAYS, problem } from "../../shared/http/problem.ts";
import { unreachable } from "../../utils/unreachable.ts";
import type { CommunityDirectoryPort } from "../communities/contracts.ts";
import type { PublicProfilesPort } from "../profile/contracts.ts";
import type { SessionsPort } from "../session/contracts.ts";
import { BookmarksRefused, ListBody, ListQuery, SaveBody, SavedBody, UnsaveBody } from "./model.ts";

export type BookmarkDeps = {
  readonly sessions: Pick<SessionsPort, "current">;
  readonly bookmarks: Pick<Bookmarks, "list" | "matching" | "save" | "unsave">;
  readonly publicProfiles: PublicProfilesPort;
  readonly communities: CommunityDirectoryPort;
  readonly authorizer: Authorizer;
};

const PAGE_SIZE = 30;
const refusals = { ...BookmarksRefused, ...ALWAYS, 400: BookmarksRefused[400] };

function refusal<S extends (code: never, body: never) => unknown>(status: S, failure: SaveFailure | "changed") {
  const send = status as unknown as (code: number, body: unknown) => never;
  switch (failure) {
    case "invalid":
      return send(400, problem(400, "invalid_request"));
    case "session_ended":
      return send(401, problem(401, failure));
    case "scope_missing":
      return send(403, problem(403, failure));
    case "changed":
      return send(409, problem(409, "bookmark_changed"));
    case "bookmarks_full":
      return send(409, problem(409, failure));
    case "failed":
      return send(502, problem(502, failure));
    case "pds_unreachable":
      return send(503, problem(503, failure));
    default:
      return unreachable(failure);
  }
}

type Shown = { handle?: string; lastHandle?: string; displayName?: string; avatar?: string };
type Owner = Shown & { kind: "member" | "community" };

export function plugin({ sessions, bookmarks, publicProfiles, communities, authorizer }: BookmarkDeps) {
  /** Who `did` is: a member's public profile, else a community on unset's group host; null when neither reads. */
  async function ownerOf(did: Did): Promise<Owner | null> {
    const read = await publicProfiles.read(did);
    if (read.ok) {
      const { handle, lastHandle, displayName, avatar } = read.profile;
      return {
        kind: "member",
        ...(handle === undefined ? {} : { handle }),
        ...(lastHandle === undefined ? {} : { lastHandle }),
        ...(displayName === undefined ? {} : { displayName }),
        ...(avatar === undefined ? {} : { avatar }),
      };
    }
    const community = await communities?.(did);
    if (community?.ok) {
      const name = community.community.about?.displayName;
      return {
        kind: "community",
        handle: community.community.handle,
        ...(name === undefined ? {} : { displayName: name }),
      };
    }
    if (read.reason !== "no_records") return null;
    return {
      kind: "member",
      ...(read.handle === undefined ? {} : { handle: read.handle }),
      ...(read.lastHandle === undefined ? {} : { lastHandle: read.lastHandle }),
    };
  }

  type Presented = {
    key: string;
    kind: "page" | "card" | "community" | "record" | "link" | "other";
    protected?: true;
    subject: string;
    createdAt: string;
    records: { key: string; version: string }[];
    did?: string;
    rkey?: string;
    owner?: Shown;
  };
  async function present(entries: readonly SavedBookmark[]): Promise<Presented[]> {
    const named = entries.flatMap(({ target }) => ("did" in target && target.kind !== "record" ? [target.did] : []));
    const owners = new Map(
      await Promise.all([...new Set(named)].map(async (did) => [did, await ownerOf(did)] as const)),
    );
    return entries.map(({ key, target, createdAt, records }): Presented => {
      const common = { key, subject: target.uri, createdAt, records: [...records] };
      if (!("did" in target)) return { ...common, kind: target.kind };
      const { did, rkey } = target;
      if (target.kind === "record") return { ...common, kind: "record", did, rkey };
      const { kind: holder, ...owner } = owners.get(did) ?? { kind: null };
      const isPage = target.kind === "page" || target.kind === "protected_page";
      return {
        ...common,
        kind: isPage ? (holder === "community" ? "community" : "page") : "card",
        ...(target.kind.startsWith("protected_") ? { protected: true } : {}),
        did,
        rkey,
        ...(holder === null ? {} : { owner }),
      };
    });
  }

  return new Elysia({ name: "bookmarks" })
    .use(authz({ sessions, authorizer }))
    .get(
      "/me/bookmarks",
      {
        authz: { resource: "profile", action: "read" },
        query: ListQuery,
        response: { 200: ListBody, ...refusals },
        detail: {
          summary: "The caller's bookmarks, newest first",
          description:
            "Read from the caller's private space. With `subject`, only the bookmark of that address, if any; with " +
            "`owner`, that DID's page and every card saved from it, protected ones too. Each names who holds what was saved " +
            "when their profile or community reads; whether the caller may still open it is not said.",
          tags: ["bookmarks"],
        },
      },
      async ({ session, query, status }) => {
        const { subject, owner } = query;
        if (subject !== undefined || owner !== undefined) {
          const found = await bookmarks.matching(
            session.did,
            (target) =>
              (subject === undefined || target.uri === subject) &&
              (owner === undefined || ("did" in target && target.did === owner && target.kind !== "record")),
          );
          return found.ok ? { data: await present(found.value) } : refusal(status, found.failure);
        }
        const page = await bookmarks.list(session.did, query.limit ?? PAGE_SIZE, query.cursor);
        if (!page.ok) return refusal(status, page.failure);
        const { cursor } = page.value;
        return { data: await present(page.value.bookmarks), ...(cursor === undefined ? {} : { cursor }) };
      },
    )
    .post(
      "/me/bookmarks",
      {
        authz: { resource: "profile", action: "update" },
        body: SaveBody,
        response: { 200: SavedBody, ...refusals },
        detail: {
          summary: "Bookmark a page, a card, a record or a link",
          description:
            "Kept private, in the caller's own space; the owner is not told, and what is saved is not looked up. `key` " +
            "is a new TID for each save: sent again with it, a save whose answer was lost stays one bookmark. Saving " +
            "what is saved already answers the first bookmark.",
          tags: ["bookmarks"],
        },
      },
      async ({ session, body, status }) => {
        const target = parseTarget(body.subject);
        if (target === null) return status(400, problem(400, "invalid_request"));
        const saved = await bookmarks.save(session.did, target, body.key);
        if (!saved.ok) return refusal(status, saved.failure);
        const { key, createdAt, records } = saved.value;
        return { key, subject: target.uri, createdAt, records: [...records] };
      },
    )
    .post(
      "/me/bookmarks/removals",
      {
        authz: { resource: "profile", action: "update" },
        body: UnsaveBody,
        response: { 204: t.Undefined(), ...refusals },
        detail: {
          summary: "Remove the bookmark records the caller was shown",
          description:
            "Each by its key and version, as a bookmark's `records` gives them, whichever app made it. One that is gone " +
            "already is no failure, and one saved since is never taken. After a refusal some may be left; asking again " +
            "goes on. 409 `bookmark_changed` when one is another version by now, which is then kept.",
          tags: ["bookmarks"],
        },
      },
      async ({ session, body, status }) => {
        const removed = await bookmarks.unsave(session.did, body.records);
        return removed.ok ? status(204, undefined) : refusal(status, removed.failure);
      },
    );
}
