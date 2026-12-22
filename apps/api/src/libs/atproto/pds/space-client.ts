// A repo in a space, through the session of the account it belongs to: the official client (repo-client.ts) with the
// methods @atproto/lex-space 0.1.3 types. The session is a member's (pds-call.ts) or a group's
// (group-host/as-group.ts). Reading a space as somebody else needs a credential: ../space-reader.ts.
import type { Client } from "@atproto/lex-client";
import { lexicons } from "@atproto/lex-space";
import type { Did } from "../../../shared/identity/index.ts";
import { asSent, type Json, LISTED, RECORD } from "../as-sent.ts";
import { type Allowance, charge, listingAllowance, type PageQuery, pagesOf } from "../listing.ts";
import { PRIVATE_SPACE } from "../oauth/scopes.ts";
import type { PdsContext } from "./pds-call.ts";
import { isRefusal, notFound } from "./pds-errors.ts";
import { memberClient } from "./repo-client.ts";

export type { Json };

const { memberspace, space: spaces } = lexicons.com.atproto;

/**
 * Answers are read field by field below: checked against its lexicon as a whole, one malformed entry would lose the
 * page it is on, and a write that landed would read as failed.
 */
export const UNCHECKED = { validateResponse: false } as const;

type RecordKey = { readonly collection: string; readonly rkey: string };
type SpaceAddress = lexicons.com.atproto.space.getRecord.$Params["space"];

/** One record of the account's repo in `space`, as the JSON the PDS sent; a refusal throws. */
export async function readRecord(client: Client, space: string, at: RecordKey) {
  const params = { space, repo: client.assertDid, ...at } as lexicons.com.atproto.space.getRecord.$Params;
  const sent = asSent(RECORD);
  await through(client, (response) => sent.keep(response)).xrpc(spaces.getRecord, { ...UNCHECKED, params });
  const { value, cid } = sent.answer();
  return { value, cid: typeof cid === "string" ? cid : null };
}

/** Writes one record over what is there; answers what the PDS says its version is. The method takes no swap: a caller that builds on a read checks it first. */
export async function putRecord(
  client: Client,
  space: string,
  at: RecordKey,
  record: Readonly<Record<string, unknown>>,
): Promise<unknown> {
  const body = { space, repo: client.assertDid, ...at, record } as lexicons.com.atproto.space.putRecord.$InputBody;
  return (await client.xrpc(spaces.putRecord, { ...UNCHECKED, body })).body.cid;
}

