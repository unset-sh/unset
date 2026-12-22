// Reading a record in someone's space as the person viewing it, the way any app reads a space (permissioned spaces):
//   1. the viewer's own PDS issues a short delegation token for the space, over the viewer's OAuth session;
//   2. the space host (the authority's PDS) trades it for a space credential bound to a fresh P-256 key, after its
//      policy admits the viewer (a member list, or the owner alone);
//   3. the read is signed with that key and asks for a record MAC keyed to the writer's `#atproto_kem` key.
// The space host decides access; unset only carries the viewer's own grant. Space hosts and DID documents are reached
// through the egress guard, as public-profile.ts does.
import { P256Keypair } from "@atproto/crypto";
import { createDidResolver } from "@atproto-labs/did-resolver";
import { extractPdsUrl } from "@atproto/did";
import { createSpaceSigHeaders, encapsulate, formatMacRequest, RECORD_MAC_PROFILE } from "@atproto/space";
import { fromJson, sh } from "@unset-sh/lexicons";
import type { Did } from "../../domains/identity/index.ts";
import type { Fetch } from "../egress/library-fetch.ts";
import { BodyTooLargeError } from "@unset-sh/server-kit";
import { boundAtprotoFetch } from "./bounded-fetch.ts";
import { type Allowance, listingAllowance, pagesOf, parseWithin } from "./listing.ts";
import type { PdsContext } from "./pds/pds-call.ts";
import type { PdsCall } from "./pds/repo-record.ts";
import { readPublicRecord } from "./pds/public-record.ts";
import { isNotFound, xrpcText } from "./pds/space-client.ts";

export type SpaceRead =
  | { readonly ok: true; readonly value: unknown; readonly cid: string | null }
  /** `forbidden`: the space's policy does not admit the viewer. `not_found`: no such record or space. */
  | { readonly ok: false; readonly reason: "forbidden" | "not_found" | "unavailable" };

export type SpaceReaderOptions = {
  readonly pdsCall: PdsCall;
  /** The guarded fetch for DID documents and space hosts. */
  readonly fetch: Fetch;
  readonly plcUrl: URL;
  readonly notify?: (space: string) => { readonly endpoint: string; readonly token: string } | undefined;
  /** Told when the host could not confirm the notify endpoint, so the viewer's space is read without updates. */
  readonly unconfirmed?: (viewer: Did, space: string) => void;
};

/** A space's authority DID: `at:space/<did>/<type>/<skey>`. */
export const spaceAuthority = (space: string): string | undefined => {
  const [scheme, did, type, skey, ...rest] = space.split("/");
  return scheme === "at:space" && did?.startsWith("did:") && type && skey && rest.length === 0 ? did : undefined;
};

type Json = Record<string, unknown>;

function context(): PdsContext {
  return { memo: new Map(), deadline: AbortSignal.timeout(15_000), deadlineAt: performance.now() + 15_000 };
}

/** The longest cursor taken from a space host; a caller hands it back in an address. */
const MAX_CURSOR = 512;

/** One call's pages all end by this time, so a host that answers a page at a time cannot hold a read for minutes. */
const SCAN_DEADLINE_MS = 15_000;

