import { expect, test } from "bun:test";
import type { Did } from "../shared/identity/index.ts";
import type { Notification } from "../shared/notifications.ts";
import { memberNotices } from "./member-notices.ts";

const [ME, ASKER] = ["a", "b"].map((letter) => `did:plc:${letter.repeat(24)}` as Did) as [Did, Did];

test.each([
  ["a wanted notice", true, undefined, true],
  ["a muted one", false, undefined, false],
  ["a muted one for an event", false, "at://asker/follow/1#cid", true],
])("%s reaches the store or not", async (_what, wanted, sourceKey, reaches) => {
  const stored: unknown[] = [];
  const tell = memberNotices({
    memberUser: async () => "me",
    settings: { wants: async () => wanted },
    store: { insertUnder: async (...sent) => stored.push(sent) > 0 },
  });
  const notice: Notification = { reason: "new_follower", about: ASKER, ...(sourceKey && { sourceKey }) };
  await tell(ME, notice);
  expect(stored).toEqual(reaches ? [["me", notice, 1, 24, [ME, ASKER]]] : []);
});
