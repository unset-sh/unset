// A repo in a space, through the session of the account it belongs to: the official client (repo-client.ts) with the
// methods @atproto/lex-space 0.1.3 types. The session is a member's (pds-call.ts) or a group's
// (group-host/as-group.ts). Reading a space as somebody else needs a credential: ../space-reader.ts.
import { isDeepStrictEqual } from "node:util";
import type { Client } from "@atproto/lex-client";
import { lexicons } from "@atproto/lex-space";
import { isTidString, sh } from "@unset-sh/lexicons";
import { changeTime, withinTime } from "../../../shared/change-time.ts";
import type { Did } from "../../../shared/identity/index.ts";
import { asSent, type Json, LISTED, RECORD } from "../as-sent.ts";
import { type Allowance, charge, listingAllowance, type PageQuery, pagesOf } from "../listing.ts";
import { PLUGIN_SPACE, PRIVATE_SPACE } from "../oauth/scopes.ts";
import type { PdsContext } from "./pds-call.ts";
import { isRefusal, notFound, opFailure, SpaceRulesError } from "./pds-errors.ts";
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

/** Whether `rkey` and `cid` name one version of a record, as the lexicon of `listRecords` has it. */
export const isRecordVersion = (collection: string, { rkey, cid }: Json): boolean =>
  spaces.listRecords.record.safeParse({ collection, rkey, cid }).success;

/**
 * One record of the account's repo in `space`, as the JSON the PDS sent; a refusal throws. So does an answer without the
 * record or its version: a save is checked against that version, and none at all means the record is not there.
 */
export async function readRecord(client: Client, space: string, at: RecordKey) {
  const params = { space, repo: client.assertDid, ...at } as lexicons.com.atproto.space.getRecord.$Params;
  const sent = asSent(RECORD);
  await through(client, (response) => sent.keep(response)).xrpc(spaces.getRecord, { ...UNCHECKED, params });
  const { value, cid } = sent.answer();
  if (value === undefined || !isRecordVersion(at.collection, { rkey: at.rkey, cid }))
    throw new Error("getRecord answered no record, or none of its versions");
  return { value, cid: cid as string };
}

/**
 * Writes one record over what is there; answers the CID the PDS says it has now. The method takes no swap: a caller that
 * builds on a read checks it first.
 */
export async function putRecord(
  client: Client,
  space: string,
  at: RecordKey,
  record: Readonly<Record<string, unknown>>,
): Promise<unknown> {
  const body = { space, repo: client.assertDid, ...at, record } as lexicons.com.atproto.space.putRecord.$InputBody;
  return (await client.xrpc(spaces.putRecord, { ...UNCHECKED, body })).body.cid;
}

