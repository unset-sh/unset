// What the palette offers each caller, and how a typed prefix narrows it.
import { describe, expect, test } from "vitest";
import { type Command, commandsFor, GROUPS, matches, parseQuery, PREFIXES, rowsFor } from "./commands.ts";
import { SETTINGS_PAGES } from "./settings.ts";
import { THEMES } from "#lib/theme.ts";

describe("commandsFor", () => {
  test("a_visitor_can_go_home_or_sign_in_and_run_nothing", () => {
    const commands = commandsFor(false);
    expect(commands.map((c) => c.id)).toEqual(["home", "sign-in"]);
    expect(commands.every((c) => c.group === "goto")).toBe(true);
  });

  test("a_member_gets_home_settings_theme_and_sign_out", () => {
    expect(commandsFor(true).map((c) => [c.id, c.group])).toEqual([
      ["home", "goto"],
      ["settings", "goto"],
      ["theme", "do"],
      ["sign-out", "do"],
    ]);
  });

  test("settings_opens_every_settings_page", () => {
    const settings = commandsFor(true).find((c) => c.id === "settings");
    const items = settings !== undefined && "items" in settings ? settings.items : [];
    expect(items.map((c) => ("route" in c ? c.route : null))).toEqual(SETTINGS_PAGES.map((p) => p.route));
  });

  test("commands_post_to_their_own_routes", () => {
    const posts = commandsFor(true).flatMap((c) => ("action" in c ? [[c.id, c.action]] : []));
    expect(posts).toEqual([
      ["theme", "/settings/appearance"],
      ["sign-out", "/logout"],
    ]);
  });

  test("theme_offers_exactly_the_themes_appearance_accepts", () => {
    const theme = commandsFor(true).find((c) => c.id === "theme");
    expect(theme !== undefined && "choose" in theme && theme.choose).toEqual({ field: "theme", choices: THEMES });
  });
});

describe("rowsFor", () => {
  const commands: readonly Command[] = commandsFor(true);

  test("with_no_text_menus_stay_closed", () => {
    expect(rowsFor(commands, "").map((r) => r.label)).toEqual(["Home", "Settings", "Theme", "Sign out"]);
  });

  test("a_page_inside_a_menu_is_found_by_its_path", () => {
    expect(rowsFor(commands, "priv").map((r) => r.label)).toEqual(["Settings › Privacy"]);
    expect(rowsFor(commands, "settings").map((r) => r.label)).toEqual(["Settings"]);
  });

  test("a_path_walks_into_a_menu", () => {
    expect(rowsFor(commands, "settings/profile").map((r) => r.label)).toEqual(["Settings › Profile"]);
    expect(rowsFor(commands, "set/").map((r) => r.label)).toEqual(SETTINGS_PAGES.map((p) => `Settings › ${p.label}`));
    expect(rowsFor(commands, "home/")).toEqual([]);
    expect(rowsFor(commands, "/profile")).toEqual([]);
  });

  test("the_go_to_prefix_then_a_path", () => {
    const { text } = parseQuery("/settings/appearance");
    expect(rowsFor(commands, text).map((r) => r.command.id)).toEqual(["settings-appearance"]);
  });
});

describe("parseQuery", () => {
  test("slash_goes_to_pages_and_arrow_runs_commands", () => {
    expect(parseQuery("/prof")).toEqual({ group: "goto", text: "prof" });
    expect(parseQuery(">theme")).toEqual({ group: "do", text: "theme" });
    expect(parseQuery("> ")).toEqual({ group: "do", text: "" });
  });

  test("no_prefix_searches_every_group", () => {
    expect(parseQuery("  sign ")).toEqual({ text: "sign" });
  });

  test("a_prefix_not_built_yet_is_plain_text", () => {
    expect(parseQuery("@alex")).toEqual({ text: "@alex" });
  });

  test("every_group_shows_the_prefix_that_narrows_to_it", () => {
    for (const group of GROUPS) expect(PREFIXES[group.prefix]).toBe(group.id);
  });
});

describe("matches", () => {
  test("matches_a_label_or_keyword_ignoring_case", () => {
    const item = { label: "Theme", keywords: ["dark"] };
    expect(matches(item, "THE")).toBe(true);
    expect(matches(item, "dark")).toBe(true);
    expect(matches(item, "light")).toBe(false);
    expect(matches(item, "")).toBe(true);
  });
});

describe("aliases", () => {
  test("dark_mode_finds_theme", () => {
    const theme = commandsFor(true).find((c) => c.id === "theme");
    expect(theme !== undefined && matches(theme, "dark mode")).toBe(true);
  });
});
