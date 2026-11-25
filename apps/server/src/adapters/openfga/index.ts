// The Authorizer port (domains/access) and the facts it decides from, on OpenFGA through packages/access (agent-kit
// org-0022). The only folder here that imports @unset-sh/access/openfga; @openfga/sdk itself stays inside that package.
// Every failure is `unavailable` there (packages/access src/openfga/index.ts `openFgaAuthorizer`); this adds the log
// line, readiness and the owner fact recorded at sign-in.
import { openFgaAuthorizer, openFgaClient, openFgaFactWriter, openFgaReady } from "@unset-sh/access/openfga";
import type { AccessFacts, Authorizer } from "../../domains/access/index.ts";
import type { Secret } from "../../shared/config/index.ts";
import { int, secretFile, str, url } from "../../shared/config/index.ts";
import type { Logger } from "../../shared/log/index.ts";

/** An OpenFGA store or model id: a ULID (OpenFGA's `CreateStore` and `WriteAuthorizationModel` answer one). */
const ULID = /[0-9A-HJKMNP-TV-Z]{26}/;

export const openFgaFields = {
  /** OpenFGA's HTTP API, reachable only by backend. */
  OPENFGA_URL: url({ protocols: ["http:", "https:"] }),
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
  return {
    authorizer: {
      async may(principal, action, resource) {
        const decision = await decide.may(principal, action, resource);
        // packages/access swallows the error so no allow can come of it; the line says only that it happened.
        if (decision === "unavailable") options.log.logError(new Error("openfga: no decision"));
        return decision;
      },
      ready: () => openFgaReady(client),
    },
    facts: {
      // Owner only: whether the profile is public is the visibility rule's to record when it comes.
      recordProfileOwner: (did) => writer.record({ kind: "profile-created", did, isPublic: false }),
    },
  };
}
