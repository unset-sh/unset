import { describe, expect, test } from "bun:test";
import type { Did } from "../../domains/identity/index.ts";
import type { Notification } from "../../domains/notifications/notifications.ts";
import type { Choice } from "../../domains/notifications/settings.ts";
import { pluginNotices } from "./plugin-notices.ts";

const member = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const plugin = { name: "hello", title: "Hello" };
const stillAllowed = async () => true;

function send(choice: Choice, room = true) {
  const stored: Notification[] = [];
  let counted = 0;
  const deliver = pluginNotices({
    memberUser: async () => "00000000-0000-4000-8000-000000000001",
    store: {
      insert: async (_user, notification) => void stored.push(notification),
      insertUnder: async (_user, notification) => {
        stored.push(notification);
        return true;
      },
    },
    limit: async () => {
      counted += 1;
      return room;
    },
    choose: async () => choice,
  });
  return { deliver, stored, counted: () => counted };
}

describe("plugin notices", () => {
  test("a muted plugin's notice is dropped, and the plugin is still told it was sent", async () => {
    const { deliver, stored, counted } = send({ show: false, badge: true });
    expect(await deliver(member, plugin, { text: "hi" }, stillAllowed)).toBe("sent");
    expect(stored).toEqual([]);
    expect(counted()).toBe(1);
  });

  test("a muted plugin past its hourly limit is told so, as an unmuted one is", async () => {
    expect(await send({ show: false, badge: true }, false).deliver(member, plugin, { text: "hi" }, stillAllowed)).toBe(
      "rate_limited",
    );
    expect(await send({ show: true, badge: true }, false).deliver(member, plugin, { text: "hi" }, stillAllowed)).toBe(
      "rate_limited",
    );
  });

  test("a muted plugin is told once its permission is gone, as an unmuted one is", async () => {
    const { deliver, stored } = send({ show: false, badge: true });
    expect(await deliver(member, plugin, { text: "hi" }, async () => false)).toBe("denied");
    expect(stored).toEqual([]);
  });

  test("a notice kept off the badge is stored, not counted", async () => {
    const { deliver, stored } = send({ show: true, badge: false });
    expect(await deliver(member, plugin, { text: "hi" }, stillAllowed)).toBe("sent");
    expect(stored).toMatchObject([{ reason: "plugin", plugin: "hello", counted: false }]);
  });

  test("a shown notice is stored under the plugin's title and counted", async () => {
    const { deliver, stored } = send({ show: true, badge: true });
    await deliver(member, plugin, { text: "hi", topic: "Reminders" }, stillAllowed);
    expect(stored).toMatchObject([{ topic: "Hello · Reminders", text: "hi", counted: true }]);
  });
});
