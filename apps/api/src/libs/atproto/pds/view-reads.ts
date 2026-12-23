// What one view of a page (shared/one-view.ts) asks members' servers once instead of for each read: a member's session,
// restored, with one turn of its lock (oauth/view-session.ts), and the address of their private space. No record, no credential a space host gave and no decision is kept,
// so who may see what is read anew by every view, and each read in it. Writes take nothing from here.
import type { Client } from "@atproto/lex-client";
import type { Did } from "../../../shared/identity/index.ts";
import { viewMemo } from "../../../shared/one-view.ts";
import type { PdsContext, PdsResult } from "./pds-call.ts";
import type { PdsCall, PdsOperation } from "./repo-record.ts";
import { context, findSpace } from "./space-client.ts";

/** A read over `did`'s session: the one this view restored, once it has, or a new one. */
export async function readAs<T>(
  pdsCall: PdsCall,
  did: Did,
  op: PdsOperation<T>,
  ctx: PdsContext = context(),
): Promise<PdsResult<T>> {
  const memo = viewMemo();
  if (memo === undefined) return pdsCall(ctx, did, op, { idempotent: true });
  const shared = { ...ctx, memo };
  const key = `opening:${did}`;
  const opening = memo.get(key) as Promise<void> | undefined;
  if (opening !== undefined) {
    await opening;
    return pdsCall(shared, did, op, { idempotent: true });
  }
  // Settles once the session is there, or the read is over without one: the next then restores its own.
  const { promise, resolve } = Promise.withResolvers<void>();
  memo.set(key, promise);
  const opened: PdsOperation<T> = (agent, client) => {
    resolve();
    return op(agent, client);
  };
  try {
    return await pdsCall(shared, did, opened, { idempotent: true });
  } finally {
    resolve();
  }
}

/** `pdsCall` for calls that only read, whose `opts` are then settled: each goes the way of `readAs`. */
export const forReads =
  (pdsCall: PdsCall): PdsCall =>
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
