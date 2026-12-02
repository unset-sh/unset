// Reading a record in someone's space as the person viewing it, the way any app reads a space (atproto proposal 0016,
// @atproto/pds 0.6.0, @atproto/space 0.1.0; recipe proven in the community spike, 2026-12-02):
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
import type { Did } from "../../domains/identity/index.ts";
import type { Fetch } from "../egress/library-fetch.ts";
import { boundAtprotoFetch } from "./bounded-fetch.ts";
import type { PdsContext } from "./pds/pds-call.ts";
import type { PdsCall } from "./pds/repo-record.ts";

export type SpaceRead =
  | { readonly ok: true; readonly value: unknown; readonly cid: string | null }
  /** `forbidden`: the space's policy does not admit the viewer. `not_found`: no such record or space. */
  | { readonly ok: false; readonly reason: "forbidden" | "not_found" | "unavailable" };

export type SpaceReaderOptions = {
  readonly pdsCall: PdsCall;
  /** The guarded fetch for DID documents and space hosts. */
  readonly fetch: Fetch;
  readonly plcUrl: URL;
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

export function createSpaceReader(options: SpaceReaderOptions) {
  const guarded = Object.assign(boundAtprotoFetch(options.fetch), { preconnect: () => undefined });
  const dids = createDidResolver({ fetch: guarded, plcDirectoryUrl: options.plcUrl });
  // shortcut: one credential per (viewer, space) for 5 minutes in this process, under the space host's 10-minute
  // default; share it across instances when there is more than one API process.
  const credentials = new Map<string, { readonly token: string; readonly key: P256Keypair; readonly until: number }>();

  const doc = async (did: string) => dids.resolve(did as Parameters<typeof dids.resolve>[0]);

  /** The viewer's credential for `space`, or why there is none. */
  async function credential(viewer: Did, space: string, host: URL) {
    const key = `${viewer} ${space}`;
    const held = credentials.get(key);
    if (held !== undefined && held.until > Date.now()) return { ok: true as const, ...held };
    const delegation = await options.pdsCall(
      context(),
      viewer,
      async (agent) => {
        const response = await agent.fetchHandler(
          `/xrpc/com.atproto.space.getDelegationToken?${new URLSearchParams({ space })}`,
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
    const authorized = await guarded(new URL("/xrpc/com.atproto.space.authorizeSpaceSync", host), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ space, credentialKey: keypair.did(), delegationToken: delegation.value }),
    });
    const body = (await authorized.json().catch(() => ({}))) as Json;
    if (!authorized.ok || typeof body.credential !== "string") {
      return {
        ok: false as const,
        reason: authorized.status >= 500 ? ("unavailable" as const) : ("forbidden" as const),
      };
    }
    const fresh = { token: body.credential, key: keypair, until: Date.now() + 5 * 60_000 };
    credentials.set(key, fresh);
    return { ok: true as const, ...fresh };
  }

  return {
    /** Record `collection`/`rkey` that `repo` wrote in `space`, read as `viewer`. */
    async read(viewer: Did, space: string, repo: Did, collection: string, rkey: string): Promise<SpaceRead> {
      const authority = spaceAuthority(space);
      if (authority === undefined) return { ok: false, reason: "not_found" };
      let host: URL;
      let repoHost: URL;
      let kem: string | undefined;
      try {
        host = extractPdsUrl(await doc(authority));
        const writer = await doc(repo);
        repoHost = extractPdsUrl(writer);
        kem = writer.verificationMethod?.find((method) => method.id.endsWith("#atproto_kem"))?.publicKeyMultibase;
      } catch {
        return { ok: false, reason: "unavailable" };
      }
      if (kem === undefined) return { ok: false, reason: "unavailable" };
      const held = await credential(viewer, space, host);
      if (!held.ok) return held;
      const { headers } = await createSpaceSigHeaders({
        authorization: `Atproto-Space-Credential ${held.token}`,
        audience: repo as `did:${string}:${string}`,
        keypair: held.key,
      });
      const { keyShare } = await encapsulate(`did:key:${kem}`);
      headers["accept-signature"] = formatMacRequest(RECORD_MAC_PROFILE, keyShare);
      const response = await guarded(
        new URL(
          `/xrpc/com.atproto.space.getRecord?${new URLSearchParams({ space, repo, collection, rkey })}`,
          repoHost,
        ),
        { headers },
      );
      const body = (await response.json().catch(() => ({}))) as Json;
      if (response.ok) return { ok: true, value: body.value, cid: typeof body.cid === "string" ? body.cid : null };
      if (body.error === "RecordNotFound" || body.error === "RepoNotFound") return { ok: false, reason: "not_found" };
      return { ok: false, reason: response.status >= 500 ? "unavailable" : "forbidden" };
    },
  };
}
