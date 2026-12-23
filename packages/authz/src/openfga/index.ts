// The only folder that imports OpenFGA's SDK. It turns the
// Authorizer port into Check calls and Facts into tuples. Model: ../../model/fga.mod, tested by tests.fga.yaml.
import {
  ClientWriteRequestOnDuplicateWrites,
  ClientWriteRequestOnMissingDeletes,
  CredentialsMethod,
  OpenFgaClient,
} from "@openfga/sdk";
import { type Authorizer, type Decision, type Fact, type FactWriter, PLUGIN_OPERATIONS } from "../index.ts";
import type { Principal, Visibility } from "../index.ts";
import { loadModel, relationsOf } from "./model.ts";

export type OpenFgaSettings = {
  readonly url: string;
  readonly storeId: string;
  readonly modelId: string;
  /** The preshared key, read from a _FILE by the caller; never logged. */
  readonly key: string;
  /** The longest a call may take; past it the call fails, so a check is `unavailable`. */
  readonly timeoutMs: number;
};

/** A DID becomes an OpenFGA object id by percent-encoding `%` and `:`. */
export const encodeDid = (did: string): string => did.replaceAll("%", "%25").replaceAll(":", "%3A");

/**
 * The URL the SDK joins its paths onto. `new URL(origin).href` adds a trailing slash, and the SDK then requests
 * `//stores/...`, which OpenFGA answers 404. One slash at the end is removed; a path is left as given.
 */
export const openFgaApiUrl = (url: string): string => (url.endsWith("/") ? url.slice(0, -1) : url);

/**
 * The user a check asks about. A caller with no session is the one visitor, never `member:*`, so a grant to every
 * signed-in member (`member:*`) does not reach them (model/core.fga, `type visitor`).
 */
const user = (p: Principal): string => (p.kind === "member" ? `member:${encodeDid(p.did)}` : "visitor:anonymous");

export const openFgaClient = (s: OpenFgaSettings): OpenFgaClient =>
  new OpenFgaClient({
    apiUrl: openFgaApiUrl(s.url),
    storeId: s.storeId,
    authorizationModelId: s.modelId,
    credentials: { method: CredentialsMethod.ApiToken, config: { token: s.key } },
    // The SDK retries by default for about two seconds; a check either answers now or is `unavailable`.
    retryParams: { maxRetry: 0 },
    // Spread into every axios request, so a server that accepts and never answers fails the call.
    baseOptions: { timeout: s.timeoutMs },
  });

/**
 * True when the store answers with the model this client checks against, and it defines the types and relations of
 * the model shipped with this code (a model is immutable, so a changed model needs a new id). Never throws.
 */
