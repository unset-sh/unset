import { describe, expect, test } from "vitest";
import { REASON_SCREENS } from "./reasons.ts";

describe("notification reasons", () => {
  test("the sign-in alert and the follow and friendship pointers are the inbox this app sends", () => {
    // The API's shared/notifications.ts REASONS less RETIRED_REASONS, which it never lists.
    expect(Object.keys(REASON_SCREENS)).toEqual([
      "sign_in",
      "follow_request",
      "friend_request",
      "follow_accepted",
      "friend_accepted",
      "chat_key_reset",
      "chat_history_deleted",
      "new_follower",
      "plugin",
      "community_join_request",
      "community_accepted",
      "account_deletion_requested",
      "space_open",
      "space_closed",
      "space_limited",
      "security_changed",
    ]);
    expect(REASON_SCREENS.sign_in.href).toBe("/(app)/settings/security");
    expect(REASON_SCREENS.follow_request.href).toBe("/(app)/notifications");
    expect(REASON_SCREENS.chat_key_reset.href).toBe("/(app)/settings/security");
    expect(REASON_SCREENS.chat_history_deleted.href).toBe("/(app)/settings/security");
  });
});
