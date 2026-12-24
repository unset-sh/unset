// A member's bookmarks as Lexicon Community's bookmark records (https://tangled.org/lexicon.community/lexicons), kept in
// their private space: other apps write this record to the public repository, unset never does. Every write to a member's
// bookmarks runs under one lock, so no other write of unset's comes between what it read and what it does.
import { community } from "@unset-sh/lexicons/community";
import type { Did } from "../../shared/identity/index.ts";
import type { StoreFailure } from "../../shared/store-failure.ts";
import { parseTarget, type Target } from "./targets.ts";

const lexicon = community.lexicon.bookmarks.bookmark;
export const COMMUNITY_BOOKMARK = lexicon.$nsid;
/** The most bookmark records one member keeps: every call reads them all from their space. */
export const RECORD_LIMIT = 1000;

/** `other` is an address another app saved that unset cannot open; the member can still remove it. */
export type ShownTarget = Target | { readonly uri: string; readonly kind: "other" };
/** One record of a bookmark, as the version it was read at. */
export type SeenRecord = { readonly key: string; readonly version: string };
/** `records` is every record of its address, whichever app made each: what a removal takes. */
export type SavedBookmark = {
  readonly key: string;
  readonly target: ShownTarget;
  readonly createdAt: string;
  readonly records: readonly SeenRecord[];
};
export type BookmarkPage = { readonly bookmarks: readonly SavedBookmark[]; readonly cursor?: string };

type Listed = { readonly rkey: string; readonly cid: string; readonly value: unknown };
type Result<T, F> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: F };
export type BookmarkPorts = {
  /** The member's own records in their private space. */
  readonly own: {
    list(did: Did, collection: string): Promise<Result<readonly Listed[], StoreFailure>>;
    /** Writes the record and answers the version it is now. */
    put(
      did: Did,
      collection: string,
      rkey: string,
      record: Readonly<Record<string, unknown>>,
    ): Promise<Result<string, StoreFailure>>;
    /** Removes the record if it is still the version `cid`; one changed since is left, one gone is no failure. */
    removeVersion(
      did: Did,
      collection: string,
      rkey: string,
      cid: string,
    ): Promise<Result<"removed" | "changed", StoreFailure>>;
  };
  readonly now: () => string;
  /** A new TID. */
  readonly newKey: () => string;
  /** Counts one save by `plugin` for `member` in the hour's limit; `unavailable` when it cannot be counted. */
  readonly pluginLimit: (member: Did, plugin: string) => Promise<"within" | "over" | "unavailable">;
  /** Runs `work` while no other write to the member's bookmarks runs, in any API process. */
  readonly serialize: <T>(member: Did, work: () => Promise<T>) => Promise<T>;
};

export type SaveFailure = StoreFailure | "bookmarks_full" | "invalid";
export type PluginSaveFailure = StoreFailure | "bookmarks_full" | "rate_limited" | "unavailable" | "denied";

/** A TID (https://atproto.com/specs/tid), the only key the lexicon allows. */
export const TID = /^[2-7a-j][2-7a-z]{12}$/;

type Held = {
  readonly key: string;
  readonly subject: string;
  readonly createdAt: string;
  readonly at: number;
  readonly records: readonly SeenRecord[];
};

const subjectOf = (value: unknown): unknown =>
  typeof value === "object" && value !== null ? (value as { readonly subject?: unknown }).subject : undefined;

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const oldestFirst = (a: Pick<Held, "at" | "key">, b: Pick<Held, "at" | "key">) => a.at - b.at || compare(a.key, b.key);

/** The bookmarks among `records`: each target once, as its oldest record. */
function oldestOfEach(records: readonly Listed[]): Held[] {
  const seen = Map.groupBy(records, ({ value }) => subjectOf(value));
  const held = records.flatMap(({ rkey, value }): Held[] => {
    const read = lexicon.$safeParse(value);
    if (!read.success) return [];
    const { subject, createdAt } = read.value;
    return [{ key: rkey, subject, createdAt, at: Date.parse(createdAt), records: [] }];
  });
  const first = new Map<string, Held>();
  for (const record of held.toSorted(oldestFirst)) if (!first.has(record.subject)) first.set(record.subject, record);
  return [...first.values()].map((record) => ({
    ...record,
    records: (seen.get(record.subject) ?? []).map(({ rkey, cid }) => ({ key: rkey, version: cid })),
  }));
}

const shown = ({ key, subject, createdAt, records }: Held): SavedBookmark => ({
  key,
  target: parseTarget(subject) ?? { uri: subject, kind: "other" },
  createdAt,
  records,
});

/** A cursor names the place of the last bookmark shown, so it still holds once that bookmark is gone. */
const cursorOf = ({ at, key }: Held) => Buffer.from(`${at} ${key}`).toString("base64url");
function placeOf(cursor: string): Pick<Held, "at" | "key"> | null {
  const [, at, key] =
    /^(-?\d{1,16}) ([A-Za-z0-9._:~-]{1,512})$/.exec(Buffer.from(cursor, "base64url").toString()) ?? [];
  return at === undefined || key === undefined ? null : { at: Number(at), key };
}

