// The caller's bookmarks: pages, communities and cards they saved, kept in their own private space
// (src/domains/bookmarks). Listing names who holds each one, from public profiles and unset's group host.
import { Elysia, t } from "elysia";
import type { Authorizer } from "../../domains/authz/index.ts";
import { type Bookmark, type Failure, parseSubject } from "../../domains/bookmarks/bookmarks.ts";
import type { Did } from "../../domains/identity/index.ts";
import { authz } from "../../server/authz.ts";
import { ALWAYS, problem } from "../../server/problem.ts";
import { unreachable } from "../../shared/unreachable.ts";
import type { CommunityDirectoryPort } from "../communities/contracts.ts";
import type { PublicProfilesPort } from "../profile/contracts.ts";
import type { SessionsPort } from "../session/contracts.ts";
import type { BookmarksPort } from "./contracts.ts";
import { BookmarksRefused, KeyParams, ListBody, ListQuery, SavedBody, SubjectBody } from "./model.ts";

export type BookmarkDeps = {
  readonly sessions: Pick<SessionsPort, "current">;
  readonly bookmarks: BookmarksPort;
  readonly publicProfiles: PublicProfilesPort;
  readonly communities: CommunityDirectoryPort;
  readonly authorizer: Authorizer;
};

const PAGE_SIZE = 30;
const refusals = { ...BookmarksRefused, ...ALWAYS, 400: BookmarksRefused[400] };

function refusal<S extends (code: never, body: never) => unknown>(status: S, failure: Failure) {
  const send = status as unknown as (code: number, body: unknown) => never;
  switch (failure) {
    case "session_ended":
      return send(401, problem(401, failure));
    case "scope_missing":
      return send(403, problem(403, failure));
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

type Owner = { kind: "member" | "community"; handle: string; displayName?: string; avatar?: string };

export function bookmarkRoutes({ sessions, bookmarks, publicProfiles, communities, authorizer }: BookmarkDeps) {
  /** Who `did` is: a member's public profile, else a community on unset's group host; null when neither reads. */
  async function ownerOf(did: Did): Promise<Owner | null> {
    const read = await publicProfiles.read(did);
    if (read.ok) {
      const { handle, displayName, avatar } = read.profile;
      return {
        kind: "member",
        handle,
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
    return read.reason === "no_records" ? { kind: "member", handle: read.handle } : null;
  }

  type Presented = {
    key: string;
    subject: string;
    kind: "page" | "card" | "community";
    did: string;
    rkey: string;
    createdAt: string;
    owner?: { handle: string; displayName?: string; avatar?: string };
  };
  async function present(entries: readonly Bookmark[]): Promise<Presented[]> {
    const dids = [...new Set(entries.map((entry) => entry.subject.did))];
    const owners = new Map(await Promise.all(dids.map(async (did) => [did, await ownerOf(did)] as const)));
    return entries.map(({ key, subject, createdAt }) => {
      const owner = owners.get(subject.did) ?? null;
      const kind = subject.kind === "page" && owner?.kind === "community" ? "community" : subject.kind;
      return {
        key,
        subject: subject.uri,
        kind,
        did: subject.did,
        rkey: subject.rkey,
        createdAt,
        ...(owner === null
          ? {}
          : {
              owner: {
                handle: owner.handle,
                ...(owner.displayName === undefined ? {} : { displayName: owner.displayName }),
                ...(owner.avatar === undefined ? {} : { avatar: owner.avatar }),
              },
            }),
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
            "Read from the caller's private space. With `subject`, only the bookmark of that page or card, if any; " +
            "with `owner`, every card saved from that DID's page. " +
            "Each names who holds what was saved when their profile or community reads.",
          tags: ["bookmarks"],
        },
      },
      async ({ session, query, status }) => {
        if (query.subject !== undefined) {
          const subject = parseSubject(query.subject);
          if (subject === null) return status(400, problem(400, "invalid_request"));
          const found = await bookmarks.find(session.did, subject);
          if (!found.ok) return refusal(status, found.failure);
          return { data: found.value === null ? [] : await present([found.value]) };
        }
        const held = await bookmarks.list(session.did);
        if (!held.ok) return refusal(status, held.failure);
        if (query.owner !== undefined) {
          const owner = query.owner;
          return {
            data: await present(held.value.filter(({ subject }) => subject.did === owner && subject.kind === "card")),
          };
        }
        const from = Number(query.cursor ?? "0");
        const to = from + (query.limit ?? PAGE_SIZE);
        const data = await present(held.value.slice(from, to));
        return { data, ...(to < held.value.length ? { cursor: String(to) } : {}) };
      },
    )
    .post(
      "/me/bookmarks",
      {
        authz: { resource: "profile", action: "update" },
        body: SubjectBody,
        response: { 200: SavedBody, ...refusals },
        detail: {
          summary: "Bookmark a page or a card",
          description:
            "Kept private, in the caller's own space; the owner is not told. Saving the same thing again keeps the " +
            "first bookmark.",
          tags: ["bookmarks"],
        },
      },
      async ({ session, body, status }) => {
        const subject = parseSubject(body.subject);
        if (subject === null) return status(400, problem(400, "invalid_request"));
        const saved = await bookmarks.add(session.did, subject);
        if (!saved.ok) return refusal(status, saved.failure);
        return { key: saved.value.key, subject: subject.uri, createdAt: saved.value.createdAt };
      },
    )
    .delete(
      "/me/bookmarks/:key",
      {
        authz: { resource: "profile", action: "update" },
        params: KeyParams,
        response: { 204: t.Undefined(), ...refusals },
        detail: { summary: "Remove a bookmark", tags: ["bookmarks"] },
      },
      async ({ session, params, status }) => {
        const removed = await bookmarks.remove(session.did, params.key);
        return removed.ok ? status(204, undefined) : refusal(status, removed.failure);
      },
    );
}