export function createSpaceReader(options: SpaceReaderOptions) {
  const guarded = Object.assign(boundAtprotoFetch(options.fetch), { preconnect: () => undefined });
  const dids = createDidResolver({ fetch: guarded, plcDirectoryUrl: options.plcUrl });
  // One credential per (viewer, space) for 10 seconds, long enough for one page's reads. A space host checks the
  // member list when it issues a credential, not on each read, so a longer hold would let someone just removed (an
  // ended friendship) keep reading until it ran out.
  const credentials = new Map<string, { readonly token: string; readonly key: P256Keypair; readonly until: number }>();

  const doc = async (did: string) => dids.resolve(did as Parameters<typeof dids.resolve>[0]);

  const issuing = new Map<string, ReturnType<typeof issue>>();

  /** The viewer's credential for `space`, or why there is none; reads started together share one request for it. */
  function credential(viewer: Did, space: string, host: URL) {
    const key = `${viewer} ${space}`;
    const held = credentials.get(key);
    if (held !== undefined && held.until > Date.now()) return Promise.resolve({ ok: true as const, ...held });
    const running = issuing.get(key) ?? issue(viewer, space, host, key).finally(() => issuing.delete(key));
    issuing.set(key, running);
    return running;
  }

  async function issue(viewer: Did, space: string, host: URL, key: string) {
    const delegation = await options.pdsCall(
      context(),
      viewer,
      async (agent) => {
        const response = await agent.fetchHandler(
          `/xrpc/com.atproto.space.getDelegationToken?${new URLSearchParams({ space }).toString()}`,
          { method: "GET" },
        );
        const body = (await response.json().catch(() => ({}))) as Json;
        return response.ok && typeof body.token === "string" ? body.token : null;
      },
      { idempotent: true },
    );
    if (delegation.kind !== "ok") return { ok: false as const, reason: "unavailable" as const };
    if (delegation.value === null) return { ok: false as const, reason: "forbidden" as const };
    const keypair = await P256Keypair.create();
    const authorize = async (notify: unknown) => {
      const response = await guarded(new URL("/xrpc/com.atproto.space.authorizeSpaceSync", host), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ space, credentialKey: keypair.did(), delegationToken: delegation.value, notify }),
      });
      return { response, body: (await response.json().catch(() => ({}))) as Json };
    };
    const notify = spaceAuthority(space) === viewer ? options.notify?.(space) : undefined;
    let { response: authorized, body } = await authorize(notify);
    if (notify !== undefined && body.error === "RegistrationNotConfirmed") {
      options.unconfirmed?.(viewer, space);
      ({ response: authorized, body } = await authorize(undefined));
    }
    if (!authorized.ok || typeof body.credential !== "string") {
      return {
        ok: false as const,
        reason: authorized.status >= 500 ? ("unavailable" as const) : ("forbidden" as const),
      };
    }
    const now = Date.now();
    for (const [held, { until }] of credentials) if (until <= now) credentials.delete(held);
    const fresh = { token: body.credential, key: keypair, until: now + 10_000 };
    credentials.set(key, fresh);
    return { ok: true as const, ...fresh };
  }

  /** Signed headers for a request to `audience` with the viewer's credential for `space`, and the hosts involved. */
  async function signed(viewer: Did, space: string, audience: string, repo: Did | undefined) {
    const authority = spaceAuthority(space);
    if (authority === undefined) return { ok: false as const, reason: "not_found" as const };
    let host: URL;
    let repoHost: URL | undefined;
    let kem: string | undefined;
    try {
      host = extractPdsUrl(await doc(authority));
      if (repo !== undefined) {
        const writer = await doc(repo);
        repoHost = extractPdsUrl(writer);
        kem = writer.verificationMethod?.find((method) => method.id.endsWith("#atproto_kem"))?.publicKeyMultibase;
      }
    } catch {
      return { ok: false as const, reason: "unavailable" as const };
    }
    if (repo !== undefined && kem === undefined) return { ok: false as const, reason: "unavailable" as const };
    const held = await credential(viewer, space, host);
    if (!held.ok) return held;
    const { headers } = await createSpaceSigHeaders({
      authorization: `Atproto-Space-Credential ${held.token}`,
      audience: audience as `did:${string}:${string}`,
      keypair: held.key,
    });
    if (kem !== undefined) {
      const { keyShare } = await encapsulate(`did:key:${kem}`);
      headers["accept-signature"] = formatMacRequest(RECORD_MAC_PROFILE, keyShare);
    }
    return { ok: true as const, headers, host, repoHost };
  }

  /** One query to a space's or a writer's host; a refusal throws with its status and error name. */
  const ask = (
    auth: { readonly headers: Record<string, string> },
    host: URL | undefined,
    nsid: string,
    query: Json,
    signal?: AbortSignal,
  ) =>
    xrpcText(
      {
        fetchHandler: (path) =>
          guarded(new URL(path, host), { headers: auth.headers, ...(signal === undefined ? {} : { signal }) }),
      },
      nsid,
      { query },
    );

  /** Why a read failed. A host that throws, or asks to be tried later, fails as one that does not answer. */
  const failed = (error: unknown) => {
    const { status } = error as { readonly status?: unknown };
    if (isNotFound(error)) return { ok: false, reason: "not_found" } as const;
    if (typeof status !== "number" || status >= 500 || status === 429)
      return { ok: false, reason: "unavailable" } as const;
    return { ok: false, reason: "forbidden" } as const;
  };

  return {
    /**
     * Authorizes a sync of the viewer's own space so its host registers unset's notify endpoint; true once it has.
     * A registration lasts as long as the credential, and the host's first notice after it lapses says so.
     */
    async watch(viewer: Did, space: string): Promise<boolean> {
      if (spaceAuthority(space) !== viewer || options.notify?.(space) === undefined) return false;
      let host: URL;
      try {
        host = extractPdsUrl(await doc(viewer));
      } catch {
        return false;
      }
      return (await credential(viewer, space, host)).ok;
    },

    /** Public protocol discovery requires neither an Unset account nor the other person's OAuth grant. */
    async discoverInbox(
      did: Did,
    ): Promise<
      | { readonly ok: true; readonly space: string }
      | { readonly ok: false; readonly reason: "not_found" | "unavailable" | "unsupported" }
    > {
      try {
        const host = extractPdsUrl(await doc(did));
        const record = await readPublicRecord(guarded, host, did, sh.unset.graph.declaration.$type, "self");
        if (!record.ok) return { ok: false, reason: record.reason === "failed" ? "unsupported" : record.reason };
        const declaration = sh.unset.graph.declaration.$safeParse(fromJson(record.value));
        const space = `at:space/${did}/sh.unset.space.inbox/self`;
        if (!declaration.success || declaration.value.version !== 1 || declaration.value.inbox !== space)
          return { ok: false, reason: "unsupported" };
        return { ok: true, space };
      } catch {
        return { ok: false, reason: "unavailable" };
      }
    },

    /**
     * Record `collection`/`rkey` that `repo` wrote in `space`, read as `viewer`; `unavailable` past `left`.
     */
    async read(
      viewer: Did,
      space: string,
      repo: Did,
      collection: string,
      rkey: string,
      left: Allowance = listingAllowance(),
    ): Promise<SpaceRead> {
      const auth = await signed(viewer, space, repo, repo);
      if (!auth.ok) return auth;
      try {
        const query = { space, repo, collection, rkey };
        const body = parseWithin(await ask(auth, auth.repoHost, "com.atproto.space.getRecord", query), left);
        return { ok: true, value: body.value, cid: typeof body.cid === "string" ? body.cid : null };
      } catch (error) {
        // Someone else's record too large for any answer reads as absent, like one that breaks its lexicon: nobody will
        // ever read it. The viewer's own is unavailable, so nothing takes it for deleted; an export lists (`list`).
        if (error instanceof BodyTooLargeError && repo !== viewer) return { ok: false, reason: "not_found" };
        return failed(error);
      }
    },

    /** Records of `collection` that `repo` wrote in `space`; `unavailable` when they do not fit in `left`, never a part of them. */
    list: async (
      viewer: Did,
      space: string,
      repo: Did,
      collection: string,
      left: Allowance = listingAllowance(),
    ): Promise<
      | { readonly ok: true; readonly records: readonly { rkey: string; value: unknown }[] }
      | { readonly ok: false; readonly reason: "forbidden" | "not_found" | "unavailable" }
    > => {
      const auth = await signed(viewer, space, repo, repo);
      if (!auth.ok) return auth;
      const found: { rkey: string; value: unknown }[] = [];
      const signal = AbortSignal.timeout(SCAN_DEADLINE_MS);
      const query = { space, repo, collection };
      try {
        const pages = pagesOf(
          "records",
          (page) => ask(auth, auth.repoHost, "com.atproto.space.listRecords", { ...query, ...page }, signal),
          left,
        );
        for await (const page of pages) {
          for (const { rkey, value } of page) if (typeof rkey === "string") found.push({ rkey, value });
        }
        return { ok: true, records: found };
      } catch (error) {
        return failed(error);
      }
    },

    /**
     * One page of the repos that have written to `space`, at most `limit`, read as `viewer`; those removed are left
     * out. The PDS lists them by their last write, oldest first, so `cursor` also leads to whoever wrote since.
     */
    async writers(
      viewer: Did,
      space: string,
      limit: number,
      cursor?: string,
    ): Promise<
      | { readonly ok: true; readonly repos: readonly Did[]; readonly cursor?: string }
      | { readonly ok: false; readonly reason: "forbidden" | "not_found" | "unavailable" }
    > {
      const authority = spaceAuthority(space);
      if (authority === undefined) return { ok: false, reason: "not_found" };
      const auth = await signed(viewer, space, authority, undefined);
      if (!auth.ok) return auth;
      try {
        const query = { space, limit, ...(cursor === undefined ? {} : { cursor }) };
        const page = parseWithin(
          await ask(auth, auth.host, "com.atproto.space.listWriters", query),
          listingAllowance(),
        );
        const entries: unknown = page.repos;
        const next = page.cursor;
        if (!Array.isArray(entries) || entries.length > limit) return { ok: false, reason: "unavailable" };
        if (typeof next === "string" && next.length > MAX_CURSOR) return { ok: false, reason: "unavailable" };
        const repos = (entries as readonly (Json | null)[]).flatMap((entry) =>
          typeof entry?.repo === "string" && entry.$type !== "com.atproto.space.defs#repoRemoved"
            ? [entry.repo as Did]
            : [],
        );
        // Entries behind the cursor they were asked with would come again for ever; an empty page there is the end.
        if (next === cursor && cursor !== undefined && entries.length > 0) return { ok: false, reason: "unavailable" };
        return typeof next !== "string" || next === "" || next === cursor
          ? { ok: true, repos }
          : { ok: true, repos, cursor: next };
      } catch (error) {
        return failed(error);
      }
    },
  };
}
