// Bookmarks: what a member saved to find again (packages/lexicons/lexicons/sh/unset/bookmark.json), by their own hand (pages and cards) or
// through a plugin (any record, or a place in the plugin's page). Each is a record in the member's private space, keyed
// by a hash of what it names, so saving twice keeps one and the owner of what was saved never learns of it. unset stores
// nothing else about them.
import { sh } from "@unset-sh/lexicons";
import { LIMITS } from "@unset-sh/plugin-contract";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import type { StoreFailure } from "../../domains/profile/store.ts";

export const BOOKMARK = sh.unset.bookmark.$nsid;
const PAGE = sh.unset.actor.page.$nsid;
const CARD = sh.unset.card.$nsid;
/** The most bookmarks one member keeps: every listing reads them all from their space. */
export const BOOKMARK_LIMIT = 1000;

/** A page or card is drawn as such; any other record is a plain link. */
export type SubjectKind = "page" | "card" | "record";
export type Subject = { readonly uri: string; readonly did: Did; readonly kind: SubjectKind; readonly rkey: string };
/** A place in a plugin's page, which opens with `href` as its location hash. */
export type Place = { readonly plugin: string; readonly href: string };
/** Exactly one of `subject` or `place`; `via` names the plugin that saved it. */
export type Bookmark = {
  readonly key: string;
  readonly createdAt: string;
  readonly via?: string;
} & (
  { readonly subject: Subject; readonly place?: undefined } | { readonly place: Place; readonly subject?: undefined }
);

type Done<T> = Promise<
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: StoreFailure }
>;
export type BookmarkPorts = {
  /** The member's own records in their private space. */
  readonly own: {
    get(did: Did, collection: string, rkey: string): Done<{ readonly value: unknown } | null>;
    list(did: Did, collection: string): Done<readonly { readonly rkey: string; readonly value: unknown }[]>;
    put(did: Did, collection: string, rkey: string, record: Readonly<Record<string, unknown>>): Done<unknown>;
    remove(did: Did, collection: string, rkey: string): Done<unknown>;
  };
  readonly now: () => string;
  /**
   * Counts one bookmark `plugin` saves for `member` and answers whether it is within the hour's limit. Without it, the
   * plugin's own bookmarks saved in the last hour are counted.
   */
  readonly pluginLimit?: (member: Did, plugin: string) => Promise<boolean>;
  /**
   * Runs `work` while no other write to the member's bookmarks, in any API process, runs, so a plugin's save never
   * replaces one the member made meanwhile. One queue per member in this process when absent.
   */
  readonly serialize?: <T>(member: Did, work: () => Promise<T>) => Promise<T>;
};

export type Failure = StoreFailure | "bookmarks_full";
/** Why a plugin's bookmark was not saved or removed. */
export type PluginFailure = Failure | "invalid" | "rate_limited" | "not_found" | "denied";
export type Outcome<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: Failure };

const KINDS: Readonly<Record<string, SubjectKind>> = { [PAGE]: "page", [CARD]: "card" };
const RKEY = /^[A-Za-z0-9._:~-]{1,512}$/;
const NSID = /^[a-zA-Z][a-zA-Z0-9-]{0,62}(\.[a-zA-Z0-9-]{1,63}){2,}$/;
const PLUGIN = /^[a-z][a-z0-9-]{1,39}$/;
const HREF = /^[A-Za-z0-9._~/?=&%-]{1,200}$/;
const HOUR_MS = 3_600_000;
/** Bookmarks one plugin may save for one member in an hour; past it, saving answers `rate_limited`. */
export const PLUGIN_BOOKMARKS_PER_HOUR = LIMITS.bookmarksPerHour;

/** Any record's address with the DID, as the lexicon allows; null for anything else. */
export function parseRecord(uri: string): Subject | null {
  const match = /^at:\/\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(uri);
  if (match === null) return null;
  const [, rawDid, collection, rkey] = match as unknown as [string, string, string, string];
  const did = parseDid(rawDid);
  if (did === null || !NSID.test(collection) || !RKEY.test(rkey) || rkey === "." || rkey === "..") return null;
  return { uri, did, kind: KINDS[collection] ?? "record", rkey };
}

/** A page or card address with the DID, the only subjects a member bookmarks by hand; null for anything else. */
export function parseSubject(uri: string): Subject | null {
  const subject = parseRecord(uri);
  return subject === null || subject.kind === "record" ? null : subject;
}

