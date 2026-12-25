import { describe, expect, test } from "bun:test";
import type { Did } from "../shared/identity/index.ts";
import type { Notification } from "../shared/notifications.ts";
import { pluginNotices } from "./plugin-notices.ts";

const member = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const plugin = { name: "hello", title: "Hello" };
const stillAllowed = { allowed: async () => true, version: "1" };

function send(wanted: boolean, room = true) {
  const stored: Notification[] = [];
  let counted = 0;
  const deliver = pluginNotices({
    memberUser: async () => "00000000-0000-4000-8000-000000000001",
    store: {
      insertPermitted: async (_user, notification) => {
        stored.push(notification);
        return "inserted";
      },
    },
    limit: async () => {
      counted += 1;
      return room;
    },
    wants: async () => wanted,
  });
  return { deliver, stored, counted: () => counted };
}

describe("plugin notices", () => {
  test("a muted plugin's notice is dropped, and the plugin is still told it was sent", async () => {
    const { deliver, stored, counted } = send(false);
    expect(await deliver(member, plugin, { text: "hi" }, stillAllowed)).toBe("sent");
    expect(stored).toEqual([]);
    expect(counted()).toBe(1);
  });

  test("a muted plugin's notice for an event is counted and stored, which notes it as told, and is told it was sent", async () => {
    const { deliver, stored, counted } = send(false);
    expect(await deliver(member, plugin, { text: "hi" }, { ...stillAllowed, once: "event/1" })).toBe("sent");
    expect(stored).toMatchObject([{ text: "hi", sourceKey: "hello/event/1" }]);
    expect(counted()).toBe(1);
  });

  test("a muted plugin past its hourly limit is told so, as an unmuted one is", async () => {
    expect(await send(false, false).deliver(member, plugin, { text: "hi" }, stillAllowed)).toBe("rate_limited");
    expect(await send(true, false).deliver(member, plugin, { text: "hi" }, stillAllowed)).toBe("rate_limited");
  });

  test("a muted plugin is told once its permission is gone, as an unmuted one is", async () => {
    const { deliver, stored } = send(false);
    expect(await deliver(member, plugin, { text: "hi" }, { allowed: async () => false, version: "1" })).toBe("denied");
    expect(stored).toEqual([]);
  });

  test("a shown notice is stored under the plugin's title", async () => {
    const { deliver, stored } = send(true);
    await deliver(member, plugin, { text: "hi", topic: "Reminders" }, stillAllowed);
    expect(stored).toMatchObject([{ topic: "Hello · Reminders", text: "hi" }]);
  });
});
