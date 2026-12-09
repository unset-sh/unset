// What the shell offers each caller: a visitor gets no Create, Messages or Notifications, a member gets them all.
import { describe, expect, test } from "vitest";
import { shellFor } from "./nav.ts";

describe("shellFor", () => {
  test("a_visitor_gets_tabs_and_the_menu_but_nothing_a_member_does", () => {
    const shell = shellFor(false);
    expect(shell.signedIn).toBe(false);
    expect(shell.tabs.map((t) => t.label)).toEqual(["Dashboard", "Community", "Explore"]);
    expect(shell.create).toEqual([]);
    expect(shell.panels).toEqual([]);
    expect(shell.chat).toBeNull();
    expect(shell.menu.map((m) => m.label)).toEqual(["Help"]);
  });

  test("a_member_also_gets_create_messages_and_notifications", () => {
    const shell = shellFor(true);
    expect(shell.signedIn).toBe(true);
    expect(shell.create.length).toBeGreaterThan(0);
    expect(shell.panels.map((p) => p.label)).toEqual(["Messages", "Notifications"]);
  });

  test("messages_is_soon_without_chat_and_the_chat_with_it", () => {
    expect(shellFor(true).chat).toBeNull();
    const chat = shellFor(true, "https://unset.cc");
    expect(chat.chat).toBe("https://unset.cc");
    expect(chat.panels.map((p) => p.label)).toEqual(["Notifications"]);
    expect(shellFor(false, "https://unset.cc").chat).toBeNull();
  });

  test("home_communities_explore_and_help_are_links_and_a_member_has_bookmarks_and_can_start_a_community", () => {
    const links = (signedIn: boolean) => {
      const { tabs, menu, create } = shellFor(signedIn);
      return [...tabs, ...menu, ...create].filter((d) => d.route !== undefined).map((d) => d.route);
    };
    expect(links(false)).toEqual(["/(app)/home", "/(app)/communities", "/(app)/explore", "/(app)/help"]);
    expect(links(true)).toEqual([
      "/(app)/home",
      "/(app)/communities",
      "/(app)/explore",
      "/(app)/me/bookmarks",
      "/(app)/communities",
      "/(app)/help",
      "/(app)/communities/new",
    ]);
  });
});
