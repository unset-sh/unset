// Test support: a member as their own signed-in user, with the same id each time it is asked for.
import { createHash } from "node:crypto";
import type { AccountUser, Did } from "./index.ts";

export function asUser(did: Did): AccountUser {
  const hex = createHash("sha256").update(did).digest("hex");
  return {
    did,
    userId: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`,
  };
}