const parsePlace = (value: unknown): Place | null => {
  const plugin = field(value, "plugin");
  const href = field(value, "href");
  return typeof plugin === "string" && PLUGIN.test(plugin) && typeof href === "string" && HREF.test(href)
    ? { plugin, href }
    : null;
};

/** The text a place's record key hashes, as the lexicon names it. */
const placeText = ({ plugin, href }: Place) => `${plugin}#${href}`;

export const subjectUri = (did: Did, kind: SubjectKind, rkey: string) =>
  `at://${did}/${kind === "page" ? PAGE : CARD}/${rkey}`;

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
/** The record key the lexicon names: lowercase base32 of the first 20 bytes of SHA-256(subject). */
export async function bookmarkKey(uri: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(uri))).slice(0, 20);
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return out;
}

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;

/** One stored record as a bookmark; null when it holds neither a record address nor a place, or both. */
function bookmarkOf(key: string, value: unknown): Bookmark | null {
  const uri = field(value, "subject");
  const subject = typeof uri === "string" ? parseRecord(uri) : null;
  const rawPlace = field(value, "place");
  const place = rawPlace === undefined ? null : parsePlace(rawPlace);
  if ((subject === null) === (place === null) || (uri !== undefined && subject === null)) return null;
  const createdAt = field(value, "createdAt");
  const via = field(value, "via");
  return {
    key,
    createdAt: typeof createdAt === "string" ? createdAt : "",
    ...(typeof via === "string" && PLUGIN.test(via) ? { via } : {}),
    ...(subject === null ? { place: place as Place } : { subject }),
  };
}

const newestFirst = (a: Bookmark, b: Bookmark) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0);

/** One queue per member in this process: enough with one API process, and for tests. */
function localQueue(): <T>(member: Did, work: () => Promise<T>) => Promise<T> {
  const queues = new Map<Did, Promise<unknown>>();
  return <T>(member: Did, work: () => Promise<T>): Promise<T> => {
    const next = (queues.get(member) ?? Promise.resolve()).then(work, work);
    // The work's own caller gets its failure; the queue only waits for it to settle.
    // ast-grep-ignore: no-silent-catch
    const settled = next.catch(() => {});
    queues.set(member, settled);
    void settled.then(() => {
      if (queues.get(member) === settled) queues.delete(member);
    });
    return next;
  };
}

