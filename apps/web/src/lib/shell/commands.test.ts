// The commands the palette exposes without opening another view.
import { describe, expect, test } from "vitest";
import { commandsFor, filterFor, offerPageAction, pageActions, parseSearch, WEB_VALUE, webWords } from "./commands.ts";

describe("commandsFor", () => {
  test("a_visitor_can_only_go_home_or_sign_in", () => {
    const commands = commandsFor(false);
    expect(commands.map((command) => ("route" in command ? command.route : null))).toEqual(["/(app)/home", "/login"]);
    expect(commands.some((command) => "action" in command)).toBe(false);
  });

  test("a_member_can_open_every_settings_page_directly", () => {
    const routes = commandsFor(true).flatMap((command) => ("route" in command ? [command.route] : []));
    expect(routes).toEqual([
      "/(app)/home",
      "/(app)/notifications",
      "/(app)/settings/profile",
      "/(app)/settings/privacy",
      "/(app)/settings/blocked",
      "/(app)/settings/search",
      "/(app)/settings/appearance",
      "/(app)/settings/security",
      "/(app)/settings/account",
    ]);
  });

  test("each_theme_is_a_direct_action_with_the_value_appearance_accepts", () => {
    const themes = commandsFor(true).filter(
      (command) => "action" in command && command.action === "/settings/appearance",
    );
    expect(themes.map((command) => ("theme" in command ? command.theme : undefined))).toEqual([
      "dark",
      "light",
      "system",
    ]);
  });

  test("sign_out_still_posts_to_the_session_ending_route", () => {
    const signOut = commandsFor(true).find((command) => command.id === "sign-out");
    expect(signOut).toMatchObject({ action: "/logout" });
  });
});

describe("palette prefixes", () => {
  const commands = commandsFor(true);
  const matches = (search: string) =>
    commands.filter((command) => filterFor(commands)(command.label, search) > 0).map((command) => command.label);

  test("a_prefix_alone_lists_its_whole_group", () => {
    expect(matches(">")).toEqual(["Dark theme", "Light theme", "System theme", "Sign out"]);
    expect(matches("/")).toContain("Notifications");
    expect(matches("/")).not.toContain("Sign out");
  });

  test("words_after_a_prefix_narrow_within_that_group", () => {
    expect(matches("> sign")).toEqual(["Sign out"]);
    expect(matches("/ zzz")).toEqual([]);
  });

  test("the_help_prefix_matches_no_command", () => {
    expect(matches("?")).toEqual([]);
    expect(parseSearch("?").group).toBe("help");
  });

  test("a_search_without_a_prefix_matches_every_group", () => {
    expect(matches("theme")).toContain("Dark theme");
    expect(matches("notif")).toContain("Notifications");
  });
});

describe("offerPageAction", () => {
  test("a_page_action_is_offered_until_the_page_takes_it_back", () => {
    let ran = 0;
    const action = { id: "add-card", group: "do", label: "Add a card", icon: "add", run: () => (ran += 1) } as const;
    const takeBack = offerPageAction(action);
    expect(pageActions()).toEqual([action]);
    pageActions()[0]?.run();
    expect(ran).toBe(1);
    takeBack();
    expect(pageActions()).toEqual([]);
  });
});

describe("web search in the palette", () => {
  test("web_items_match_any_search_without_a_prefix_and_nothing_else", () => {
    const filter = filterFor(commandsFor(true));
    expect(filter(`${WEB_VALUE}0`, "svelte runes")).toBe(1);
    expect(filter(`${WEB_VALUE}0`, "")).toBe(0);
    expect(filter(`${WEB_VALUE}0`, "> theme")).toBe(0);
    expect(filter(`${WEB_VALUE}0`, "?")).toBe(0);
    expect(webWords("  svelte runes ")).toBe("svelte runes");
    expect(webWords("/home")).toBe("");
  });
});
