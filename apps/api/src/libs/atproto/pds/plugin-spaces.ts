// Plugins' stored values in the member's own data server: one personal space for each plugin and author, keyed
// `<name>:<author DID>`, one record for each value. Read and written with the member's own grant.
//
// A space takes no swap, so every write passes the space's fence (space-fence.ts). The fence is made with the space,
// before any value is sent, and stays: a value sent before there was one would find nothing in its way after a deletion.
// So nothing here calls clearRecords or deleteSpace. Only an erasure of the account deletes the fence, before the
// values; a write under way then names a fence that is gone, and is refused. Values without a fence are what an erasure
// that stopped there left: no plugin is given them, and they are told from a space with nothing in it.
import { sh } from "@unset-sh/lexicons";
import type { Client } from "@atproto/lex-client";
import type { Did } from "../../../shared/identity/index.ts";
import type { PluginSpaces, SpaceContents } from "../../../modules/plugins/contracts.ts";
import { PLUGIN_SPACE } from "../oauth/scopes.ts";
import { UnclearEndError } from "../listing.ts";
import type { PdsCall } from "./repo-record.ts";
import { isRefusal } from "./pds-errors.ts";
import {
  allSpaces,
  ALREADY_THERE,
  applyWrites,
  context,
  createSpace,
  PERSONAL,
  recordIn,
  spaceRecords,
  underOurRules,
} from "./space-client.ts";
import { type Fence, type FenceWrite, passFence, readFence } from "./space-fence.ts";
import { REFUSED_FENCE, spaceWrite } from "./space-repo.ts";

const VALUE = sh.unset.plugin.value.$type;
const NO_FENCE: Fence = { begun: false, newest: undefined };

const prefixOf = (did: Did) => `at:space/${did}/${PLUGIN_SPACE}/`;

/** What `read` finds and the fence it was read behind; null when the space, or its fence, is not made yet and nothing is there. */
async function behindFence<Found extends { readonly size: number }>(
  client: Client,
  space: string,
  read: () => Promise<Found>,
): Promise<{ readonly fence: Fence | null; readonly found: Found } | null> {
  const fence = await readFence(client, space);
  const found = await read();
  if (fence.begun) return { fence, found };
  if (found.size === 0) return null;
  // The space may have been made, and its first value written, between the two reads: then it has a fence by now.
  return (await readFence(client, space)).begun ? behindFence(client, space, read) : { fence: null, found };
}

/**
 * The pages of a plugin's values. A deletion ends, a write is made and an export is whole by what is not listed, so the
 * list has to say that it ended: @atproto/pds 0.6.0 gives no cursor with its last page
 * (dist/api/com/atproto/space/listRecords.js).
 */
const valuePages = (client: Client, space: string, excludeValues: boolean) =>
  spaceRecords(client, space, VALUE, undefined, excludeValues, true);

/** Without `onCut` it throws where the list does not say that it ended; with it, what was named is given and it is told. */
async function contentsOf(
  client: Client,
  space: string,
  onCut?: () => void,
): Promise<SpaceContents<Fence | null> | null> {
  const held = await behindFence(client, space, async () => {
    const values = new Map<string, unknown>();
    try {
      for await (const page of valuePages(client, space, false))
        for (const { rkey, value } of page) values.set(rkey as string, (value as { value?: unknown } | null)?.value);
    } catch (error) {
      if (onCut === undefined || !(error instanceof UnclearEndError)) throw error;
      onCut();
    }
    return values;
  });
  return held && { fence: held.fence, values: held.found };
}

/** What can be read, for an export: one that is cut short is still the member's, and says that it is not whole. */
async function readableOf(client: Client, space: string): ReturnType<PluginSpaces<Fence>["read"]> {
  let whole = true;
  const held = await contentsOf(client, space, () => {
    whole = false;
  });
  return whole ? held : { ...(held ?? { fence: null, values: new Map() }), whole: false };
}

/**
 * As `contentsOf`, with the value under `rkey` alone. The fence is read after the value: one that is there then was there
 * when the value was read, since an erasure takes it first.
 */
async function valueOf(client: Client, space: string, rkey: string) {
  const record = await recordIn(client, space, { collection: VALUE, rkey });
  const value = (record?.value as { value?: unknown } | null | undefined)?.value;
  const fence = await readFence(client, space);
  const isValueless = record !== null && value === undefined;
  if (fence.begun) return { fence, value, isValueless };
  // A value is never sent before there is a fence, so this one's is gone. Without one here, others may be left.
  if (record !== null) return { fence: null, value, isValueless };
  if ((await firstKeys(client, space, 1)).size === 0) return null;
  // The space may have been made, and its first value written, since the fence was read.
  const since = await readFence(client, space);
  return { fence: since.begun ? since : null, value, isValueless };
}

