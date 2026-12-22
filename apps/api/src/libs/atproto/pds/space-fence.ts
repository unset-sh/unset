// What makes a late batch to the member's private space, or to an audience's, fail. com.atproto.space.applyWrites takes no swapCommit, but
// it refuses a whole batch that deletes a record that is gone or creates one that is there (@atproto/pds 0.6.0,
// RecordNotFound and RecordAlreadyExists). So each batch deletes the newest fence record and creates the next under a
// key used once: of all batches built on the same read, one lands. See docs/decisions/0024.
import { TID } from "@atproto/common-web";
import type { Agent } from "@atproto/api";
import { sh } from "@unset-sh/lexicons";
import type { Did } from "../../../domains/identity/index.ts";
import { isNotFound, type Json, xrpc } from "./space-client.ts";

const FENCE = sh.unset.fence.$type;
/** Created by the first fenced batch and never deleted: without it a late first batch would find nothing in its way. */
const FIRST = "first";

export type FenceWrite =
  | { readonly op: "delete"; readonly collection: string; readonly rkey: string }
  | {
      readonly op: "create";
      readonly collection: string;
      readonly rkey: string;
      readonly record: Readonly<Record<string, unknown>>;
    };

export type Fence = { readonly begun: boolean; readonly newest: string | undefined };

/** The space's fence. Read it before anything a batch is judged by. */
export async function readFence(agent: Agent, did: Did, space: string): Promise<Fence> {
  try {
    const data = await xrpc(agent, "com.atproto.space.listRecords", {
      query: { space, repo: did, collection: FENCE, limit: 100 },
    });
    const keys = (Array.isArray(data.records) ? (data.records as Json[]) : []).map((record) => String(record.rkey));
    return {
      begun: keys.includes(FIRST),
      newest: keys
        .filter((key) => key !== FIRST)
        .toSorted()
        .at(-1),
    };
  } catch (error) {
    if (isNotFound(error)) return { begun: false, newest: undefined };
    throw error;
  }
}

/** The writes that end `fence`, and the key that shows they landed. */
export function passFence(fence: Fence): { readonly key: string; readonly writes: readonly FenceWrite[] } {
  const key = TID.nextStr();
  const create = (rkey: string) => ({ op: "create", collection: FENCE, rkey, record: { $type: FENCE } }) as const;
  return {
    key,
    writes: [
      ...(fence.begun ? [] : [create(FIRST)]),
      ...(fence.newest === undefined ? [] : [{ op: "delete" as const, collection: FENCE, rkey: fence.newest }]),
      create(key),
    ],
  };
}
