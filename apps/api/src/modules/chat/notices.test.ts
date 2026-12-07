import { describe, expect, test } from "bun:test";
import { chatNoticeMail } from "./notices.ts";

describe("chat security notice mail", () => {
  for (const [origin, security] of [
    [undefined, "Settings > Security"],
    ["https://unset.example", "https://unset.example/settings/security"],
  ] as const) {
    test(`a reset notice points to ${security}`, () => {
      expect(chatNoticeMail("member@example.invalid", "chat_key_reset", "2026-12-03 03:15 UTC", origin)).toEqual({
        to: "member@example.invalid",
        subject: "Your unset.sh chat key was reset",
        text:
          "Your unset.sh chat key was reset on 2026-12-03 03:15 UTC. Your old messages stay locked until you enter your old " +
          "recovery key.\n\nNot you? Review your signed-in browsers and passkeys now: " +
          security +
          "\n",
      });
    });

    test(`a history deletion notice points to ${security}`, () => {
      expect(chatNoticeMail("member@example.invalid", "chat_history_deleted", "2026-12-03 03:15 UTC", origin)).toEqual({
        to: "member@example.invalid",
        subject: "Your old unset.sh messages were deleted",
        text:
          "The old messages kept for your old recovery keys and every photo and file you sent were deleted on " +
          "2026-12-03 03:15 UTC. No old recovery key can open them any more. Text your current key opens is untouched.\n\n" +
          "Not you? Review Security now: " +
          security +
          "\n",
      });
    });
  }
});
