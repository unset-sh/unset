// The Authorizer port (domains/access) and the facts it decides from, on OpenFGA through packages/access (agent-kit
// org-0022). The only folder here that imports @unset-sh/access/openfga; @openfga/sdk itself stays inside that package.
// Every failure is `unavailable` there (packages/access src/openfga/index.ts `openFgaAuthorizer`); this adds the log
// line, readiness, the owner facts recorded at sign-in and the visibility the member chooses.
import type * as Engine from "@unset-sh/access";
import { openFgaAuthorizer, openFgaClient, openFgaFactWriter, openFgaReady } from "@unset-sh/access/openfga";
import type * as Domain from "../../domains/access/index.ts";
import type { AccessFacts, Authorizer } from "../../domains/access/index.ts";
import type { Secret } from "../../shared/config/index.ts";
import { int, secretFile, str, url, withRule } from "../../shared/config/index.ts";
import type { Logger } from "../../shared/log/index.ts";

// The domain's port (domains/access) and packages/access each spell out the resources, actions and decisions: the
// domain imports no package, so it cannot take them from there. These lines fail the type check the moment the two
// differ, so a resource or action added on one side has to be added on the other.
type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Holds<T extends true> = T;
export type PortsAgree = [
  Holds<Same<Domain.Resources, Engine.Resources>>,
  Holds<Same<Domain.Decision, Engine.Decision>>,
  Holds<Domain.Principal extends Engine.Principal ? true : false>,
  Holds<Same<Domain.Principal["kind"], Engine.Principal["kind"]>>,
  Holds<Same<Domain.ProfileVisibility, Engine.Visibility>>,
];

/** An OpenFGA store or model id: a ULID (OpenFGA's `CreateStore` and `WriteAuthorizationModel` answer one). */
const ULID = /[0-9A-HJKMNP-TV-Z]{26}/;

/**
 * Plain HTTP only in dev and test, which run on loopback. Staging runs as `prod` (config.ts) and must use HTTPS, so
 * the store id, the model id and the preshared key are not sent in the clear and a Check answer cannot be rewritten
 * on the path.
 */
const openFgaUrlIsLocalOrHttps = (config: Readonly<Record<string, unknown>>): boolean => {
  const value = config.OPENFGA_URL;
  if (typeof value !== "string") return false;
  return config.UNSET_ENV === "dev" || config.UNSET_ENV === "test" || value.startsWith("https:");
};

export const openFgaFields = {
  /** OpenFGA's HTTP API, reachable only by backend. */
  OPENFGA_URL: withRule(url({ protocols: ["http:", "https:"] }), openFgaUrlIsLocalOrHttps),
  OPENFGA_STORE_ID: str({ pattern: ULID }),
  /** The model backend checks against, written from packages/access/model by its `write-model` step. */
  OPENFGA_MODEL_ID: str({ pattern: ULID }),
  /** OpenFGA's preshared key (`authn.method: preshared`), from OPENFGA_KEY_FILE. */
  OPENFGA_KEY: secretFile({ minBytes: 16 }),
  /** A call that takes longer is `unavailable`, answered as 503. */
  OPENFGA_TIMEOUT_MS: int({ min: 10, max: 5_000, default: 200 }),
};

export type OpenFgaOptions = {
  readonly url: string;
  readonly storeId: string;
  readonly modelId: string;
  readonly key: Secret;
  readonly timeoutMs: number;
  readonly log: Logger;
};

export function createOpenFgaAccess(options: OpenFgaOptions): { authorizer: Authorizer; facts: AccessFacts } {
  const client = openFgaClient({
    url: options.url,
    storeId: options.storeId,
    modelId: options.modelId,
    key: options.key.reveal(),
    timeoutMs: options.timeoutMs,
  });
  const decide = openFgaAuthorizer(client);
  const writer = openFgaFactWriter(client);
  const record = async (write: () => Promise<void>): Promise<void> => {
    try {
      await write();
    } catch (error) {
      // The class only. The SDK message can carry the request URL.
      options.log.warn("openfga.fact_failed", { kind: error instanceof Error ? error.name : "unknown" });
      throw error;
    }
  };
  return {
    authorizer: {
      async may(principal, action, resource) {
        const decision = await decide.may(principal, action, resource);
        // packages/access swallows the SDK error so no allow can come of it; the line says only that it happened.
        if (decision === "unavailable") options.log.logError(new Error("openfga: no decision"));
        return decision;
      },
      ready: () => openFgaReady(client),
    },
    facts: {
      // Owner only: who else sees the profile is the member's choice, recorded when they make it.
      recordProfileOwner: (did) => record(() => writer.record({ kind: "profile-owner", did })),
      recordAccountOwner: (did) => record(() => writer.record({ kind: "account-owner", did })),
      recordProfileVisibility: (did, visibility) =>
        record(() => writer.record({ kind: "profile-visibility", did, visibility })),
    },
  };
}