export const openFgaReady = async (client: OpenFgaClient): Promise<boolean> => {
  try {
    const { authorization_model } = await client.readAuthorizationModel();
    if (authorization_model === undefined) return false;
    return relationsOf(authorization_model).join() === relationsOf(await loadModel()).join();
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

type Tuple = { readonly user: string; readonly relation: string; readonly object: string };

const profileOf = (did: string) => `profile:${encodeDid(did)}`;
const accountOf = (did: string) => `account:${encodeDid(did)}`;
const installationOf = (did: string, plugin: string) => `installation:${encodeDid(`${did}/${plugin}`)}`;

/** The tuples each level of who sees a profile stands for; disjoint, so one write can swap one level for another. */
export const visibilityTuples = (did: string, visibility: Visibility): Tuple[] => {
  const object = profileOf(did);
  switch (visibility) {
    case "public":
      return [
        { user: "member:*", relation: "public_viewer", object },
        { user: "visitor:*", relation: "public_viewer", object },
        { user: "member:*", relation: "signed_in_viewer", object },
      ];
    case "signed-in":
      return [{ user: "member:*", relation: "signed_in_viewer", object }];
    case "owner-only":
      return [];
  }
};

const LEVELS: readonly Visibility[] = ["public", "signed-in", "owner-only"];

/** What recording a fact writes, and what it deletes so that it is the only one of its kind. */
const changes = (fact: Fact): { writes: Tuple[]; deletes: Tuple[] } => {
  switch (fact.kind) {
    case "profile-owner":
      return {
        writes: [{ user: `member:${encodeDid(fact.did)}`, relation: "owner", object: profileOf(fact.did) }],
        deletes: [],
      };
    case "account-owner":
      return {
        writes: [{ user: `member:${encodeDid(fact.did)}`, relation: "owner", object: accountOf(fact.did) }],
        deletes: [],
      };
    case "plugin-installation": {
      const user = `member:${encodeDid(fact.did)}`;
      const object = installationOf(fact.did, fact.plugin);
      const held = new Set([...(fact.enabled ? ["enabled"] : []), ...fact.operations.map((op) => `granted_${op}`)]);
      const all = ["enabled", ...PLUGIN_OPERATIONS.map((op) => `granted_${op}`)];
      return {
        writes: all.filter((r) => held.has(r)).map((relation) => ({ user, relation, object })),
        deletes: all.filter((r) => !held.has(r)).map((relation) => ({ user, relation, object })),
      };
    }
    case "profile-visibility": {
      const writes = visibilityTuples(fact.did, fact.visibility);
      // Public and signed-in share the members' tuple: kept when written, and deleted once when neither is chosen.
      const key = (tuple: Tuple) => `${tuple.relation} ${tuple.user}`;
      const kept = new Set(writes.map(key));
      const deletes = new Map(
        LEVELS.filter((level) => level !== fact.visibility)
          .flatMap((level) => visibilityTuples(fact.did, level))
          .filter((tuple) => !kept.has(key(tuple)))
          .map((tuple) => [key(tuple), tuple]),
      );
      return { writes, deletes: [...deletes.values()] };
    }
  }
};

/** What retracting a fact deletes. A retracted level leaves no viewer tuple: owner only. */
const retractions = (fact: Fact): Tuple[] => {
  switch (fact.kind) {
    case "profile-visibility":
      return visibilityTuples(fact.did, fact.visibility);
    case "plugin-installation": {
      const { writes, deletes } = changes(fact);
      return [...writes, ...deletes];
    }
    default:
      return changes(fact).writes;
  }
};

// Both calls are one Write request (the SDK's default transaction mode), so
// a level is swapped for another at once or not at all. Writing what exists and deleting what is gone are no-ops.
export const openFgaFactWriter = (client: OpenFgaClient): FactWriter => ({
  async record(fact) {
    const { writes, deletes } = changes(fact);
    await client.write(
      { writes, deletes },
      {
        conflict: {
          onDuplicateWrites: ClientWriteRequestOnDuplicateWrites.Ignore,
          onMissingDeletes: ClientWriteRequestOnMissingDeletes.Ignore,
        },
      },
    );
  },
  async retract(fact) {
    const deletes = retractions(fact);
    if (deletes.length === 0) return;
    await client.write({ deletes }, { conflict: { onMissingDeletes: ClientWriteRequestOnMissingDeletes.Ignore } });
  },
});

/** Deletes every installation tuple of the member's, whichever plugins they were; for an account being erased. */
export const openFgaForgetInstallations = async (client: OpenFgaClient, did: string): Promise<void> => {
  const user = `member:${encodeDid(did)}`;
  let continuationToken: string | undefined;
  do {
    const page = await client.read({ user, object: "installation:" }, continuationToken ? { continuationToken } : {});
    const deletes = page.tuples.map(({ key }) => ({ user: key.user, relation: key.relation, object: key.object }));
    if (deletes.length > 0) {
      await client.write({ deletes }, { conflict: { onMissingDeletes: ClientWriteRequestOnMissingDeletes.Ignore } });
    }
    continuationToken = page.continuation_token || undefined;
  } while (continuationToken !== undefined);
};

/** The tuples `facts` stand for that the store lacks, and those it holds that none of them stands for. */
export const openFgaDifferences = async (
  client: OpenFgaClient,
  facts: readonly Fact[],
): Promise<{ readonly missing: readonly Tuple[]; readonly extra: readonly Tuple[] }> => {
  const nameOf = ({ user, relation, object }: Tuple) => `${object} ${relation} ${user}`;
  const missing = new Map(facts.flatMap((fact) => changes(fact).writes).map((tuple) => [nameOf(tuple), tuple]));
  const extra: Tuple[] = [];
  let continuationToken: string | undefined;
  do {
    const page = await client.read({}, { pageSize: 100, ...(continuationToken ? { continuationToken } : {}) });
    for (const { key } of page.tuples) if (!missing.delete(nameOf(key))) extra.push(key);
    continuationToken = page.continuation_token || undefined;
  } while (continuationToken !== undefined);
  return { missing: [...missing.values()], extra };
};