/** Writes one record where there is none; false for a key that is taken, which keeps what is there. */
export async function createRecord(
  client: Client,
  space: string,
  at: RecordKey,
  record: Readonly<Record<string, unknown>>,
): Promise<boolean> {
  const body = { space, repo: client.assertDid, ...at, record } as lexicons.com.atproto.space.createRecord.$InputBody;
  try {
    await client.xrpc(spaces.createRecord, { ...UNCHECKED, body });
    return true;
  } catch (error) {
    // In the method's lexicon; @atproto/pds 0.6.0 answers it with 400 (actor-store/space/transactor.js).
    if (!isRefusal(error, { names: ["RecordAlreadyExists"], statuses: [400, 409] })) throw error;
  }
  return false;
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

/**
 * Deletes everything the account wrote in `space`, at once. It asks for no more than `delete` on the collections there,
 * and reads nothing. It is the account's own PDS that does it, whoever the space belongs to: @atproto/pds 0.6.0
 * dist/api/com/atproto/space/clearRecords.js tells the owner's server afterwards, and answers only then. A server that
 * keeps silent holds that answer for ten seconds, longer than we wait, so it is asked again: with nothing left to delete
 * it tells nobody.
 */
export async function clearRecords(client: Client, space: string): Promise<void> {
  const body = { space, repo: client.assertDid } as lexicons.com.atproto.space.clearRecords.$InputBody;
  const clear = () => client.xrpc(spaces.clearRecords, { ...UNCHECKED, body });
  await clear().catch((error: unknown) => {
    if (opFailure(error).kind !== "unanswered") throw error;
    return clear();
  });
}

/** One batch, landed whole or not at all; answers what the PDS says of each write. It takes no swap (space-fence.ts). */
export async function applyWrites(client: Client, space: string, writes: readonly object[]): Promise<unknown> {
  const body = { space, repo: client.assertDid, writes } as lexicons.com.atproto.space.applyWrites.$InputBody;
  const answer = await client.xrpc(spaces.applyWrites, { ...UNCHECKED, body });
  return answer.body.results;
}

/** The revision of the account's repo in `space`, or undefined when the PDS says it has none there. */
export async function latestRev(client: Client, space: string): Promise<string | undefined> {
  const params = { space, repo: client.assertDid } as lexicons.com.atproto.space.getLatestCommit.$Params;
  try {
    const { body } = await client.xrpc(spaces.getLatestCommit, { ...UNCHECKED, params });
    const rev: unknown = (body as { readonly commit?: { readonly rev?: unknown } }).commit?.rev;
    if (!isTidString(rev)) throw new Error("getLatestCommit answered no revision");
    return rev;
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

/** The bytes of a file a record of the account names, or null when the PDS says it has no such file. */
export async function readFile(client: Client, space: string, cid: string): Promise<Uint8Array | null> {
  const params = { space, repo: client.assertDid, cid } as lexicons.com.atproto.space.getBlob.$Params;
  const answer = await client.xrpcSafe(spaces.getBlob, { params });
  if (answer.success) return answer.body;
  if (isRefusal(answer, notFound("BlobNotFound"))) return null;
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
  field: "records" | "members" | "spaces",
  names: (entry: Json) => boolean,
  ask: (client: Client, page: PageQuery) => Promise<unknown>,
  left: Allowance = listingAllowance(),
  clearEnd = false,
) {
  return pagesOf(
    async (page) => {
      const sent = asSent(LISTED);
      await ask(
        through(client, async (response) => sent.keep(await charge(response, left))),
        page,
      );
      const { [field]: entries, cursor } = sent.answer();
      return { entries, cursor };
    },
    names,
    left,
    clearEnd,
  );
}

/**
 * Every page of the account's records in `space`, of `collection` or of every one there; with `excludeValues`, of their
 * keys and versions.
 */
export const spaceRecords = (
  client: Client,
  space: string,
  collection: string | undefined,
  left?: Allowance,
  excludeValues = false,
  clearEnd = false,
) =>
  pages(
    client,
    "records",
    (entry) => isRecordVersion(collection ?? String(entry.collection), entry),
    (reading, page) => {
      const of = collection === undefined ? {} : { collection };
      const query = { space, repo: client.assertDid, ...of, excludeValues, ...page };
      const params = query as lexicons.com.atproto.space.listRecords.$Params;
      return reading.xrpc(spaces.listRecords, { ...UNCHECKED, params });
    },
    left,
    clearEnd,
  );

/** Every page of a member space's list; `clearEnd` as for `pagesOf`. */
export const spaceMembers = (client: Client, space: string, left?: Allowance, clearEnd = false) =>
  pages(
    client,
    "members",
    // All three: read as "may not", a member who may would be missing from who is let in.
    ({ did, read, write }) => memberspace.defs.member.safeParse({ did, read, write }).success,
    (reading, page) => {
      const params = { space, ...page } as lexicons.com.atproto.memberspace.listMembers.$Params;
      return reading.xrpc(memberspace.listMembers, { ...UNCHECKED, params });
    },
    left,
    clearEnd,
  );

/** Every page of `collection` in the member's public repo; `clearEnd` as for `pagesOf`. */
export async function* publicRecords(client: Client, collection: string, left?: Allowance, clearEnd = false) {
  const nsid = collection as Parameters<Client["listRecords"]>[0];
  const ask = (reading: Client, page: PageQuery) => reading.listRecords(nsid, { ...UNCHECKED, ...page });
  const from = `at://${client.assertDid}/${collection}/`;
  const keyOf = (uri: unknown) =>
    typeof uri === "string" && uri.startsWith(from) ? uri.slice(from.length) : undefined;
  const names = ({ uri, cid }: Json) => isRecordVersion(collection, { rkey: keyOf(uri), cid });
  for await (const page of pages(client, "records", names, ask, left, clearEnd)) {
    yield page.map(({ uri, cid, value }) => ({ rkey: keyOf(uri) as string, cid: cid as string, value }));
  }
}

/**
 * Every key of `collection`. It throws where the list does not say that it ended: only space-fence.ts asks, and a fence
 * record that is not named is one a late batch still passes.
 */
export async function recordKeys(client: Client, space: string, collection: string): Promise<string[]> {
  const keys: string[] = [];
  for await (const page of spaceRecords(client, space, collection, undefined, true, true))
    keys.push(...page.map(({ rkey }) => rkey as string));
  return keys;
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

/** Only the account and the apps it allows. */
export const PERSONAL = { $type: "com.atproto.personalspace.policy" } as const;

/** The spaces a member has one of each. Plugins' (PLUGIN_SPACE) are one for each plugin: plugin-spaces.ts. */
export const SPACE_POLICIES = {
  [PRIVATE_SPACE]: PERSONAL,
  // Anyone signed in may leave a request or a notice; only the member reads them.
  "sh.unset.space.inbox": { $type: "com.atproto.memberspace.policy", publicWrite: true },
  "sh.unset.space.followers": { $type: "com.atproto.memberspace.policy" },
  "sh.unset.space.friends": { $type: "com.atproto.memberspace.policy" },
  "sh.unset.space.chosen": { $type: "com.atproto.memberspace.policy" },
} as const;
export type SpaceType = keyof typeof SPACE_POLICIES;
export type ListedSpaceType = SpaceType | typeof PLUGIN_SPACE;

/** Whom unset lets into a space of `type`. */
const policyOf = (type: ListedSpaceType) => (type === PLUGIN_SPACE ? PERSONAL : SPACE_POLICIES[type]);

/** Makes a space of the account's own; its address, as the PDS answers it. A policy may be the group host's own type. */
export async function createSpace(
  client: Client,
  made: { readonly spaceType: string; readonly skey?: string; readonly policy: { readonly $type: string } },
): Promise<unknown> {
  const body = made as unknown as lexicons.com.atproto.space.createSpace.$InputBody;
  const answer = await client.xrpc(spaces.createSpace, { ...UNCHECKED, body });
  return answer.body.space;
}

const isSpaceOf = (did: Did, type: ListedSpaceType, space: unknown): space is SpaceAddress => {
  const at = `at:space/${did}/${type}/`;
  return typeof space === "string" && space.startsWith(at) && space.length > at.length;
};

/**
 * Each page of the member's spaces of `type`. An OAuth grant lists only the spaces it names, so the query names the type
 * and the authority (an unfiltered listing needs a wildcard). One without a usable address throws: taken for "none", it
 * would have a second one made.
 */
const spacePages = (client: Client, did: Did, type: ListedSpaceType, clearEnd = false) =>
  pages(
    client,
    "spaces",
    ({ space }) => isSpaceOf(did, type, space),
    (reading, page) => {
      const params = { spaceType: type, spaceDid: did, ...page } as lexicons.com.atproto.space.listSpaces.$Params;
      return reading.xrpc(spaces.listSpaces, { ...UNCHECKED, params });
    },
    listingAllowance(),
    clearEnd,
  );

/**
 * The member's space of `type`, or undefined when no page of their spaces names one. Unset keys its own `self`. Another
 * app may have made a second one, which a PDS can list first: taken for the member's, it would hide their blocks and
 * private cards. So one keyed otherwise is used only where there is no `self`.
 */
export async function findSpace(
  client: Client,
  did: Did,
  type: SpaceType = PRIVATE_SPACE,
): Promise<string | undefined> {
  let other: string | undefined;
  for await (const page of spacePages(client, did, type))
    for (const { space } of page as { readonly space: string }[]) {
      if (space === `at:space/${did}/${type}/self`) return space;
      other ??= space;
    }
  return other;
}

/** Which of `all` the member's spaces of `type` unset uses, as `findSpace` says. */
export const usedOf = (did: Did, type: SpaceType, all: readonly string[]): string | undefined =>
  all.find((space) => space === `at:space/${did}/${type}/self`) ?? all[0];

/**
 * Every space of `type` the member has. Unset makes one of each; another app with the grant may have made more. It throws
 * where they cannot be listed whole or the list does not say that it ended, as a deletion or an export is whole by what
 * is not listed; `found` then holds those named until then.
 */
export async function allSpaces(
  client: Client,
  did: Did,
  type: ListedSpaceType,
  found: string[] = [],
): Promise<string[]> {
  for await (const page of spacePages(client, did, type, true)) found.push(...page.map(({ space }) => space as string));
  return found;
}

type Rules = Json & { readonly $type?: unknown };

/** What a member space's policy says when it says nothing (@atproto/pds 0.6.0 dist/space-policy/policy.js). */
const UNSAID = { publicRead: false, publicWrite: false, publishPolicy: false, publishMembers: false } as const;

/**
 * What `rules` let others do that unset's for a space of `type` do not: `read` what is in it or who is on its list, or
 * something `else`. A field that is not known here counts for nothing: what cannot safely be ignored comes as a policy of
 * another type (policy.js, `normalizePolicy`), and one of those may let in anyone. The owner alone is never too many.
 */
function widerThanOurs(type: ListedSpaceType, rules: Rules): "read" | "else" | undefined {
  const ours: Rules = { ...UNSAID, ...policyOf(type) };
  if (rules.$type === PERSONAL.$type) return undefined;
  if (rules.$type !== ours.$type || rules.publicRead === true || rules.publishMembers === true) return "read";
  return rules.publishPolicy === true || (rules.publicWrite === true && ours.publicWrite !== true) ? "else" : undefined;
}

/**
 * Whether `rules` keep out people or apps that a space of `type` is for: the owner alone in a space with a list, an inbox
 * nobody may write to, or a list of apps, which unset is never on, as it does not prove to a space host which app it is
 * (authorizeCredential in @atproto/pds 0.6.0 dist/space-policy/manager.js). Unset leaves such rules as they are.
 */
export function narrowerThanOurs(type: ListedSpaceType, rules: Rules): boolean {
  const ours: Rules = policyOf(type);
  if (ours.$type === PERSONAL.$type) return false;
  return (
    rules.$type === PERSONAL.$type ||
    (rules.$type === ours.$type &&
      (rules.allowedApps !== undefined || (ours.publicWrite === true && rules.publicWrite !== true)))
  );
}

/** Who may read, write and see the list of `space`, as its host says now. */
async function rulesOf(client: Client, space: string): Promise<Rules> {
  const params = { space } as lexicons.com.atproto.space.getSpace.$Params;
  const { body } = await client.xrpc(spaces.getSpace, { ...UNCHECKED, params });
  const policy = (body as { readonly policy?: unknown }).policy;
  if (typeof policy !== "object" || policy === null) throw new Error("getSpace answered no policy");
  return policy as Rules;
}

/**
 * Takes back what `found` lets others do, and keeps whom it keeps out: an update replaces the policy whole, and one of the
 * same type leaves the list of people as it is. Whether that is so then, as the host says when asked again.
 */
async function narrow(client: Client, space: string, type: ListedSpaceType, found: Rules): Promise<boolean> {
  const ours: Rules = policyOf(type);
  const kept =
    found.$type !== ours.$type || ours.$type === PERSONAL.$type
      ? {}
      : {
          ...(found.allowedApps === undefined ? {} : { allowedApps: found.allowedApps }),
          ...(ours.publicWrite === true ? { publicWrite: found.publicWrite === true } : {}),
        };
  // The member was told since `found` was read. What another app set meanwhile is not written over: it is looked at anew
  // with the next write. shortcut: one that comes between this look and the update is, as an update takes no condition
  // (com.atproto.space.updateSpace, @atproto/pds 0.6.0); upgrade when the space API has one.
  const now = await rulesOf(client, space);
  if (!isDeepStrictEqual(now, found)) return widerThanOurs(type, now) === undefined;
  const body = { space, policy: { ...ours, ...kept } } as unknown as lexicons.com.atproto.space.updateSpace.$InputBody;
  try {
    await client.xrpc(spaces.updateSpace, { ...UNCHECKED, body });
  } catch (error) {
    const { kind } = opFailure(error);
    if (kind === "scope_missing" || kind === "rejected") return false;
    throw error;
  }
  return widerThanOurs(type, await rulesOf(client, space)) === undefined;
}

/**
 * `space`, which unset did not just make, once it lets in nobody that unset's rules for `type` do not; otherwise this
 * throws, and nothing may be written there. Another app the member let make or change their spaces may have given it
 * others, at any time, so it is asked before each write. shortcut: a change between this and the write is not seen until
 * the next one, as no write takes the rules it was sent under; upgrade when the space API has such a condition.
 */
export async function underOurRules(client: Client, space: string, type: ListedSpaceType): Promise<string> {
  await rulesKept(client, space, type);
  return space;
}

/** The rules of `space`, once `underOurRules` has nothing against them. */
export async function rulesKept(client: Client, space: string, type: ListedSpaceType): Promise<Rules> {
  const rules = await rulesOf(client, space);
  const wider = widerThanOurs(type, rules);
  if (wider === undefined) return rules;
  throw new SpaceRulesError({
    spaceType: type,
    open: wider === "read",
    correct: () => narrow(client, space, type, rules),
  });
}

/**
 * Throws when one of `others`, spaces of `type` that unset does not use, can be read by others and holds something of the
 * member's, so that they are told. Whose it is nobody can say, so it is never changed.
 */
export async function othersClosed(client: Client, others: readonly string[], type: ListedSpaceType): Promise<void> {
  for (const space of others)
    if (widerThanOurs(type, await rulesOf(client, space)) === "read" && (await holdsAnything(client, space)))
      throw new SpaceRulesError({ spaceType: type, open: true, correct: () => Promise.resolve(false) });
}

/** Whether the member has a record in `space`, one that only orders writes (space-fence.ts) aside. */
async function holdsAnything(client: Client, space: string): Promise<boolean> {
  try {
    for await (const page of spaceRecords(client, space, undefined, listingAllowance(), true))
      if (page.some(({ collection }) => collection !== sh.unset.fence.$type)) return true;
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
  return false;
}

/**
 * The member's space of `type`, made when they have none, and under unset's rules (`underOurRules`). A private space from
 * before it was keyed `self` has a key of its own and is used as it is.
 */
export async function ensureSpace(client: Client, did: Did, type: SpaceType = PRIVATE_SPACE): Promise<string> {
  const found = await findSpace(client, did, type);
  if (found !== undefined) return underOurRules(client, found, type);
  try {
    const space = await createSpace(client, { spaceType: type, skey: "self", policy: SPACE_POLICIES[type] });
    if (!isSpaceOf(did, type, space)) throw new Error("createSpace answered no space of its own");
    return space;
  } catch (error) {
    // Another first write made it since the look above.
    const made = isRefusal(error, ALREADY_THERE) ? await findSpace(client, did, type) : undefined;
    if (made === undefined) throw error;
    return underOurRules(client, made, type);
  }
}

/** @atproto/pds 0.6.0 answers 400; the other is what HTTP has for the same thing. */
export const ALREADY_THERE = { names: ["SpaceAlreadyExists"], statuses: [400, 409] };

/** The time of calls that belong together, which end with the read or change they are part of. */
export function context(ms = 15_000): PdsContext {
  const deadlineAt = Math.min(performance.now() + ms, changeTime()?.deadlineAt ?? Infinity);
  return { memo: new Map(), deadline: withinTime(ms), deadlineAt };
}

export const isNotFound = (error: unknown): boolean =>
  isRefusal(error, notFound("RecordNotFound")) || isRefusal(error, notFound("RepoNotFound"));

/** One record of the member's own repo in their space, or null when it, or the space, is not there. */
export const getRecord = async (
  client: Client,
  did: Did,
  collection: string,
  rkey: string,
  type: SpaceType = PRIVATE_SPACE,
) => recordIn(client, await findSpace(client, did, type), { collection, rkey });

/** One record of the account's repo in `space`, or null when it, or the space, is not there. */
export async function recordIn(client: Client, space: string | undefined, at: RecordKey) {
  if (space === undefined) return null;
  try {
    return await readRecord(client, space, at);
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}
