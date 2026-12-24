// How identities are asked for: DID documents and `.well-known/atproto-did` over the egress guard, `_atproto` TXT
// records over its DNS lookup. did:plc documents go under the fixed `plc` policy (or `localPlc`), every other host
// under `atproto`.
import { ConfigError } from "@unset-sh/server-kit";
import {
  atproto,
  type Fetch,
  guardedFetch,
  LOCAL_PLC_ORIGIN,
  localPlc,
  type NetGuard,
  NetGuardError,
  plc,
  resolveTxt,
  type TxtOptions,
} from "../egress/index.ts";
import { boundAtprotoFetch } from "./bounded-fetch.ts";

export type IdentityNetwork = {
  readonly fetch: Fetch;
  /** Each TXT record of `name`, or null when it has none; throws a NetGuardError when that could not be told. */
  readonly txt: (name: string) => Promise<readonly string[] | null>;
};

export type IdentityNetworkOptions = {
  readonly guard: NetGuard;
  /** PLC_URL: the PLC directory; its host must be one the guard's `plc` policy allows. */
  readonly plcUrl: URL;
  /** INTERNAL_HOSTS, the guard's own: a PLC_URL host listed there is the local stack's PLC directory. */
  readonly internalHosts?: readonly string[];
  /** IDENTITY_HTTP_TIMEOUT_MS */
  readonly httpTimeoutMs: number;
  /** IDENTITY_DNS_TIMEOUT_MS */
  readonly dnsTimeoutMs: number;
  /** Test seam: the TXT resolver (DNS is an unmanaged dependency). */
  readonly createResolver?: TxtOptions["createResolver"];
};

/** The largest DID document read, and far more than a well-known handle needs. */
const MAX_BYTES = 64 * 1024;

/**
 * Throws (a configuration error) unless PLC_URL is https on a host the guard's `plc` policy allows, on one of the
 * guard's internal hosts (the local stack's PLC directory, under the `atproto` policy that honours them), or exactly
 * the in-stack directory's origin (staging's test PLC, under `localPlc`).
 */
export function createIdentityNetwork(options: IdentityNetworkOptions): IdentityNetwork {
  const { guard, plcUrl } = options;
  const inStack = plcUrl.origin === LOCAL_PLC_ORIGIN;
  const local = plcUrl.protocol === "https:" && (options.internalHosts ?? []).includes(plcUrl.hostname);
  const fixed = plc.kind === "fixed" && plcUrl.protocol === "https:" && plc.hosts.includes(plcUrl.hostname);
  if (!inStack && !local && !fixed) {
    // A configuration mistake, so the server exits 78 with config.invalid like any other bad key.
    throw new ConfigError([{ key: "PLC_URL", reason: "invalid" }]);
  }
  const limits = { timeoutMs: options.httpTimeoutMs, maxBytes: MAX_BYTES };
  const directory = guardedFetch(guard, inStack ? localPlc : local ? atproto : plc, limits);
  const anyHost = guardedFetch(guard, atproto, limits);
  return {
    fetch: boundAtprotoFetch((input, init) => {
      const { origin } = new URL(input instanceof Request ? input.url : input);
      return (origin === plcUrl.origin ? directory : anyHost)(input, init);
    }),
    async txt(name) {
      try {
        const records = await resolveTxt(name, {
          timeoutMs: options.dnsTimeoutMs,
          ...(options.createResolver ? { createResolver: options.createResolver } : {}),
        });
        return records.map((chunks) => chunks.join(""));
      } catch (error) {
        if (error instanceof NetGuardError && error.code === "egress.dns_no_record") return null;
        throw error;
      }
    },
  };
}
