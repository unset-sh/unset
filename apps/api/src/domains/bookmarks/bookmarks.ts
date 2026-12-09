// Bookmarks: pages and cards a member saved to find again (lexicons/sh/unset/bookmark.json). Each is a record in the
// member's private space, keyed by a hash of what it names, so saving twice keeps one and the owner of what was saved
// never learns of it. unset stores nothing else about them.
import { sh } from "@unset-sh/lexicons";
import { type Did, parseDid } from "../identity/index.ts";
import type { StoreFailure } from "../profile/store.ts";

export const BOOKMARK = sh.unset.bookmark.$nsid;
const PAGE = sh.unset.actor.page.$nsid;
const CARD = sh.unset.card.$nsid;
/** The most bookmarks one member keeps: every listing reads them all from their space. */
export const BOOKMARK_LIMIT = 1000;

export type SubjectKind = "page" | "card";
export type Subject = { readonly uri: string; readonly did: Did; readonly kind: SubjectKind; readonly rkey: string };
export type Bookmark = { readonly key: string; readonly subject: Subject; readonly createdAt: string };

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
};

export type Failure = StoreFailure | "bookmarks_full";
export type Outcome<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: Failure };

const KINDS: Readonly<Record<string, SubjectKind>> = { [PAGE]: "page", [CARD]: "card" };
const RKEY = /^[A-Za-z0-9._:~-]{1,512}$/;

/** A page or card address with the DID, as the lexicon allows; null for anything else. */
export function parseSubject(uri: string): Subject | null {
  const match = /^at:\/\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(uri);
  if (match === null) return null;
  const [, rawDid, collection, rkey] = match as unknown as [string, string, string, string];
  const did = parseDid(rawDid);
  const kind = KINDS[collection];
  if (did === null || kind === undefined || !RKEY.test(rkey) || rkey === "." || rkey === "..") return null;
  return { uri, did, kind, rkey };
}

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

export function createBookmarks({ own, now }: BookmarkPorts) {
  /** Every bookmark the member keeps, newest first; a record whose subject unset does not know is skipped. */
  async function list(me: Did): Promise<Outcome<readonly Bookmark[]>> {
    const held = await own.list(me, BOOKMARK);
    if (!held.ok) return held;
    const found = held.value.flatMap(({ rkey, value }) => {
      const uri = field(value, "subject");
      const subject = typeof uri === "string" ? parseSubject(uri) : null;
      if (subject === null) return [];
      const createdAt = field(value, "createdAt");
      return [{ key: rkey, subject, createdAt: typeof createdAt === "string" ? createdAt : "" }];
    });
    return {
      ok: true,
      value: found.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0)),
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
  async function add(me: Did, subject: Subject): Promise<Outcome<Bookmark>> {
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

  return { list, find, add, remove };
}

export type Bookmarks = ReturnType<typeof createBookmarks>;