export function createBookmarks({ own, now, pluginLimit, serialize = localQueue() }: BookmarkPorts) {
  /** Every bookmark the member keeps, newest first; a record that is neither a record address nor a place is skipped. */
  async function list(me: Did): Promise<Outcome<readonly Bookmark[]>> {
    const held = await own.list(me, BOOKMARK);
    if (!held.ok) return held;
    return {
      ok: true,
      value: held.value.flatMap(({ rkey, value }) => bookmarkOf(rkey, value) ?? []).sort(newestFirst),
    };
  }

  /** The member's bookmark of `subject`, or null. */
  async function find(me: Did, subject: Subject): Promise<Outcome<Bookmark | null>> {
    const key = await bookmarkKey(subject.uri);
    const held = await own.get(me, BOOKMARK, key);
    if (!held.ok) return held;
    if (held.value === null) return { ok: true, value: null };
    const createdAt = field(held.value.value, "createdAt");
    return { ok: true, value: { key, subject, createdAt: typeof createdAt === "string" ? createdAt : "" } };
  }

  /** Saves `subject`; saving it again keeps the first bookmark. */
  function add(me: Did, subject: Subject): Promise<Outcome<Bookmark>> {
    return serialize(me, () => addNow(me, subject));
  }
  async function addNow(me: Did, subject: Subject): Promise<Outcome<Bookmark>> {
    const existing = await find(me, subject);
    if (!existing.ok || existing.value !== null) return existing as Outcome<Bookmark>;
    const held = await own.list(me, BOOKMARK);
    if (!held.ok) return held;
    if (held.value.length >= BOOKMARK_LIMIT) return { ok: false, failure: "bookmarks_full" };
    const key = await bookmarkKey(subject.uri);
    const createdAt = now();
    const put = await own.put(me, BOOKMARK, key, { $type: BOOKMARK, subject: subject.uri, createdAt });
    return put.ok ? { ok: true, value: { key, subject, createdAt } } : put;
  }

  /** Removes the bookmark under `key`; one already gone is no failure. */
  async function remove(me: Did, key: string): Promise<Outcome<undefined>> {
    const done = await own.remove(me, BOOKMARK, key);
    return done.ok ? { ok: true, value: undefined } : done;
  }

  type PluginOutcome<T> =
    { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: PluginFailure };

  /**
   * Saves, for `plugin`, a record (`subject`, with its DID) or a place in the plugin's own page (`href`), marked as the
   * plugin's. What the member already keeps answers its key unchanged; it still counts toward the plugin's hour.
   * `allowed` is asked right before the write, in the turn `clearPlaces` also takes.
   */
  function saveFor(
    me: Did,
    plugin: string,
    target: { readonly subject: string } | { readonly href: string },
    allowed: () => Promise<boolean>,
  ): Promise<PluginOutcome<{ readonly key: string }>> {
    return serialize(me, () => saveForNow(me, plugin, target, allowed));
  }
  async function saveForNow(
    me: Did,
    plugin: string,
    target: { readonly subject: string } | { readonly href: string },
    allowed: () => Promise<boolean>,
  ): Promise<PluginOutcome<{ readonly key: string }>> {
    let content: Readonly<Record<string, unknown>>;
    let text: string;
    if ("subject" in target) {
      const subject = parseRecord(target.subject);
      if (subject === null) return { ok: false, failure: "invalid" };
      content = { subject: subject.uri };
      text = subject.uri;
    } else {
      if (!HREF.test(target.href)) return { ok: false, failure: "invalid" };
      const place = { plugin, href: target.href };
      content = { place };
      text = placeText(place);
    }
    const key = await bookmarkKey(text);
    const held = await own.list(me, BOOKMARK);
    if (!held.ok) return held;
    const createdAt = now();
    // The limits are checked before whether the member already keeps it, so a plugin cannot learn that from them.
    const within =
      pluginLimit === undefined
        ? held.value.filter(({ value }) => {
            const at = field(value, "createdAt");
            return (
              field(value, "via") === plugin &&
              typeof at === "string" &&
              Date.parse(at) > Date.parse(createdAt) - HOUR_MS
            );
          }).length < PLUGIN_BOOKMARKS_PER_HOUR
        : await pluginLimit(me, plugin);
    if (!within) return { ok: false, failure: "rate_limited" };
    if (held.value.length >= BOOKMARK_LIMIT) return { ok: false, failure: "bookmarks_full" };
    if (held.value.some(({ rkey }) => rkey === key)) return { ok: true, value: { key } };
    if (!(await allowed())) return { ok: false, failure: "denied" };
    const put = await own.put(me, BOOKMARK, key, { $type: BOOKMARK, ...content, via: plugin, createdAt });
    return put.ok ? { ok: true, value: { key } } : put;
  }

  /** The bookmarks `plugin` saved for the member, newest first. */
  async function listFor(me: Did, plugin: string): Promise<Outcome<readonly Bookmark[]>> {
    const all = await list(me);
    return all.ok ? { ok: true, value: all.value.filter((bookmark) => bookmark.via === plugin) } : all;
  }

  /** Removes a bookmark `plugin` saved; any other key, or one already gone, answers `not_found`. */
  function removeFor(
    me: Did,
    plugin: string,
    key: string,
    allowed: () => Promise<boolean>,
  ): Promise<PluginOutcome<undefined>> {
    return serialize(me, async () => {
      const held = await own.get(me, BOOKMARK, key);
      if (!held.ok) return held;
      if (held.value === null || field(held.value.value, "via") !== plugin) return { ok: false, failure: "not_found" };
      if (!(await allowed())) return { ok: false, failure: "denied" };
      return await remove(me, key);
    });
  }

  /**
   * Removes every place in `plugin`'s page the member keeps, as the plugin is removed; records it saved stay the
   * member's. Repeating after a failure finishes the job.
   */
  function clearPlaces(me: Did, plugin: string): Promise<Outcome<undefined>> {
    return serialize(me, async () => {
      const all = await list(me);
      if (!all.ok) return all;
      for (const bookmark of all.value) {
        if (bookmark.place?.plugin !== plugin) continue;
        const done = await remove(me, bookmark.key);
        if (!done.ok) return done;
      }
      return { ok: true, value: undefined };
    });
  }

  return { list, find, add, remove, saveFor, listFor, removeFor, clearPlaces };
}

export type Bookmarks = ReturnType<typeof createBookmarks>;