/** Deletes one record; one that is not there is deleted already. */
export async function deleteRecord(client: Client, space: string, at: RecordKey): Promise<void> {
  const body = { space, repo: client.assertDid, ...at } as lexicons.com.atproto.space.deleteRecord.$InputBody;
  try {
    await client.xrpc(spaces.deleteRecord, { ...UNCHECKED, body });
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
}

/** One batch, landed whole or not at all; answers what the PDS says of each write. It takes no swap (space-fence.ts). */
export async function applyWrites(client: Client, space: string, writes: readonly object[]): Promise<unknown> {
  const body = { space, repo: client.assertDid, writes } as lexicons.com.atproto.space.applyWrites.$InputBody;
  const answer = await client.xrpc(spaces.applyWrites, { ...UNCHECKED, body });
  return answer.body.results;
}

/** The revision of the account's repo in `space`, or undefined when it has none there. */
export async function latestRev(client: Client, space: string): Promise<string | undefined> {
  const params = { space, repo: client.assertDid } as lexicons.com.atproto.space.getLatestCommit.$Params;
  try {
    const { body } = await client.xrpc(spaces.getLatestCommit, { ...UNCHECKED, params });
    const rev: unknown = (body as { readonly commit?: { readonly rev?: unknown } }).commit?.rev;
    return typeof rev === "string" ? rev : undefined;
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

/** The bytes of a file a record of the account names, or null when the PDS refuses it. */
export async function readFile(client: Client, space: string, cid: string): Promise<Uint8Array | null> {
  const params = { space, repo: client.assertDid, cid } as lexicons.com.atproto.space.getBlob.$Params;
  const answer = await client.xrpcSafe(spaces.getBlob, { params });
  if (answer.success) return answer.body;
  if ("status" in answer) return null;
  throw answer;
}

/** `client` with every answer passed through `each` before the client parses it. */
const through = (client: Client, each: (response: Response) => Promise<Response>): Client =>
  memberClient(
    { fetchHandler: async (path, init) => each(await client.agent.fetchHandler(path, init)) },
    client.assertDid as string as Did,
  );

/** The pages of `field` that `ask` lists, each taken from `left` before it is parsed, its records as the PDS sent them. */
function pages(
  client: Client,
  field: "records" | "members",
  ask: (client: Client, page: PageQuery) => Promise<unknown>,
  left: Allowance = listingAllowance(),
) {
  return pagesOf(async (page) => {
    const sent = asSent(LISTED);
    await ask(
      through(client, async (response) => sent.keep(await charge(response, left))),
      page,
    );
    const { [field]: entries, cursor } = sent.answer();
    return { entries, cursor };
  }, left);
}

/** Every page of the account's records of `collection` in `space`. */
export const spaceRecords = (client: Client, space: string, collection: string, left?: Allowance) =>
  pages(
    client,
    "records",
    (reading, page) => {
      const query = { space, repo: client.assertDid, collection, excludeValues: false, ...page };
      const params = query as lexicons.com.atproto.space.listRecords.$Params;
      return reading.xrpc(spaces.listRecords, { ...UNCHECKED, params });
    },
    left,
  );

/** Every page of a member space's list. */
export const spaceMembers = (client: Client, space: string, left?: Allowance) =>
  pages(
    client,
    "members",
    (reading, page) => {
      const params = { space, ...page } as lexicons.com.atproto.memberspace.listMembers.$Params;
      return reading.xrpc(memberspace.listMembers, { ...UNCHECKED, params });
    },
    left,
  );

/** Every page of `collection` in the member's public repo; a record without its address or CID fails the listing. */
export async function* publicRecords(client: Client, collection: string, left?: Allowance) {
  const nsid = collection as Parameters<Client["listRecords"]>[0];
  const ask = (reading: Client, page: PageQuery) => reading.listRecords(nsid, { ...UNCHECKED, ...page });
  for await (const page of pages(client, "records", ask, left)) {
    yield page.map(({ uri, cid, value }) => {
      if (typeof uri !== "string" || typeof cid !== "string") throw new Error("A listed record has no address");
      return { rkey: uri.slice(uri.lastIndexOf("/") + 1), cid, value };
    });
  }
}

/** The keys on the first page of `collection`, which is all of a collection that never holds more than a few. */
export async function recordKeys(client: Client, space: string, collection: string): Promise<string[]> {
  const query = { space, repo: client.assertDid, collection, limit: 100, excludeValues: true };
  const params = query as lexicons.com.atproto.space.listRecords.$Params;
  const { body } = await client.xrpc(spaces.listRecords, { ...UNCHECKED, params });
  const records: unknown = body.records;
  return Array.isArray(records) ? (records as Json[]).map(({ rkey }) => String(rkey)) : [];
}

export async function putMembers(
  client: Client,
  space: string,
  members: readonly { readonly did: string; readonly read: boolean; readonly write: boolean }[],
): Promise<void> {
  const body = { space, members } as lexicons.com.atproto.memberspace.putMembers.$InputBody;
  await client.xrpc(memberspace.putMembers, { ...UNCHECKED, body });
}

export async function removeMembers(client: Client, space: string, dids: readonly string[]): Promise<void> {
  const body = { space, dids } as lexicons.com.atproto.memberspace.removeMembers.$InputBody;
  await client.xrpc(memberspace.removeMembers, { ...UNCHECKED, body });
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

/** Makes a space of the account's own; its address, as the PDS answers it. A policy may be the group host's own type. */
export async function createSpace(
  client: Client,
  made: { readonly spaceType: string; readonly skey?: string; readonly policy: { readonly $type: string } },
): Promise<unknown> {
  const body = made as unknown as lexicons.com.atproto.space.createSpace.$InputBody;
  const answer = await client.xrpc(spaces.createSpace, { ...UNCHECKED, body });
  return answer.body.space;
}

/** Replaces the policy of a space of the account's own. */
export async function updateSpace(client: Client, space: string, policy: { readonly $type: string }): Promise<void> {
  const body = { space, policy } as unknown as lexicons.com.atproto.space.updateSpace.$InputBody;
  await client.xrpc(spaces.updateSpace, { ...UNCHECKED, body });
}

/**
 * The member's space of `type`, or undefined when they have none yet. An OAuth grant lists only the spaces it names, so
 * the query names the type and the authority (an unfiltered listing needs a wildcard).
 */
export async function findSpace(
  client: Client,
  did: Did,
  type: SpaceType = PRIVATE_SPACE,
): Promise<string | undefined> {
  const params = { spaceType: type, spaceDid: did, limit: 50 } as lexicons.com.atproto.space.listSpaces.$Params;
  const answer = await client.xrpc(spaces.listSpaces, { ...UNCHECKED, params });
  const entries: unknown = answer.body.spaces;
  const at = `at:space/${did}/${type}/`;
  const usable = (space: unknown): space is SpaceAddress =>
    typeof space === "string" && space.startsWith(at) && space.length > at.length;
  // Taken for "none", an answer that names no usable space would have a second one made.
  if (!Array.isArray(entries)) throw new Error("listSpaces answered no list");
  const found = (entries as ({ space?: unknown } | null)[]).map((entry) => entry?.space);
  if (!found.every(usable)) throw new Error("listSpaces answered a space without a usable address");
  return found[0];
}

/**
 * The member's space of `type`, made when they have none. A private space from before it was keyed `self` has a key of
 * its own and is used as it is.
 */
export async function ensureSpace(client: Client, did: Did, type: SpaceType = PRIVATE_SPACE): Promise<string> {
  const found = await findSpace(client, did, type);
  if (found !== undefined) return found;
  try {
    const space = await createSpace(client, { spaceType: type, skey: "self", policy: SPACE_POLICIES[type] });
    if (typeof space !== "string") throw new Error("createSpace answered no space");
    return space;
  } catch (error) {
    // Another first write made it since the look above.
    const made = isRefusal(error, ALREADY_THERE) ? await findSpace(client, did, type) : undefined;
    if (made === undefined) throw error;
    return made;
  }
}

/** @atproto/pds 0.6.0 answers 400; the other is what HTTP has for the same thing. */
const ALREADY_THERE = { names: ["SpaceAlreadyExists"], statuses: [400, 409] };

export function context(ms = 15_000): PdsContext {
  return { memo: new Map(), deadline: AbortSignal.timeout(ms), deadlineAt: performance.now() + ms };
}

export const isNotFound = (error: unknown): boolean =>
  isRefusal(error, notFound("RecordNotFound")) || isRefusal(error, notFound("RepoNotFound"));

/** One record of the member's own repo in their space, or null when it, or the space, is not there. */
export async function getRecord(
  client: Client,
  did: Did,
  collection: string,
  rkey: string,
  type: SpaceType = PRIVATE_SPACE,
) {
  const space = await findSpace(client, did, type);
  if (space === undefined) return null;
  try {
    return await readRecord(client, space, { collection, rkey });
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}
