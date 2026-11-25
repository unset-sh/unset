// The only folder that imports OpenFGA's SDK (@openfga/sdk 0.9.8, github.com/openfga/js-sdk). It turns the
// Authorizer port into Check calls and Facts into tuples. Model: ../../model/fga.mod, tested by tests.fga.yaml.
import {
  ClientWriteRequestOnDuplicateWrites,
  ClientWriteRequestOnMissingDeletes,
  CredentialsMethod,
  OpenFgaClient,
} from "@openfga/sdk";
import type { Authorizer, Decision, Fact, FactWriter, Principal } from "../index.ts";

export type OpenFgaSettings = {
  readonly url: string;
  readonly storeId: string;
  readonly modelId: string;
  /** The preshared key, read from a _FILE by the caller; never logged. */
  readonly key: string;
  /** The longest a call may take; past it the call fails, so a check is `unavailable`. */
  readonly timeoutMs: number;
};

/** A DID becomes an OpenFGA object id by percent-encoding `%` and `:` (agent-kit notes/openfga-authorization). */
export const encodeDid = (did: string): string => did.replaceAll("%", "%25").replaceAll(":", "%3A");

const user = (p: Principal): string => (p.kind === "member" ? `member:${encodeDid(p.did)}` : "member:*");

export const openFgaClient = (s: OpenFgaSettings): OpenFgaClient =>
  new OpenFgaClient({
    apiUrl: s.url,
    storeId: s.storeId,
    authorizationModelId: s.modelId,
    credentials: { method: CredentialsMethod.ApiToken, config: { token: s.key } },
    // The SDK retries by default for about two seconds; a check either answers now or is `unavailable`.
    retryParams: { maxRetry: 0 },
    // Spread into every axios request (@openfga/sdk 0.9.8 dist/api.js `RequestBuilder(request, {
    // ...configuration.baseOptions, ...options })`), so a server that accepts and never answers fails the call.
    baseOptions: { timeout: s.timeoutMs },
  });

/** True when the store answers with the model this client checks against now. Never throws. */
export const openFgaReady = async (client: OpenFgaClient): Promise<boolean> => {
  try {
    const { authorization_model } = await client.readAuthorizationModel();
    return authorization_model !== undefined;
  } catch {
    return false;
  }
};

export const openFgaAuthorizer = (client: OpenFgaClient): Authorizer => ({
  async may(principal, action, resource): Promise<Decision> {
    try {
      const { allowed } = await client.check({
        user: user(principal),
        relation: `can_${action}`,
        object: `${resource.kind}:${encodeDid(resource.id)}`,
      });
      return allowed === true ? "allow" : "deny";
    } catch {
      return "unavailable";
    }
  },
});

const tuples = (fact: Fact) => {
  const object = `profile:${encodeDid(fact.did)}`;
  const owner = { user: `member:${encodeDid(fact.did)}`, relation: "owner", object };
  return fact.isPublic ? [owner, { user: "member:*", relation: "public_viewer", object }] : [owner];
};

export const openFgaFactWriter = (client: OpenFgaClient): FactWriter => ({
  async record(fact) {
    await client.write(
      { writes: tuples(fact) },
      { conflict: { onDuplicateWrites: ClientWriteRequestOnDuplicateWrites.Ignore } },
    );
  },
  async retract(fact) {
    await client.write(
      { deletes: tuples(fact) },
      { conflict: { onMissingDeletes: ClientWriteRequestOnMissingDeletes.Ignore } },
    );
  },
});
