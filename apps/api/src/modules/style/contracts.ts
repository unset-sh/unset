// What the style routes call: the caller's sh.unset.actor.style record in their repo (domains/profile/style.ts), for
// their own DID only. No Elysia here.
import type { Did } from "../../domains/identity/index.ts";
import type { StoreFailure } from "../../domains/profile/store.ts";
import type { MemberStyle } from "../../domains/profile/style.ts";

export type StylesPort = {
  get(did: Did): Promise<{ ok: true; style: MemberStyle } | { ok: false; reason: StoreFailure }>;
  edit(
    did: Did,
    edit: Partial<MemberStyle>,
  ): Promise<{ ok: true; style: MemberStyle } | { ok: false; reason: StoreFailure | "conflict" }>;
};
