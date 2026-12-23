import { describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import type { Notification } from "../../shared/notifications.ts";
import { type ChatNotice, type ChatNoticePorts, createChatNotice } from "./notice.ts";

const A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const NOW = Date.parse("2026-12-15T12:00:00Z");

function ports(overrides: Partial<ChatNoticePorts> = {}, withEmail = true) {
  const inbox: [string, Notification][] = [];
  const mails: [string, ChatNotice, string][] = [];
  const failed: ChatNotice[] = [];
  const asked: Date[] = [];
  const base: ChatNoticePorts = {
    memberUser: async () => "user-1",
    insert: async (userId, notification) => void inbox.push([userId, notification]),
    provenEmail: async (_userId, provenBy) => (asked.push(provenBy), "member@example.test"),
    ...(withEmail
      ? {
          email: async (to: string, notice: ChatNotice, topic: string) => (
            mails.push([to, notice, topic]),
            "sent" as const
          ),
        }
      : {}),
    emailFailed: (notice) => void failed.push(notice),
    now: () => NOW,
    ...overrides,
  };
  return { base, inbox, mails, failed, asked };
}

describe("the chat notice", () => {
  test("goes to the inbox and to an address proven a day before", async () => {
    const p = ports();
    await createChatNotice(p.base)(A, "chat_key_reset", "2026-12-15T12:00:00Z", "0b6c3f9e-8f1a-4c2e-9d3b-5a7e1c2f4b6d");
    expect(p.inbox).toEqual([
      [
        "user-1",
        {
          reason: "chat_key_reset",
          topic: "2026-12-15T12:00:00Z",
          requesterSessionId: "0b6c3f9e-8f1a-4c2e-9d3b-5a7e1c2f4b6d",
        },
      ],
    ]);
    expect(p.asked).toEqual([new Date(NOW - 86_400_000)]);
    expect(p.mails).toEqual([["member@example.test", "chat_key_reset", "2026-12-15T12:00:00Z"]]);
  });

  test("tells no one about an account that is not a member", async () => {
    const p = ports({ memberUser: async () => null });
    await createChatNotice(p.base)(A, "chat_history_deleted", "2026-12-15T12:00:00Z");
    expect([p.inbox, p.mails]).toEqual([[], []]);
  });

  test("sends no email without a mail server or a proven address", async () => {
    const noServer = ports({}, false);
    await createChatNotice(noServer.base)(A, "chat_key_reset", "2026-12-15T12:00:00Z");
    expect([noServer.inbox.length, noServer.asked.length]).toEqual([1, 0]);
    const unproven = ports({ provenEmail: async () => null });
    await createChatNotice(unproven.base)(A, "chat_key_reset", "2026-12-15T12:00:00Z");
    expect([unproven.inbox.length, unproven.mails.length]).toEqual([1, 0]);
  });

  test("reports a failed email without throwing", async () => {
    const p = ports({ email: async () => "failed" });
    await createChatNotice(p.base)(A, "chat_key_reset", "2026-12-15T12:00:00Z");
    expect(p.failed).toEqual(["chat_key_reset"]);
  });

  test("throws when the inbox refuses the notice, and sends no email", async () => {
    const p = ports();
    await expect(createChatNotice(p.base)(A, "chat_key_reset", "x".repeat(65))).rejects.toThrow(
      "notification.chat_key_reset_refused",
    );
    expect(p.mails).toEqual([]);
  });
});
