// A public profile: the installed AT Protocol resolvers, then each record from the AppView's index, or from the
// member's PDS (com.atproto.repo.getRecord) when the index has not got it. The index goes first: a page's level or card
// changed moments ago can show as it was until the indexer catches up, which is accepted over a PDS read on every
// visit. Their fetch and DNS options are this app's egress guard; the libraries' own handle and TXT results stand.
import { createDidResolver } from "@atproto-labs/did-resolver";
import { AtprotoHandleResolver, CachedHandleResolver } from "@atproto-labs/handle-resolver";
import { AtprotoIdentityResolver, IdentityResolverError } from "@atproto-labs/identity-resolver";
import { asDid, DidError, extractPdsUrl } from "@atproto/did";
import { type PublicCard, publicMember, publicPage } from "../../domains/page/public-page.ts";
import { chosenAvatar, readField } from "../../domains/profile/profile.ts";
import { type MemberStyle, publicStyle } from "../../domains/profile/style.ts";
import type { Did } from "../../domains/identity/index.ts";
import type { Visibility } from "../../domains/page/visibility.ts";
import { NetGuardError, resolveTxt } from "../egress/index.ts";
import type { Fetch } from "../egress/library-fetch.ts";
import type { AppviewIndex } from "../postgres/appview-index.ts";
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
      /** The member has saved no page yet. */
      readonly noPage?: true;
      /** The page names no level (domains/page/public-page.ts). */
      readonly noLevel?: true;
      /** Public whatever the page's visibility; the default look when it cannot be read. */
      readonly style: MemberStyle;
    }
  | { readonly ok: false; readonly reason: "not_found" | "unavailable" | "failed" }
  /** The account resolves but holds neither an unset profile nor a page. */
  | {
      readonly ok: false;
      readonly reason: "no_records";
      readonly did: Did;
      readonly handle: string;
      readonly style: MemberStyle;
    };

export type PublicProfileOptions = {
  readonly fetch: Fetch;
  readonly plcUrl: URL;
  readonly dnsTimeoutMs: number;
  /** The DNS lookup; the guarded one unless a test answers instead. */
  readonly resolveTxt?: typeof resolveTxt;
  /** Members' public records as Tap delivered them; none reads every record from the PDS. */
  readonly index?: AppviewIndex;
};

/** TXT as the handle resolver asks for it: null when the name has no record, throw when the lookup could not tell. */
async function txtFor(lookup: typeof resolveTxt, hostname: string, timeoutMs: number): Promise<string[] | null> {
  try {
    const rows = await lookup(hostname, { timeoutMs });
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
  // Both keep answers in memory: DID documents for an hour, handles (and handles that do not resolve) for ten
  // minutes, 1,000 at most, the libraries' defaults (did-cache-memory.js, cached-handle-resolver.js).
  const dids = createDidResolver({ fetch, plcDirectoryUrl: options.plcUrl });
  const handles = new CachedHandleResolver(
    new AtprotoHandleResolver({
      fetch,
      resolveTxt: (hostname) => txtFor(options.resolveTxt ?? resolveTxt, hostname, options.dnsTimeoutMs),
    }),
  );
  const identity = new AtprotoIdentityResolver(dids, handles);

  return {
    /**
     * The level the DID's main page holds in its public repo, read as a signed-out visitor reads it (the AppView's
     * index of that repo, else the member's PDS), with none of its cards; undefined when it could not be read.
     */
    async pageVisibility(did: Did): Promise<Visibility | undefined> {
      if (await options.index?.erased(did).catch(() => true)) return undefined;
      let service: URL | undefined;
      const page = await publicPage(
        did,
        async (collection, rkey) => {
          const indexed = await options.index?.read(did, collection, rkey);
          if (indexed !== undefined) return indexed;
          try {
            service ??= extractPdsUrl(await dids.resolve(asDid(did)));
          } catch {
            return { ok: false, reason: "unavailable" };
          }
          return readPublicRecord(fetch, service, did, collection, rkey);
        },
        () => false,
      );
      return page.ok ? page.visibility : undefined;
    },

    /** The CID of a record's current version in the DID's public repo, from its PDS; undefined when there is none or it could not be read. */
    async recordVersion(did: Did, collection: string, rkey: string): Promise<string | undefined> {
      try {
        const service = extractPdsUrl(await dids.resolve(asDid(did)));
        const read = await readPublicRecord(fetch, service, did, collection, rkey);
        return read.ok ? read.cid : undefined;
      } catch {
        return undefined;
      }
    },

    async read(actor: string): Promise<PublicProfileResult> {
      let resolved: Awaited<ReturnType<AtprotoIdentityResolver["resolve"]>>;
      try {
        resolved = await identity.resolve(actor);
      } catch (error) {
        // The DID resolver throws a DidError carrying the directory's status: 404 unknown, 410 tombstoned.
        const gone = error instanceof DidError && (error.status === 404 || error.status === 410);
        return { ok: false, reason: gone || error instanceof IdentityResolverError ? "not_found" : "unavailable" };
      }
      // A member who deleted their unset.sh account has no page here, although their records may stay on their PDS.
      try {
        if (await options.index?.erased(resolved.did)) return { ok: false, reason: "not_found" };
      } catch {
        return { ok: false, reason: "unavailable" };
      }
      let service: URL;
      try {
        service = extractPdsUrl(resolved.didDoc);
      } catch {
        return { ok: false, reason: "not_found" };
      }
      const record = async (collection: string, rkey: string) =>
        (await options.index?.read(resolved.did, collection, rkey)) ??
        readPublicRecord(fetch, service, resolved.did, collection, rkey);
      const [member, style] = await Promise.all([publicMember(resolved.did, record), publicStyle(record)]);
      if (!member.ok) {
        return member.reason === "not_found"
          ? { ok: false, reason: "no_records", did: resolved.did as Did, handle: resolved.handle, style }
          : member;
      }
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
        ...(member.noPage ? { noPage: true } : {}),
        ...(member.noLevel ? { noLevel: true } : {}),
        style,
      };
    },
  };
}
