// What the style routes call: the caller's sh.unset.actor.style record in their repo (shared/documents/style.ts), for
// their own DID only. No Elysia here.
import type { Did } from "../../../shared/identity/index.ts";
import type { StoreFailure } from "../../../shared/store-failure.ts";
import type { MemberStyle, OwnStyle } from "../../../shared/documents/style.ts";

export type StylesPort = {
  get(did: Did): Promise<{ ok: true; style: OwnStyle } | { ok: false; reason: StoreFailure }>;
  edit(
    did: Did,
    edit: Partial<MemberStyle>,
    /** The version the edit was chosen over, as `get` answered it. */
    cid: string,
  ): Promise<{ ok: true; style: OwnStyle } | { ok: false; reason: StoreFailure | "conflict" }>;
};
