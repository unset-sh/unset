// What a community bookmark may name (packages/lexicons/lexicons/community/lexicon/bookmarks/bookmark.json takes any
// URI). An address is kept and compared exactly as given, and nothing here or in the service ever fetches it.
import { sh } from "@unset-sh/lexicons";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import { parseRecord } from "./service.ts";

type RecordKind = "page" | "card" | "record" | "protected_page" | "protected_card";
/**
 * `protected_*` is a page or card in a space its owner lets some people read. The address alone says so: whether it
 * exists, and who may read it now, is for the page that opens it. `link` is a website.
 */
export type Target =
  | { readonly uri: string; readonly kind: RecordKind; readonly did: Did; readonly rkey: string }
  | { readonly uri: string; readonly kind: "link" };

const MAX_LENGTH = 2048;
const PROTECTED: ReadonlySet<string> = new Set([
  sh.unset.space.followers.$nsid,
  sh.unset.space.friends.$nsid,
  sh.unset.space.chosen.$nsid,
]);
/** A record in a space (https://atproto.com/guides/spaces-data#addressing-space-records); ours are all keyed `self`. */
const IN_SPACE = /^at:space\/([^/]+)\/([^/]+)\/self\/([^/]+)\/([^/]+\/[^/]+)$/;

function parseProtected(uri: string): Target | null {
  const match = IN_SPACE.exec(uri);
  if (match === null) return null;
  const [, authority = "", type = "", author = "", path = ""] = match;
  const did = parseDid(authority);
  // Only its owner writes in one of these spaces, so an address with another author names nothing.
  if (did === null || author !== authority || !PROTECTED.has(type)) return null;
  const record = parseRecord(`at://${did}/${path}`);
  if (record === null || record.kind === "record") return null;
  return { uri, kind: record.kind === "page" ? "protected_page" : "protected_card", did, rkey: record.rkey };
}

function parseLink(uri: string): Target | null {
  if (!/^https?:\/\/[^\s/]\S*$/.test(uri)) return null;
  const url = URL.parse(uri);
  return url === null || url.username !== "" || url.password !== "" ? null : { uri, kind: "link" };
}

/** `uri` as something unset can open; null for any other address. */
export function parseTarget(uri: string): Target | null {
  if (uri.length > MAX_LENGTH) return null;
  if (uri.startsWith("at://")) return parseRecord(uri);
  return parseProtected(uri) ?? parseLink(uri);
}
