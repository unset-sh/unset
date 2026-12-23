// What one view of a page (shared/one-view.ts) asks members' servers once instead of for each read: a member's session,
// restored, with one turn of its lock (oauth/view-session.ts), and the address of their private space. No record, no credential a space host gave and no decision is kept,
// so who may see what is read anew by every view, and each read in it. Writes take nothing from here.
import type { Client } from "@atproto/lex-client";
import type { Did } from "../../../shared/identity/index.ts";
import { viewMemo } from "../../../shared/one-view.ts";
import type { PdsContext, PdsResult } from "./pds-call.ts";
import type { PdsCall, PdsOperation, PdsRead } from "./repo-record.ts";
import { context, findSpace } from "./space-client.ts";

/** How every call here is made: it may go out twice, and nothing in it may write. */
const READS = { idempotent: true, readsOnly: true } as const;

/** Why a view has no session of a member's; undefined once it has one. */
type NoSession = Exclude<PdsResult<never>, { readonly kind: "ok" }>;

/**
 * A read over `did`'s session: the one this view restored, or a new one outside a view. A view tries to restore it once:
 * when that fails, every read of it fails in the same way, instead of each waiting for a turn of the lock.
 */
export async function readAs<T>(
  pdsCall: PdsCall,
  did: Did,
  op: PdsOperation<T>,
  ctx: PdsContext = context(),
): Promise<PdsResult<T>> {
  const memo = viewMemo();
  if (memo === undefined) return pdsCall(ctx, did, op, READS);
  const shared = { ...ctx, memo };
  const key = `opening:${did}`;
  const opening = memo.get(key) as Promise<NoSession | undefined> | undefined;
  if (opening !== undefined) return (await opening) ?? pdsCall(shared, did, op, READS);
  const { promise, resolve, reject } = Promise.withResolvers<NoSession | undefined>();
  memo.set(key, promise);
  // The first read passes its own failure on; there may be no other to hear of it here.
  // ast-grep-ignore: no-silent-catch
  promise.catch(() => undefined);
  const opened: PdsOperation<T> = (agent, client) => {
    resolve(undefined);
    return op(agent, client);
  };
  try {
    const result = await pdsCall(shared, did, opened, READS);
    // Nothing once the session is there: then this is how one read went.
    resolve(result.kind === "ok" ? undefined : result);
    return result;
  } catch (error) {
    reject(error);
    throw error;
  }
}

/** `pdsCall` for calls that only read: each goes the way of `readAs`. */
export const forReads =
  (pdsCall: PdsCall): PdsRead =>
  (ctx, did, op) =>
    readAs(pdsCall, did, op, ctx ?? context());

/** `did`'s private space, or undefined when they have none. A view remembers only one that is there. */
export function privateSpaceOf(client: Client, did: Did): Promise<string | undefined> {
  const memo = viewMemo();
  const key = `space:${did}`;
  const known = memo?.get(key) as Promise<string | undefined> | undefined;
  if (known !== undefined) return known;
  const asked = findSpace(client, did);
  memo?.set(key, asked);
  const forget = () => {
    if (memo?.get(key) === asked) memo.delete(key);
  };
  asked.then((space) => {
    if (space === undefined) forget();
  }, forget);
  return asked;
}
