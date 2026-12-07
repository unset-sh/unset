// The Authorizer port (domains/authz) and the facts it decides from, on OpenFGA through packages/authz.
// The only folder here that imports @unset-sh/authz/openfga; @openfga/sdk itself stays inside that package.
// Every failure is `unavailable` there (packages/authz src/openfga/index.ts `openFgaAuthorizer`); this adds the log
// line, readiness, the owner facts recorded at sign-in, the visibility the member chooses, and their retraction when
// the member deletes their account.
import type * as Engine from "@unset-sh/authz";
import { openFgaAuthorizer, openFgaClient, openFgaFactWriter, openFgaReady } from "@unset-sh/authz/openfga";
import type * as Domain from "../../domains/authz/index.ts";
import type { AuthzFacts, Authorizer } from "../../domains/authz/index.ts";
import type { Secret } from "@unset-sh/server-kit";
import { int, secretFile, str, url, withRule } from "@unset-sh/server-kit";
import type { Logger } from "../../shared/log/index.ts";
import { grantOf, type PluginGrants } from "../../domains/plugins/index.ts";
import type { CommunityFacts } from "../../domains/community/community.ts";

// The domain's port (domains/authz) and packages/authz each spell out the resources, actions and decisions: the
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
  Holds<Same<Domain.PluginOperation, Engine.PluginOperation>>,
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
  /** The model backend checks against, written from packages/authz/model by its `write-model` step. */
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

export function createOpenFgaAuthz(options: OpenFgaOptions): {
  authorizer: Authorizer;
  facts: AuthzFacts;
  plugins: PluginGrants;
  communities: CommunityFacts;
} {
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
        // packages/authz swallows the error so no allow can come of it; the line says only that it happened.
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
      // Retracting the `public` level deletes every viewer tuple a level can write (packages/authz
      // src/openfga/index.ts `visibilityTuples`: public is the other two levels' tuples and more), whichever level was
      // recorded. Each retraction ignores a tuple already gone, so an erasure cut short finishes on its next try.
      // shortcut: a member's plugin installations are not retracted here; the install lifecycle must keep a record of
      // them and retract each before any member can install a plugin.
      forgetMember: (did) =>
        record(async () => {
          await writer.retract({ kind: "profile-visibility", did, visibility: "public" });
          await writer.retract({ kind: "profile-owner", did });
          await writer.retract({ kind: "account-owner", did });
        }),
    },
    plugins: {
      enable: (did, plugin) => record(() => writer.record({ kind: "plugin-enabled", did, plugin })),
      disable: (did, plugin) => record(() => writer.retract({ kind: "plugin-enabled", did, plugin })),
      grant: (did, plugin, operation) =>
        record(() => writer.record({ kind: "plugin-grant", did, plugin, operation: grantOf(operation) })),
      revoke: (did, plugin, operation) =>
        record(() => writer.retract({ kind: "plugin-grant", did, plugin, operation: grantOf(operation) })),
    },
    // Retracting any role deletes every role the member holds there (packages/authz `retractions`).
    communities: {
      recordRole: (community, did, role) =>
        record(() => writer.record({ kind: "community-role", community, did, role })),
      forgetRole: (community, did) =>
        record(() => writer.retract({ kind: "community-role", community, did, role: "member" })),
    },
  };
}
