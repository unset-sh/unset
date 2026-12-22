import type { Agent } from "@atproto/api";
import type { Did } from "../../../domains/identity/index.ts";
import { type Allowance, pagesOf } from "../listing.ts";
import { PRIVATE_SPACE } from "../oauth/scopes.ts";
import type { PdsContext } from "./pds-call.ts";

export { getRecord };

export type Json = Record<string, unknown>;

type Call = { readonly query: Json } | { readonly body: Json };

/** One XRPC call through the agent's session. A refusal throws with `status`, `error` and `headers`, as XRPCError does. */
export async function xrpc(agent: Pick<Agent, "fetchHandler">, nsid: string, input: Call): Promise<Json> {
  return parsed(await xrpcText(agent, nsid, input));
}

function parsed(text: string): Json {
  try {
    return JSON.parse(text) as Json;
  } catch {
    return {};
  }
}

/** `xrpc` with the answer unparsed, for a caller that bounds what it parses (../listing.ts). */
export async function xrpcText(agent: Pick<Agent, "fetchHandler">, nsid: string, input: Call): Promise<string> {
  const path =
    "query" in input
      ? `/xrpc/${nsid}?${new URLSearchParams(Object.entries(input.query).map(([k, v]): [string, string] => [k, String(v)])).toString()}`
      : `/xrpc/${nsid}`;
  const response = await agent.fetchHandler(
    path,
    "query" in input
      ? { method: "GET" }
      : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input.body) },
  );
  const text = await response.text();
  if (response.ok) return text;
  const json = parsed(text);
  const error = typeof json.error === "string" ? json.error : "";
  throw Object.assign(new Error(typeof json.message === "string" ? json.message : nsid), {
    name: error === "" ? "Error" : error,
    error,
    status: response.status,
    headers: response.headers,
  });
}

/** Every page of a listing the member's PDS answers, 100 entries at a time (../listing.ts). */
export const listed = (
  agent: Pick<Agent, "fetchHandler">,
  nsid: string,
  field: "members" | "records",
  query: Json,
  left?: Allowance,
) => pagesOf(field, (cursor) => xrpcText(agent, nsid, { query: { ...query, limit: 100, ...cursor } }), left);

/** Every page of `collection` in the member's public repo; a record without its address or CID fails the listing. */
export async function* publicRecords(
  agent: Pick<Agent, "fetchHandler">,
  did: Did,
  collection: string,
  left?: Allowance,
) {
  const query = { repo: did, collection };
  for await (const page of listed(agent, "com.atproto.repo.listRecords", "records", query, left)) {
    yield page.map(({ uri, cid, value }) => {
      if (typeof uri !== "string" || typeof cid !== "string") throw new Error("A listed record has no address");
      return { rkey: uri.slice(uri.lastIndexOf("/") + 1), cid, value };
    });
  }
}

export const SPACE_POLICIES = {
  [PRIVATE_SPACE]: { $type: "com.atproto.personalspace.policy" },
  // Anyone signed in may leave a request or a notice; only the member reads them.
  "sh.unset.space.inbox": { $type: "com.atproto.memberspace.policy", publicWrite: true },
  "sh.unset.space.followers": { $type: "com.atproto.memberspace.policy" },
  "sh.unset.space.friends": { $type: "com.atproto.memberspace.policy" },
  "sh.unset.space.chosen": { $type: "com.atproto.memberspace.policy" },
} as const;
export type SpaceType = keyof typeof SPACE_POLICIES;

/**
 * The member's space of `type`, or undefined when they have none yet. An OAuth grant lists only the spaces it names, so
 * the query names the type and the authority (an unfiltered listing needs a wildcard).
 */
export async function findSpace(agent: Agent, did: Did, type: SpaceType = PRIVATE_SPACE): Promise<string | undefined> {
  const listed = await xrpc(agent, "com.atproto.space.listSpaces", {
    query: { spaceType: type, spaceDid: did },
  });
  const spaces = Array.isArray(listed.spaces) ? (listed.spaces as { space?: unknown }[]) : [];
  const found = spaces.map((entry) => entry.space).find((space) => typeof space === "string");
  return typeof found === "string" ? found : undefined;
}

export async function ensureSpace(agent: Agent, did: Did, type: SpaceType = PRIVATE_SPACE): Promise<string> {
  const found = await findSpace(agent, did, type);
  if (found !== undefined) return found;
  const created = await xrpc(agent, "com.atproto.space.createSpace", {
    body: {
      spaceType: type,
      ...(type === PRIVATE_SPACE ? {} : { skey: "self" }),
      policy: SPACE_POLICIES[type],
    },
  });
  if (typeof created.space !== "string") throw new Error("createSpace answered no space");
  return created.space;
}

export function context(ms = 15_000): PdsContext {
  return { memo: new Map(), deadline: AbortSignal.timeout(ms), deadlineAt: performance.now() + ms };
}

export const isNotFound = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  ["RecordNotFound", "RepoNotFound"].includes(String((error as Json).error));

/** One record of the member's own repo in their space, or null when it, or the space, is not there. */
async function getRecord(agent: Agent, did: Did, collection: string, rkey: string, type: SpaceType = PRIVATE_SPACE) {
  const space = await findSpace(agent, did, type);
  if (space === undefined) return null;
  try {
    const data = await xrpc(agent, "com.atproto.space.getRecord", { query: { space, repo: did, collection, rkey } });
    return { value: data.value, cid: typeof data.cid === "string" ? data.cid : null };
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}
