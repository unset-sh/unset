// A public profile: the installed AT Protocol resolvers, then com.atproto.repo.getRecord. Their fetch and DNS
// options are this app's egress guard. No second handle scanner or TXT policy: the libraries' own results stand.
import { createDidResolver } from "@atproto-labs/did-resolver";
import { AtprotoHandleResolver } from "@atproto-labs/handle-resolver";
import { AtprotoIdentityResolver, IdentityResolverError } from "@atproto-labs/identity-resolver";
import { asDid, extractPdsUrl } from "@atproto/did";
import { type PublicCard, publicMember, publicPage } from "../../domains/profile/public-page.ts";
import { chosenAvatar, readField } from "../../domains/profile/profile.ts";
import type { Did } from "../../domains/identity/index.ts";
import type { Visibility } from "../../domains/profile/visibility.ts";
import { NetGuardError, resolveTxt } from "../egress/index.ts";
import type { Fetch } from "../egress/library-fetch.ts";
import { boundAtprotoFetch } from "./bounded-fetch.ts";
import { readPublicRecord } from "./pds/public-record.ts";

export type PublicProfile = {
  readonly did: string;
  readonly handle: string;
  readonly displayName?: string;
  readonly description?: string;
  readonly avatar?: string;
};

export type PublicProfileResult =
  | {
      readonly ok: true;
      readonly profile: PublicProfile;
      readonly cards: readonly PublicCard[];
      readonly visibility: Visibility;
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
    /**
     * The level the DID's main page holds in its public repo, read as a signed-out visitor reads it, with none of its
     * cards; undefined when the DID or the repo could not be read.
     */
    async pageVisibility(did: Did): Promise<Visibility | undefined> {
      let service: URL;
      try {
        const document = await dids.resolve(asDid(did));
        service = extractPdsUrl(document);
      } catch {
        return undefined;
      }
      const page = await publicPage(
        did,
        (collection, rkey) => readPublicRecord(fetch, service, did, collection, rkey),
        () => false,
      );
      return page.ok ? page.visibility : undefined;
    },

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
      const member = await publicMember(resolved.did, (collection, rkey) =>
        readPublicRecord(fetch, service, resolved.did, collection, rkey),
      );
      if (!member.ok) return member;
      const displayName = readField("displayName", member.profile);
      const description = readField("description", member.profile);
      const avatar = chosenAvatar(member.profile);
      return {
        ok: true,
        profile: {
          did: resolved.did,
          handle: resolved.handle,
          ...(displayName === undefined ? {} : { displayName }),
          ...(description === undefined ? {} : { description }),
          ...(avatar === undefined ? {} : { avatar }),
        },
        cards: member.cards,
        visibility: member.visibility,
      };
    },
  };
}
