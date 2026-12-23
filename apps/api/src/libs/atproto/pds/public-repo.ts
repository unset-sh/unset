// A member's public records, read whole from their PDS with no session, to compare the index with.
import { com } from "@unset-sh/lexicons/atproto";
import type { Did } from "../../../shared/identity/index.ts";
import type { Fetch } from "../../egress/library-fetch.ts";
import { listingAllowance, UnclearEndError } from "../listing.ts";
import { type DidString, memberClient, type MemberSession } from "./repo-client.ts";
import { publicRecords } from "./space-client.ts";

/** Whether `value` is a record at all: an object that names its type (atproto.com/specs/data-model, "$type"). */
const isRecord = (value: unknown): boolean =>
  typeof value === "object" && value !== null && typeof (value as { readonly $type?: unknown }).$type === "string";

export type PublicRepo =
  | {
      readonly ok: true;
      readonly rev: string;
      readonly records: readonly {
        readonly collection: string;
        readonly rkey: string;
        readonly cid: string;
        readonly value: unknown;
      }[];
    }
  | { readonly ok: false; readonly reason: "changed" | "unclear_end" | "unavailable" };

/**
 * Every record `did` has in `collections` at `service`, and the revision they all belong to. The caller takes what is
 * not listed for deleted, so a list that is partial, failed or read across a commit is no answer: `changed` when the
 * repo's revision moved meanwhile (it only grows, atproto.com/specs/repository), `unclear_end` when a list does not say
 * that it ended, which a PDS may do each time, else `unavailable`, an entry without a whole record included. `signal`
 * ends what is being asked.
 */
export async function readPublicRepo(
  guarded: Fetch,
  service: URL,
  did: Did,
  collections: readonly string[],
  signal: AbortSignal,
): Promise<PublicRepo> {
  const ask: MemberSession["fetchHandler"] = (path, init) => {
    const signals = init?.signal ? [signal, init.signal] : [signal];
    return guarded(new URL(path, service), { ...init, signal: AbortSignal.any(signals) });
  };
  const client = memberClient({ fetchHandler: ask }, did);
  const latestRev = async () => {
    const params = { did: did as string as DidString };
    return (await client.xrpc(com.atproto.sync.getLatestCommit, { params })).body.rev;
  };
  try {
    const rev = await latestRev();
    const left = listingAllowance();
    const records: Extract<PublicRepo, { ok: true }>["records"][number][] = [];
    for (const collection of collections)
      for await (const page of publicRecords(client, collection, left, true))
        records.push(...page.map((record) => ({ collection, ...record })));
    // Read on, one without its record would pass for a record the index refuses, and its copy would go.
    if (!records.every(({ value }) => isRecord(value))) return { ok: false, reason: "unavailable" };
    // A repo holds one record at each key, so a list that names one twice is not the list of a repo.
    const named = new Set(records.map(({ collection, rkey }) => `${collection}/${rkey}`));
    if (named.size < records.length) return { ok: false, reason: "unavailable" };
    return (await latestRev()) === rev ? { ok: true, rev, records } : { ok: false, reason: "changed" };
  } catch (error) {
    return { ok: false, reason: error instanceof UnclearEndError ? "unclear_end" : "unavailable" };
  }
}
