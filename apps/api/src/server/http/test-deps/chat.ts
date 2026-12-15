// Fakes for the chat port.
import type { ChatPort } from "../../../modules/chat/contracts.ts";
import { unused } from "./unused.ts";

export type ChatOverrides = { chat?: Partial<ChatPort> };

export function chatDeps(overrides: ChatOverrides) {
  const chat: ChatPort = {
    ticket: unused("chat.ticket"),
    contact: unused("chat.contact"),
    befriend: unused("chat.befriend"),
    count: unused("chat.count"),
    doorAsk: unused("chat.doorAsk"),
    owner: unused("chat.owner"),
    doorPasskeys: unused("chat.doorPasskeys"),
    doorVerifyPasskey: unused("chat.doorVerifyPasskey"),
    setup: unused("chat.setup"),
    doorSetup: unused("chat.doorSetup"),
    passkeys: unused("chat.passkeys"),
    forgetPasskey: unused("chat.forgetPasskey"),
    deleteHistory: unused("chat.deleteHistory"),
    name: unused("chat.name"),
    keyReset: () => Promise.resolve(null),
    endDevice: unused("chat.endDevice"),
    deleteMedia: unused("chat.deleteMedia"),
    spaceCopyStatus: unused("chat.spaceCopyStatus"),
    saveSpaceCopy: unused("chat.saveSpaceCopy"),
    readSpaceCopy: unused("chat.readSpaceCopy"),
    ...overrides.chat,
  };
  return { chat };
}
