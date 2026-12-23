// The caller's bookmarks: pages, communities and cards they saved, and what their plugins saved for them, kept in their
// own private space (service.ts). Listing names who holds each one, from public profiles and unset's group
// host, and the plugin that saved it.
import { Elysia, t } from "elysia";
import type { Authorizer } from "../../shared/authz/index.ts";
import { type Bookmark, type Failure, parseSubject } from "./service.ts";
import type { Did } from "../../shared/identity/index.ts";
import type { Plugins } from "../plugins/contracts.ts";
import { authz } from "../../shared/http/route-guards.ts";
import { ALWAYS, problem } from "../../shared/http/problem.ts";
import { unreachable } from "../../utils/unreachable.ts";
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
  /** Names the plugin that saved a bookmark; undefined where no plugin runner is configured. */
  readonly plugins?: Pick<Plugins, "titles"> | undefined;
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

type Shown = { handle?: string; lastHandle?: string; displayName?: string; avatar?: string };
type Owner = Shown & { kind: "member" | "community" };

export function plugin({ sessions, bookmarks, publicProfiles, communities, authorizer, plugins }: BookmarkDeps) {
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

  type Plugin = { name: string; title: string };
  type Presented = {
    key: string;
    kind: "page" | "card" | "community" | "record" | "place";
    createdAt: string;
    subject?: string;
    did?: string;
    rkey?: string;
    owner?: Shown;
    place?: { plugin: Plugin; href: string };
    via?: Plugin;
  };
  async function present(entries: readonly Bookmark[]): Promise<Presented[]> {
    const dids = [...new Set(entries.flatMap((entry) => (entry.subject === undefined ? [] : [entry.subject.did])))];
    const usesPlugins = entries.some((entry) => entry.via !== undefined || entry.place !== undefined);
    const [owners, titles] = await Promise.all([
      Promise.all(dids.map(async (did) => [did, await ownerOf(did)] as const)).then((pairs) => new Map(pairs)),
      usesPlugins && plugins !== undefined
        ? plugins.titles().catch(() => new Map<string, string>())
        : new Map<string, string>(),
    ]);
    const plugin = (name: string): Plugin => ({ name, title: titles.get(name) ?? name });
    return entries.map((entry): Presented => {
      const common = {
        key: entry.key,
        createdAt: entry.createdAt,
        ...(entry.via === undefined ? {} : { via: plugin(entry.via) }),
      };
      if (entry.subject === undefined)
        return { ...common, kind: "place", place: { plugin: plugin(entry.place.plugin), href: entry.place.href } };
      const { subject } = entry;
      const owner = subject.kind === "record" ? null : (owners.get(subject.did) ?? null);
      const kind = subject.kind === "page" && owner?.kind === "community" ? "community" : subject.kind;
      return {
        ...common,
        kind,
        subject: subject.uri,
        did: subject.did,
        rkey: subject.rkey,
        ...(owner === null
          ? {}
          : {
              owner: {
                ...(owner.handle === undefined ? {} : { handle: owner.handle }),
                ...(owner.lastHandle === undefined ? {} : { lastHandle: owner.lastHandle }),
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
            "with `owner`, that DID's page if saved and every card saved from it. " +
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
            data: await present(
              held.value.filter(({ subject }) => subject?.did === owner && subject.kind !== "record"),
            ),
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
