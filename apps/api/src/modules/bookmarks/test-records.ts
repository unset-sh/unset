// Members' own records held in memory, for tests: what the service asks of a member's PDS, with a new version for each
// write. The real one is libs/atproto/pds/space-repo.ts `createPrivateRecords` (wiring/bookmarks.check.ts).
import type { Did } from "../../shared/identity/index.ts";
import type { BookmarkPorts } from "./service.ts";

type Held = { readonly did: Did; readonly collection: string; readonly rkey: string; cid: string; value: unknown };

export function memoryRecords() {
  const records = new Map<string, Held>();
  let versions = 0;
  const at = (did: Did, collection: string, rkey: string) => `${did} ${collection} ${rkey}`;
  const own: BookmarkPorts["own"] = {
    list: (did, collection) =>
      Promise.resolve({
        ok: true,
        value: [...records.values()].filter((r) => r.did === did && r.collection === collection).map((r) => ({ ...r })),
      }),
    put: (did, collection, rkey, value) => {
      const cid = `v${++versions}`;
      records.set(at(did, collection, rkey), { did, collection, rkey, cid, value });
      return Promise.resolve({ ok: true, value: cid });
    },
    removeVersion: (did, collection, rkey, cid) => {
      const held = records.get(at(did, collection, rkey));
      if (held !== undefined && held.cid !== cid) return Promise.resolve({ ok: true, value: "changed" });
      records.delete(at(did, collection, rkey));
      return Promise.resolve({ ok: true, value: "removed" });
    },
  };
  return { own, records };
}
