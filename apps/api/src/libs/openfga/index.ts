// The Authorizer port (domains/authz) and the facts it decides from, on OpenFGA through packages/authz.
// The only folder here that imports @unset-sh/authz/openfga; @openfga/sdk itself stays inside that package.
// Every failure is `unavailable` there; this adds the log line, readiness, the owner facts recorded at sign-in, the
// visibility the member chooses, and their retraction when the member deletes their account.
import type * as Engine from "@unset-sh/authz";
import {
  openFgaAuthorizer,
  openFgaClient,
  openFgaFactWriter,
  openFgaForgetInstallations,
  openFgaReady,
} from "@unset-sh/authz/openfga";
import type * as Domain from "../../domains/authz/index.ts";
import type { AuthzFacts, Authorizer } from "../../domains/authz/index.ts";
import type { Did } from "../../domains/identity/index.ts";
import type { Secret } from "@unset-sh/server-kit";
import { int, isDevOrTest, secretFile, str, url, withRule } from "@unset-sh/server-kit";
import type { Logger } from "../../shared/log/index.ts";
import { grantOf, type Grant } from "@unset-sh/plugin-contract";
import type { InstallationProjection } from "../../domains/plugins/index.ts";

// The domain's port (domains/authz) and packages/authz each spell out the resources, actions and decisions, since the
// domain imports no package. These lines fail the type check when the two differ.
type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Holds<T extends true> = T;
export type PortsAgree = [
  Holds<Same<Domain.Resources, Engine.Resources>>,
  Holds<Same<Domain.Decision, Engine.Decision>>,
  Holds<Domain.Principal extends Engine.Principal ? true : false>,
  Holds<Same<Domain.Principal["kind"], Engine.Principal["kind"]>>,
  Holds<Same<Domain.ProfileVisibility, Engine.Visibility>>,
  Holds<Same<Domain.PluginOperation, Engine.PluginOperation>>,
  Holds<Same<Grant, Domain.PluginOperation>>,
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
  return isDevOrTest(config) || value.startsWith("https:");
};

/**
 * Needed whatever AUTHZ_MODE says: OpenFGA gets every fact, also while Postgres decides. Only where OpenFGA decides
 * (`compare`, `openfga`) does the API wait for it to answer with the API's own model before it is ready.
 */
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
  /** Without the moment a level was read: only Postgres keeps when a member came back (wiring/authz.ts). */
  facts: Omit<AuthzFacts, "readingNow" | "recordProfileVisibility"> & {
    recordProfileVisibility(did: Did, visibility: Domain.ProfileVisibility): Promise<void>;
  };
  plugins: InstallationProjection;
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
  const record = async (
    kind: "profile_owner" | "account_owner" | "profile_visibility" | "member" | "plugin_installation",
    op: "record" | "retract" | "forget",
    write: () => Promise<void>,
  ): Promise<void> => {
    try {
      await write();
      options.log.info("authz.fact_changed", { kind, phase: op });
    } catch (error) {
      // The class only. The SDK message can carry the request URL.
      options.log.warn("openfga.fact_failed", {
        kind: error instanceof Error ? error.name : "unknown",
      });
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
      recordProfileOwner: (did) =>
        record("profile_owner", "record", () => writer.record({ kind: "profile-owner", did })),
      recordAccountOwner: (did) =>
        record("account_owner", "record", () => writer.record({ kind: "account-owner", did })),
      recordProfileVisibility: (did, visibility) =>
        record("profile_visibility", "record", () => writer.record({ kind: "profile-visibility", did, visibility })),
      // Retracting the `public` level deletes every viewer tuple a level can write (`public` is the other two levels'
      // tuples and more), whichever level was recorded. Each retraction ignores a tuple already gone, so an erasure
      // cut short finishes on its next try.
      forgetMember: (did) =>
        record("member", "forget", async () => {
          await writer.retract({
            kind: "profile-visibility",
            did,
            visibility: "public",
          });
          await writer.retract({ kind: "profile-owner", did });
          await writer.retract({ kind: "account-owner", did });
          await openFgaForgetInstallations(client, did);
        }),
    },
    plugins: {
      project: (did, plugin, state) =>
        record("plugin_installation", state === null ? "retract" : "record", () =>
          state === null
            ? writer.retract({
                kind: "plugin-installation",
                did,
                plugin,
                enabled: false,
                operations: [],
              })
            : writer.record({
                kind: "plugin-installation",
                did,
                plugin,
                enabled: state.enabled,
                operations: state.operations.map(grantOf),
              }),
        ),
    },
  };
}
