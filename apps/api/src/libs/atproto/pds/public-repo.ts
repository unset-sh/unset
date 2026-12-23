// A member's public records, read whole from their PDS with no session, to compare the index with.
import { com } from "@unset-sh/lexicons/atproto";
import type { Did } from "../../../shared/identity/index.ts";
import type { Fetch } from "../../egress/library-fetch.ts";
import { listingAllowance } from "../listing.ts";
import { type DidString, memberClient } from "./repo-client.ts";
import { publicRecords } from "./space-client.ts";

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
  | { readonly ok: false; readonly reason: "changed" | "unavailable" };

/**
 * Every record `did` has in `collections` at `service`, and the revision they all belong to. The caller takes what is
 * not listed for deleted, so a list that is partial, failed or read across a commit is no answer: `changed` when the
 * repo's revision moved meanwhile (it only grows, atproto.com/specs/repository), else `unavailable`.
 */
export async function readPublicRepo(
  fetch: Fetch,
  service: URL,
  did: Did,
  collections: readonly string[],
): Promise<PublicRepo> {
  const client = memberClient({ fetchHandler: (path, init) => fetch(new URL(path, service), init) }, did);
  const latestRev = async () => {
    const params = { did: did as string as DidString };
    return (await client.xrpc(com.atproto.sync.getLatestCommit, { params })).body.rev;
  };
  try {
    const rev = await latestRev();
    const left = listingAllowance();
    const records: Extract<PublicRepo, { ok: true }>["records"][number][] = [];
    for (const collection of collections)
      for await (const page of publicRecords(client, collection, left))
        records.push(...page.map((record) => ({ collection, ...record })));
    return (await latestRev()) === rev ? { ok: true, rev, records } : { ok: false, reason: "changed" };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}
