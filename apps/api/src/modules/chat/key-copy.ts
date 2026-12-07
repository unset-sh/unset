// The door's signed requests to inspect, save and read the member's encrypted key copy.
import type { ChatAccountStore, ChatHistoryMarks } from "../../domains/chat/account.ts";
import { type LiveSessions, type ReadDoorAsk, signedInAt, type SpaceCopyOp } from "../../domains/chat/door-ask.ts";
import type { Did } from "../../domains/identity/index.ts";
import type { ChatPort, SpaceCopyPort } from "./contracts.ts";

export function createChatKeyCopy(
  deps: {
    readonly accounts: Pick<ChatAccountStore, "find">;
    readonly doorAsk?: { readonly read: ReadDoorAsk; readonly liveSessions: LiveSessions };
    readonly spaceCopies?: Pick<SpaceCopyPort, "status" | "save" | "read">;
    readonly historyMarks?: Pick<ChatHistoryMarks, "deletedAt">;
  },
  now: () => Date,
): Pick<ChatPort, "spaceCopyStatus" | "saveSpaceCopy" | "readSpaceCopy"> {
  /** The member a `space_copy` ask for `op` speaks for, or null when it is refused. */
  const copyAsker = async (op: SpaceCopyOp, token: string) => {
    if (deps.doorAsk === undefined) return "unavailable" as const;
    const ask = await deps.doorAsk.read("space_copy", token);
    if (ask?.cmd !== "space_copy" || ask.op !== op) return null;
    // Only the live session that signed the browser in, as for the lookups: it writes and reads the member's PDS.
    const since = await signedInAt(deps.doorAsk.liveSessions, ask);
    return since === null ? null : { did: ask.viewer, since };
  };
  /** An open tab still holds the keys an erase or a history deletion meant to end, so it may not copy them back. */
  const mayCopy = async ({ did, since }: { readonly did: Did; readonly since: Date }) => {
    const account = await deps.accounts.find(did);
    if (account === null || account.state === "deleted") return false;
    const deleted = (await deps.historyMarks?.deletedAt(did)) ?? null;
    return deleted === null || deleted < since;
  };
  return {
    async spaceCopyStatus(token) {
      const asker = await copyAsker("status", token);
      if (asker === null || asker === "unavailable") return asker;
      if (deps.spaceCopies === undefined) return { available: false, writable: false, savedAt: null, keyCount: null };
      const status = await deps.spaceCopies.status(asker.did);
      return status === "unavailable" ? status : { ...status, writable: status.writable && (await mayCopy(asker)) };
    },
    async saveSpaceCopy(token, file, keyCount) {
      const asker = await copyAsker("save", token);
      if (asker === null || asker === "unavailable") return asker;
      if (!(await mayCopy(asker))) return null;
      return (await deps.spaceCopies?.save(asker.did, file, keyCount, now())) === true ? true : "unavailable";
    },
    async readSpaceCopy(token) {
      const asker = await copyAsker("read", token);
      if (asker === null || asker === "unavailable") return asker;
      const file = deps.spaceCopies === undefined ? null : await deps.spaceCopies.read(asker.did);
      return file ?? "not_found";
    },
  };
}
