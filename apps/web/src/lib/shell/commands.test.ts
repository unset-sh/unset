// The commands the palette exposes without opening another view.
import { describe, expect, test } from "vitest";
import {
  commandsFor,
  createPageActions,
  filterFor,
  personValue,
  parseSearch,
  WEB_VALUE,
  webWords,
} from "./commands.ts";

describe("commandsFor", () => {
  test("a_visitor_can_only_go_home_explore_or_sign_in", () => {
    const commands = commandsFor(false);
    expect(commands.map((command) => ("route" in command ? command.route : null))).toEqual([
      "/(app)/home",
      "/(app)/explore",
      "/login",
    ]);
    expect(commands.some((command) => "action" in command)).toBe(false);
  });

  test("a_member_can_open_every_settings_page_directly", () => {
    const routes = commandsFor(true).flatMap((command) => ("route" in command ? [command.route] : []));
    expect(routes).toEqual([
      "/(app)/home",
      "/(app)/explore",
      "/(app)/notifications",
      "/(app)/me/pictures",
      "/(app)/me/bookmarks",
      "/(app)/settings/profile",
      "/(app)/settings/account",
      "/(app)/settings/appearance",
      "/(app)/settings/accessibility",
      "/(app)/settings/notifications",
      "/(app)/settings/search",
      "/(app)/settings/plugins",
      "/(app)/settings/privacy",
      "/(app)/settings/blocked",
      "/(app)/settings/security",
    ]);
  });

  test("each_theme_is_a_direct_action_with_the_value_appearance_accepts", () => {
    const themes = commandsFor(true).filter(
      (command) => "action" in command && command.action === "/settings/appearance",
    );
    expect(themes.map((command) => ("theme" in command ? command.theme : undefined))).toEqual([
      "system",
      "light",
      "dark",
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
    commands
      .filter((command) => filterFor(commands)(command.label, search, command.keywords) > 0)
      .map((command) => command.label);

  test("a_prefix_alone_lists_its_whole_group", () => {
    expect(matches(">")).toEqual(["System theme", "Light theme", "Dark theme", "Sign out of every tab"]);
  });

  test("words_after_a_prefix_narrow_within_that_group", () => {
    expect(matches("> sign")).toEqual(["Sign out of every tab"]);
  });

  test("slash_is_not_a_page_prefix", () => {
    expect(parseSearch("/ settings").group).toBeUndefined();
    expect(webWords("/ settings")).toBe("/ settings");
  });

  test("settings_pages_are_found_by_familiar_words", () => {
    expect(matches("avatar")).toContain("Name and picture settings");
    expect(matches("visibility")).toContain("Privacy & visibility settings");
    expect(matches("passkey")).toContain("Security & access settings");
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

describe("createPageActions", () => {
  test("a_page_action_is_offered_until_the_page_takes_it_back", () => {
    let ran = 0;
    const action = {
      id: "add-card",
      group: "do",
      label: "Add a card",
      icon: "add",
      run: () => (ran += 1),
    } as const;
    const actions = createPageActions();
    const takeBack = actions.offer(action);
    expect(actions.list()).toEqual([action]);
    actions.list()[0]?.run();
    expect(ran).toBe(1);
    takeBack();
    expect(actions.list()).toEqual([]);
  });
});

describe("web search in the palette", () => {
  test("web_items_match_any_search_without_a_prefix_and_nothing_else", () => {
    const filter = filterFor(commandsFor(true));
    expect(filter(`${WEB_VALUE}0`, "svelte runes")).toBeGreaterThan(0);
    expect(filter(`${WEB_VALUE}0`, "chat")).toBeLessThan(filter("Messages", "chat", ["chat"]));
    expect(filter(`${WEB_VALUE}0`, "")).toBe(0);
    expect(filter(`${WEB_VALUE}0`, "> theme")).toBe(0);
    expect(filter(`${WEB_VALUE}0`, "?")).toBe(0);
    expect(webWords("  svelte runes ")).toBe("svelte runes");
    expect(webWords("/home")).toBe("/home");
  });

  test("a_person_who_matches_the_words_outranks_a_settings_page_that_only_contains_them", () => {
    const commands = commandsFor(true);
    const filter = filterFor(commands);
    const person = filter(personValue("profile", "did:plc:a"), "profile", ["Profile", "profile.example"]);
    expect(person).toBeGreaterThan(filter("Profile settings", "profile", ["avatar"]));
    expect(filter(personValue("profi", "did:plc:b"), "profi", ["Profile"])).toBeGreaterThan(0);
    expect(filter(personValue("zzz", "did:plc:a"), "zzz", ["Profile"])).toBeLessThan(person);
    expect(filter(personValue("theme", "did:plc:a"), "> theme", ["Profile"])).toBe(0);
  });

  test("a_person_matches_only_the_words_they_were_found_for", () => {
    const filter = filterFor(commandsFor(true));
    const mar = personValue("mar", "did:plc:a");
    expect(filter(mar, " mar ", ["Mar"])).toBe(2);
    expect(filter(mar, "mart", ["Mar", "Martin"])).toBe(0);
    expect(filter(mar, "ma", ["Mar"])).toBe(0);
    // Half of an emoji, as a field can hold while one is deleted.
    expect(filter(personValue("\ud83d", "did:plc:a"), "\ud83d", ["Mar"])).toBeGreaterThan(0);
  });
});
