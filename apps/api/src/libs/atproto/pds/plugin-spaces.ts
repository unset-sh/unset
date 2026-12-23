// Plugins' stored values in the member's own data server: one personal space for each plugin and author, keyed
// `<name>:<author DID>`, one record for each value. Read and written with the member's own grant.
//
// A space takes no swap, so every write passes the space's fence (space-fence.ts). The fence is made with the space,
// before any value is sent, and stays: a value sent before there was one would find nothing in its way after a deletion.
// So nothing here calls clearRecords or deleteSpace. Only an erasure of the account deletes the fence, before the
// values; a write under way then names a fence that is gone, and is refused.
import { sh } from "@unset-sh/lexicons";
import type { Client } from "@atproto/lex-client";
import type { Did } from "../../../shared/identity/index.ts";
import type { PluginSpaces, SpaceContents } from "../../../modules/plugins/space-values.ts";
import { PLUGIN_SPACE } from "../oauth/scopes.ts";
import type { PdsCall } from "./repo-record.ts";
import { isRefusal } from "./pds-errors.ts";
import { allSpaces, ALREADY_THERE, applyWrites, context, createSpace, PERSONAL, spaceRecords } from "./space-client.ts";
import { type Fence, type FenceWrite, passFence, readFence } from "./space-fence.ts";
import { REFUSED_FENCE, spaceWrite } from "./space-repo.ts";

const VALUE = sh.unset.plugin.value.$type;
const NO_FENCE: Fence = { begun: false, newest: undefined };

const prefixOf = (did: Did) => `at:space/${did}/${PLUGIN_SPACE}/`;

/** The values and the fence they were read behind; null when the space, or its fence, is not made yet. */
async function contentsOf(client: Client, space: string): Promise<SpaceContents<Fence> | null> {
  const fence = await readFence(client, space);
  if (!fence.begun) return null;
  const values = new Map<string, unknown>();
  for await (const page of spaceRecords(client, space, VALUE))
    for (const { rkey, value } of page) values.set(rkey as string, (value as { value?: unknown } | null)?.value);
  return { fence, values };
}

/** Makes the space and its fence. Another process may have made either since: then that one stands. */
async function make(client: Client, space: string, skey: string): Promise<void> {
  try {
    await createSpace(client, { spaceType: PLUGIN_SPACE, skey, policy: PERSONAL });
  } catch (error) {
    if (!isRefusal(error, ALREADY_THERE)) throw error;
  }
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

    read: (did, skey) => call(did, true, (client) => contentsOf(client, prefixOf(did) + skey)),

    open: (did, skey) =>
      call(did, false, async (client) => {
        const space = prefixOf(did) + skey;
        const held = await contentsOf(client, space);
        if (held !== null) return held;
        await make(client, space, skey);
        const made = await contentsOf(client, space);
        if (made === null) throw new Error("plugin space: no fence after making it");
        return made;
      }),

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
        (_agent, client) => applyWrites(client, prefixOf(did) + skey, all.map(spaceWrite)),
        { idempotent: false },
      );
      if (result.kind === "ok") return "made";
      if (result.kind === "rejected" && REFUSED_FENCE.has(result.xrpcError)) return "superseded";
      throw new Error(`plugin space: ${result.kind}`);
    },
  };
}
