// What a report names, from the identifier a person reported: a DID, or the at:// URI of one record.
import { parseDid } from "../identity/syntax.ts";
import type { Did } from "../identity/index.ts";
import type { ReportSubject } from "./report.ts";

/** The CID of a record's current public version, or undefined when there is none or its PDS did not answer. */
export type RecordVersion = (did: Did, collection: string, rkey: string) => Promise<string | undefined>;

const NSID = /^[a-zA-Z][a-zA-Z0-9-]*(\.[a-zA-Z0-9-]+)+$/;
const RKEY = /^[A-Za-z0-9._:~-]{1,512}$/;

/** The account an at:// URI's record belongs to. */
export const ownerOf = (uri: string): string => uri.slice("at://".length).split("/")[0] ?? "";

/**
 * The subject for `raw`, or undefined when it names neither an account nor a record. A record is pinned to the version
 * its PDS serves now; one with no public version goes as its account, with the URI in `note` for the moderators.
 */
export async function reportTarget(
  raw: string,
  version: RecordVersion,
): Promise<{ readonly subject: ReportSubject; readonly note?: string } | undefined> {
  const account = parseDid(raw);
  if (account !== null) return { subject: { kind: "account", did: account } };
  if (!raw.startsWith("at://")) return undefined;
  const [authority = "", collection = "", rkey = "", ...rest] = raw.slice("at://".length).split("/");
  const did = parseDid(authority);
  if (did === null || rest.length > 0 || !NSID.test(collection) || !RKEY.test(rkey)) return undefined;
  const cid = await version(did, collection, rkey);
  if (cid !== undefined) return { subject: { kind: "record", uri: raw, cid } };
  return {
    subject: { kind: "account", did },
    note: `Reported item: ${raw} (not public, or its PDS did not answer)`,
  };
}
