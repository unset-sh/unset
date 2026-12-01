// A public profile: the installed AT Protocol resolvers, then com.atproto.repo.getRecord. Their fetch and DNS
// options are this app's egress guard. No second handle scanner or TXT policy: the libraries' own results stand.
import { createDidResolver } from "@atproto-labs/did-resolver";
import { AtprotoHandleResolver } from "@atproto-labs/handle-resolver";
import { AtprotoIdentityResolver, IdentityResolverError } from "@atproto-labs/identity-resolver";
import { extractPdsUrl } from "@atproto/did";
import { type PublicCard, type PublicDocument, publicPage } from "../../domains/profile/public-page.ts";
import { readField } from "../../domains/profile/profile.ts";
import { NetGuardError, resolveTxt } from "../egress/index.ts";
import type { Fetch } from "../egress/library-fetch.ts";
import { boundAtprotoFetch } from "./bounded-fetch.ts";
import { readPublicRecord } from "./pds/public-record.ts";

const PROFILE = { collection: "sh.unset.actor.profile", rkey: "self" } as const;

export type PublicProfile = {
  readonly did: string;
  readonly handle: string;
  readonly displayName?: string;
  readonly description?: string;
};

export type PublicProfileResult =
  | {
      readonly ok: true;
      readonly profile: PublicProfile;
      readonly documents: readonly PublicDocument[];
      readonly cards: readonly PublicCard[];
    }
  | { readonly ok: false; readonly reason: "not_found" | "unavailable" | "failed" };

export type PublicProfileOptions = {
  readonly fetch: Fetch;
  readonly plcUrl: URL;
  readonly dnsTimeoutMs: number;
};

/** TXT as the handle resolver asks for it: null when the name has no record, throw when the lookup could not tell. */
async function txtFor(hostname: string, timeoutMs: number): Promise<string[] | null> {
  try {
    const rows = await resolveTxt(hostname, { timeoutMs });
    return rows.map((chunks) => chunks.join(""));
  } catch (error) {
    if (error instanceof NetGuardError && error.code === "egress.dns_no_record") return null;
    throw error;
  }
}

export function createPublicProfiles(options: PublicProfileOptions) {
  // The resolvers and the Agent parse the response, so it is capped first (bounded-fetch.ts).
  // Bun's Fetch type adds preconnect. Nothing here calls it, and a preconnect would open a socket outside the guard.
  const fetch = Object.assign(boundAtprotoFetch(options.fetch), { preconnect: () => undefined });
  const dids = createDidResolver({ fetch, plcDirectoryUrl: options.plcUrl });
  const handles = new AtprotoHandleResolver({
    fetch,
    resolveTxt: (hostname) => txtFor(hostname, options.dnsTimeoutMs),
  });
  const identity = new AtprotoIdentityResolver(dids, handles);

  return {
    async read(actor: string): Promise<PublicProfileResult> {
      let resolved: Awaited<ReturnType<AtprotoIdentityResolver["resolve"]>>;
      try {
        resolved = await identity.resolve(actor);
      } catch (error) {
        return { ok: false, reason: error instanceof IdentityResolverError ? "not_found" : "unavailable" };
      }
      let service: URL;
      try {
        service = extractPdsUrl(resolved.didDoc);
      } catch {
        return { ok: false, reason: "not_found" };
      }
      const record = await readPublicRecord(fetch, service, resolved.did, PROFILE.collection, PROFILE.rkey);
      if (!record.ok) return record;
      const page = await publicPage(resolved.did, (collection, rkey) =>
        readPublicRecord(fetch, service, resolved.did, collection, rkey),
      );
      if (!page.ok) return page;
      const displayName = readField("displayName", record.value);
      const description = readField("description", record.value);
      return {
        ok: true,
        profile: {
          did: resolved.did,
          handle: resolved.handle,
          ...(displayName === undefined ? {} : { displayName }),
          ...(description === undefined ? {} : { description }),
        },
        documents: page.documents,
        cards: page.cards,
      };
    },
  };
}
