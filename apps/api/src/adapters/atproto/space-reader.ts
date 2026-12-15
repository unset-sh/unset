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
import type { PdsContext } from "./pds/pds-call.ts";
import type { PdsCall } from "./pds/repo-record.ts";
import { readPublicRecord } from "./pds/public-record.ts";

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

/** How many pages of 100 writers one inbox read follows. */
const WRITER_PAGES = 10;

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

  /**
   * A writer's host that throws fails only that read: anyone writes an inbox, and its records may be too large for any
   * response, which reads as absent like a record that breaks its lexicon.
   */
  const thrown = (error: unknown) => ({
    ok: false as const,
    reason: error instanceof BodyTooLargeError ? ("not_found" as const) : ("unavailable" as const),
  });

  const failed = (response: Response, body: Json) =>
    body.error === "RecordNotFound" || body.error === "RepoNotFound"
      ? { ok: false as const, reason: "not_found" as const }
      : { ok: false as const, reason: response.status >= 500 ? ("unavailable" as const) : ("forbidden" as const) };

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

    /** Record `collection`/`rkey` that `repo` wrote in `space`, read as `viewer`. */
    async read(viewer: Did, space: string, repo: Did, collection: string, rkey: string): Promise<SpaceRead> {
      const auth = await signed(viewer, space, repo, repo);
      if (!auth.ok) return auth;
      try {
        const response = await guarded(
          new URL(
            `/xrpc/com.atproto.space.getRecord?${new URLSearchParams({ space, repo, collection, rkey }).toString()}`,
            auth.repoHost,
          ),
          { headers: auth.headers },
        );
        const body = (await response.json().catch(() => ({}))) as Json;
        if (response.ok) return { ok: true, value: body.value, cid: typeof body.cid === "string" ? body.cid : null };
        return failed(response, body);
      } catch (error) {
        return thrown(error);
      }
    },

    /** Records of `collection` that `repo` wrote in `space`; a bounded/incomplete scan is a failure. */
    list: async (
      viewer: Did,
      space: string,
      repo: Did,
      collection: string,
    ): Promise<
      | { readonly ok: true; readonly records: readonly { rkey: string; value: unknown }[] }
      | { readonly ok: false; readonly reason: "forbidden" | "not_found" | "unavailable" }
    > => {
      const auth = await signed(viewer, space, repo, repo);
      if (!auth.ok) return auth;
      const found: { rkey: string; value: unknown }[] = [];
      const seen = new Set<string>();
      const signal = AbortSignal.timeout(SCAN_DEADLINE_MS);
      let cursor: string | undefined;
      try {
        for (let page = 0; page < 100; page++) {
          const response = await guarded(
            new URL(
              `/xrpc/com.atproto.space.listRecords?${new URLSearchParams({ space, repo, collection, limit: "100", ...(cursor === undefined ? {} : { cursor }) }).toString()}`,
              auth.repoHost,
            ),
            { headers: auth.headers, signal },
          );
          const body = (await response.json().catch(() => ({}))) as Json;
          if (!response.ok) return failed(response, body);
          const records = Array.isArray(body.records) ? (body.records as { rkey?: unknown; value?: unknown }[]) : [];
          found.push(
            ...records.flatMap((record) =>
              typeof record.rkey === "string" ? [{ rkey: record.rkey, value: record.value }] : [],
            ),
          );
          cursor = typeof body.cursor === "string" && body.cursor !== "" ? body.cursor : undefined;
          if (cursor === undefined) return { ok: true, records: found };
          if (seen.has(cursor)) return { ok: false, reason: "unavailable" };
          seen.add(cursor);
        }
      } catch (error) {
        return thrown(error);
      }
      return { ok: false, reason: "unavailable" };
    },

    /** The repos that have written to `space` and still count there (not removed), read as `viewer`. */
    async writers(
      viewer: Did,
      space: string,
    ): Promise<
      | { readonly ok: true; readonly repos: readonly Did[] }
      | { readonly ok: false; readonly reason: "forbidden" | "not_found" | "unavailable" }
    > {
      const authority = spaceAuthority(space);
      if (authority === undefined) return { ok: false, reason: "not_found" };
      const auth = await signed(viewer, space, authority, undefined);
      if (!auth.ok) return auth;
      const found: Did[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      const signal = AbortSignal.timeout(SCAN_DEADLINE_MS);
      // At most WRITER_PAGES pages: an inbox past that many writers is read only that far.
      for (let page = 0; page < WRITER_PAGES; page++) {
        const query = new URLSearchParams({ space, limit: "100", ...(cursor === undefined ? {} : { cursor }) });
        const response = await guarded(new URL(`/xrpc/com.atproto.space.listWriters?${query.toString()}`, auth.host), {
          headers: auth.headers,
          signal,
        });
        const body = (await response.json().catch(() => ({}))) as Json;
        if (!response.ok) return failed(response, body);
        const repos = Array.isArray(body.repos) ? (body.repos as { $type?: unknown; repo?: unknown }[]) : [];
        for (const entry of repos) {
          if (typeof entry.repo === "string" && entry.$type !== "com.atproto.space.defs#repoRemoved") {
            found.push(entry.repo as Did);
          }
        }
        cursor = repos.length > 0 && typeof body.cursor === "string" ? body.cursor : undefined;
        if (cursor === undefined) return { ok: true, repos: found };
        if (seen.has(cursor)) return { ok: false, reason: "unavailable" };
        seen.add(cursor);
      }
      return { ok: false, reason: "unavailable" };
    },
  };
}