/** Up to `most` keys, listed without their values and no further than that, so a space of any size answers. */
async function firstKeys(client: Client, space: string, most: number): Promise<ReadonlySet<string>> {
  const keys = new Set<string>();
  for await (const page of valuePages(client, space, true)) {
    for (const { rkey } of page) if (keys.size < most) keys.add(rkey as string);
    if (keys.size >= most) break;
  }
  return keys;
}

/** Makes the space and its fence. Another process may have made either since: then that one stands. */
async function make(client: Client, space: string, skey: string): Promise<void> {
  try {
    await createSpace(client, { spaceType: PLUGIN_SPACE, skey, policy: PERSONAL });
  } catch (error) {
    if (!isRefusal(error, ALREADY_THERE)) throw error;
  }
  await makeFence(client, space);
}

async function makeFence(client: Client, space: string): Promise<void> {
  try {
    await applyWrites(client, space, passFence(NO_FENCE).writes.map(spaceWrite));
  } catch (error) {
    if (!isRefusal(error, { names: ["RecordAlreadyExists"], statuses: [400, 409] })) throw error;
  }
}

/** Every method throws when the member's data server cannot answer, or their grant does not reach these spaces. */
export function createPluginSpaces(pdsCall: PdsCall): PluginSpaces<Fence> {
  const call = async <T>(did: Did, idempotent: boolean, op: (client: Client) => Promise<T>): Promise<T> => {
    const result = await pdsCall(context(), did, (_agent, client) => op(client), { idempotent });
    if (result.kind === "ok") return result.value;
    throw new Error(`plugin space: ${result.kind}`);
  };
  return {
    keys: (did) =>
      call(did, true, async (client) =>
        (await allSpaces(client, did, PLUGIN_SPACE)).map((space) => space.slice(prefixOf(did).length)),
      ),

    read: (did, skey) => call(did, true, (client) => readableOf(client, prefixOf(did) + skey)),

    readKeys: (did, skey, most) =>
      call(did, true, async (client) => {
        const space = prefixOf(did) + skey;
        const held = await behindFence(client, space, () => firstKeys(client, space, most));
        return held && { fence: held.fence, keys: held.found };
      }),

    async readOne(did, skey, rkey) {
      const held = await call(did, true, (client) => valueOf(client, prefixOf(did) + skey, rkey));
      if (held?.isValueless) throw new Error("plugin space: a record without its value");
      return held && { fence: held.fence, value: held.value };
    },

    async open(did, skey) {
      const { fence, values } = await call(did, false, async (client) => {
        const space = prefixOf(did) + skey;
        const held = await contentsOf(client, space);
        if (held !== null) return held;
        await make(client, space, skey);
        const made = await contentsOf(client, space);
        if (made === null) throw new Error("plugin space: no fence after making it");
        return made;
      });
      // A new fence would give a plugin back what the erasure was to delete.
      if (fence === null) throw new Error("plugin space: not all deleted by an erasure");
      return { fence, values };
    },

    refence: (did, skey) => call(did, false, (client) => makeFence(client, prefixOf(did) + skey)),

    async change(did, skey, fence, writes) {
      if (!fence.begun) throw new Error("plugin space: a write needs a fence");
      const all: FenceWrite[] = [
        // The fence first: what is refused is then always the fence, never one of the values.
        ...passFence(fence).writes,
        ...writes.map(({ rkey, ...write }): FenceWrite =>
          write.op === "delete"
            ? { op: "delete", collection: VALUE, rkey }
            : // `update` is an upsert here only for a record that is there; `held` says which it is.
              ({
                op: write.held ? "update" : "create",
                collection: VALUE,
                rkey,
                record: { $type: VALUE, value: write.value },
              } as FenceWrite),
        ),
      ];
      const result = await pdsCall(
        context(),
        did,
        async (_agent, client) => {
          const space = prefixOf(did) + skey;
          // Another app may have made or opened it. Deleting values and ending late writes leave no more to read there.
          if (writes.some(({ op }) => op === "put")) await underOurRules(client, space, PLUGIN_SPACE);
          return applyWrites(client, space, all.map(spaceWrite));
        },
        { idempotent: false },
      );
      if (result.kind === "ok") return "made";
      if (result.kind === "rejected" && REFUSED_FENCE.has(result.xrpcError)) return "superseded";
      throw new Error(`plugin space: ${result.kind}`);
    },
  };
}
