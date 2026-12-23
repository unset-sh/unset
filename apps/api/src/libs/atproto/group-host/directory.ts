// A community as anyone sees it, from unset's group host. The host names its own groups
// (com.atproto.identity.resolveHandle), each checked against its own DID document (hosted.ts), and shows one through
// org.atgrp.internal.getGroup by who asks: a caller who may read its meta space gets its about record, with its avatar's
// CID, which is anyone while meta is publicRead. unset asks as itself, with service auth signed by its #atproto key, so a
// visitor sees what any signed-in stranger would, and a community whose meta is members-only shows only its handle.
import { com } from "@unset-sh/lexicons/atproto";
import type { Did } from "../../../shared/identity/index.ts";
import type { CommunityRead } from "../../../modules/communities/contracts.ts";
import type { Fetch } from "../../egress/index.ts";
import { shownName } from "../../../shared/records/member-text.ts";
import { boundAtprotoFetch } from "../bounded-fetch.ts";
import { refusalOf } from "../pds/pds-errors.ts";
import { publicClient } from "../pds/repo-client.ts";
import type { HostedGroups } from "./hosted.ts";
import type { ServiceIdentity } from "../service-identity.ts";

type Handle = com.atproto.identity.resolveHandle.$Params["handle"];

const GET_GROUP = "org.atgrp.internal.getGroup";
const CALL_TIMEOUT_MS = 5_000;
const AUTH_TTL_S = 60;

export type GroupDirectoryOptions = {
  /** The host's public URL. */
  readonly url: URL;
  /** Its service DID. */
  readonly did: string;
  readonly identity: ServiceIdentity;
  /** Whether a DID is a group of this host, by its own document. */
  readonly hosted: HostedGroups;
  /** The egress guard's libraryFetch. */
  readonly fetch: Fetch;
};

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value : undefined;

export function createGroupDirectory(options: GroupDirectoryOptions) {
  const hostFetch = boundAtprotoFetch(options.fetch);
  const host = publicClient(hostFetch, options.url);
  const get = (method: string, query: Record<string, string>, bearer: string) =>
    hostFetch(new URL(`/xrpc/${method}?${new URLSearchParams(query).toString()}`, options.url), {
      headers: { authorization: `Bearer ${bearer}` },
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });

  /** The group's DID for a handle this host names, or a DID as given; null when the host names no such handle. */
  const groupOf = async (actor: string): Promise<{ readonly did: string } | null | "unavailable"> => {
    if (actor.startsWith("did:")) return { did: actor };
    try {
      const { body } = await host.xrpc(com.atproto.identity.resolveHandle, {
        params: { handle: actor as Handle },
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
      return { did: body.did };
    } catch (error) {
      const { status = 502 } = refusalOf(error);
      return status >= 500 ? "unavailable" : null;
    }
  };

  return async function community(actor: string): Promise<CommunityRead> {
    try {
      const resolved = await groupOf(actor);
      if (resolved === "unavailable") return { ok: false, reason: "unavailable" };
      if (resolved === null) return { ok: false, reason: "not_found" };
      const group = resolved.did;
      const auth = await options.identity.signServiceJwt({ aud: options.did, lxm: GET_GROUP, ttlS: AUTH_TTL_S });
      const [response, own] = await Promise.all([get(GET_GROUP, { group }, auth), options.hosted(group)]);
      if (response.status >= 500) return { ok: false, reason: "unavailable" };
      if (!response.ok) return { ok: false, reason: "not_found" };
      const { group: view } = (await response.json()) as { group?: Record<string, unknown> };
      if (view === undefined || view.deactivated === true) return { ok: false, reason: "not_found" };
      if (view.did !== group) return { ok: false, reason: "not_found" };
      if (!own.ok) return own;
      // The verified handle, which is also the one asked for if a handle was.
      const { handle } = own;
      if (!actor.startsWith("did:") && actor.toLowerCase() !== handle) return { ok: false, reason: "not_found" };
      const displayName = text(view.displayName);
      const description = text(view.description);
      const avatar = text(view.avatar);
      return {
        ok: true,
        community: {
          did: group as Did,
          handle,
          ...(displayName === undefined
            ? {}
            : {
                about: {
                  displayName: shownName(displayName) || handle,
                  ...(description === undefined ? {} : { description }),
                  ...(avatar === undefined ? {} : { avatar }),
                },
              }),
        },
      };
    } catch {
      return { ok: false, reason: "unavailable" };
    }
  };
}