export function createBookmarks({ own, now, newKey, pluginLimit, serialize }: BookmarkPorts) {
  /**
   * Saves `target` and answers its bookmark; one already saved is answered as it is. `key` is the TID the caller keeps
   * for this save: sent again with it, a save whose answer was lost is the same record, even when the first lands late.
   */
  async function save(me: Did, target: Target, key?: string): Promise<Result<SavedBookmark, SaveFailure>> {
    if (key !== undefined && !TID.test(key)) return { ok: false, failure: "invalid" };
    return serialize(me, async () => {
      const held = await own.list(me, COMMUNITY_BOOKMARK);
      if (!held.ok) return held;
      const saved = oldestOfEach(held.value).find(({ subject }) => subject === target.uri);
      if (saved !== undefined) return { ok: true, value: shown(saved) };
      if (held.value.length >= RECORD_LIMIT) return { ok: false, failure: "bookmarks_full" };
      // A key that holds another target stays that target's.
      const free = key !== undefined && !held.value.some(({ rkey }) => rkey === key);
      return await write(me, target, free ? key : newKey());
    });
  }

  async function write(me: Did, target: Target, key: string): Promise<Result<SavedBookmark, StoreFailure>> {
    const createdAt = now();
    const put = await own.put(me, COMMUNITY_BOOKMARK, key, {
      $type: COMMUNITY_BOOKMARK,
      subject: target.uri,
      createdAt,
    });
    return put.ok ? { ok: true, value: { key, target, createdAt, records: [{ key, version: put.value }] } } : put;
  }

  /**
   * Removes the records the member was shown, each only while it is that version: a removal that arrives late, or is
   * sent again, then never takes a bookmark made since, nor one another app pointed at something else. `changed` when
   * one was left for that reason; one already gone is no failure. After a failure some may be left; asking again goes on.
   */
  function unsave(me: Did, seen: readonly SeenRecord[]): Promise<Result<undefined, StoreFailure | "changed">> {
    return serialize(me, async () => {
      let changed = false;
      for (const { key, version } of seen) {
        const removed = await own.removeVersion(me, COMMUNITY_BOOKMARK, key, version);
        if (!removed.ok) return removed;
        changed ||= removed.value === "changed";
      }
      return changed ? { ok: false, failure: "changed" } : { ok: true, value: undefined };
    });
  }

  /** One page of the member's bookmarks, newest first. `invalid` is a cursor no page gave. */
  async function list(
    me: Did,
    limit: number,
    cursor?: string,
  ): Promise<Result<BookmarkPage, StoreFailure | "invalid">> {
    const after = cursor === undefined ? undefined : placeOf(cursor);
    if (after === null) return { ok: false, failure: "invalid" };
    const held = await own.list(me, COMMUNITY_BOOKMARK);
    if (!held.ok) return held;
    const left = oldestOfEach(held.value)
      .filter((bookmark) => after === undefined || oldestFirst(bookmark, after) < 0)
      .toSorted((a, b) => oldestFirst(b, a));
    const page = left.slice(0, limit);
    const last = page.at(-1);
    return {
      ok: true,
      value: {
        bookmarks: page.map(shown),
        ...(last === undefined || left.length <= limit ? {} : { cursor: cursorOf(last) }),
      },
    };
  }

  /** The member's bookmarks that `wanted` picks, newest first, all of them. */
  async function matching(
    me: Did,
    wanted: (target: ShownTarget) => boolean,
  ): Promise<Result<readonly SavedBookmark[], StoreFailure>> {
    const held = await own.list(me, COMMUNITY_BOOKMARK);
    if (!held.ok) return held;
    const all = oldestOfEach(held.value).toSorted((a, b) => oldestFirst(b, a));
    return { ok: true, value: all.map(shown).filter(({ target }) => wanted(target)) };
  }

  /**
   * Saves `target` for `plugin`, the only thing a plugin may do with bookmarks. The answer carries no key, and each
   * refusal comes before the look for a saved one: a key's TID, or a refusal only new targets get, would tell the
   * plugin what the member saved. `key` is the call's own, the same when it is made again, so a write that lands late is
   * the same record. `allowed` is asked last, right before the write.
   */
  async function addFor(
    me: Did,
    plugin: string,
    target: Target,
    key: string,
    allowed: () => Promise<boolean>,
  ): Promise<Result<undefined, PluginSaveFailure>> {
    const counted = await pluginLimit(me, plugin);
    if (counted !== "within") return { ok: false, failure: counted === "over" ? "rate_limited" : "unavailable" };
    return serialize(me, async () => {
      const held = await own.list(me, COMMUNITY_BOOKMARK);
      if (!held.ok) return held;
      if (held.value.length >= RECORD_LIMIT) return { ok: false, failure: "bookmarks_full" };
      if (!(await allowed())) return { ok: false, failure: "denied" };
      if (oldestOfEach(held.value).some(({ subject }) => subject === target.uri)) return { ok: true, value: undefined };
      // A key that holds another target stays that target's.
      const put = await write(me, target, held.value.some(({ rkey }) => rkey === key) ? newKey() : key);
      return put.ok ? { ok: true, value: undefined } : put;
    });
  }

  return { save, unsave, list, matching, addFor };
}

export type Bookmarks = ReturnType<typeof createBookmarks>;
