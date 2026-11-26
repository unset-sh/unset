// What the palette offers each caller, and how a typed prefix narrows it.
import { describe, expect, test } from "vitest";
import { commandsFor, GROUPS, matches, parseQuery, PREFIXES } from "./commands.ts";
import { SETTINGS_PAGES } from "./settings.ts";
import { THEMES } from "#lib/theme.ts";

describe("commandsFor", () => {
  test("a_visitor_can_go_home_or_sign_in_and_run_nothing", () => {
    const commands = commandsFor(false);
    expect(commands.map((c) => c.id)).toEqual(["home", "sign-in"]);
    expect(commands.every((c) => c.group === "goto")).toBe(true);
  });

  test("a_member_gets_every_settings_page_theme_and_sign_out", () => {
    const commands = commandsFor(true);
    const routes = commands.flatMap((c) => (c.group === "goto" ? [c.route] : []));
    expect(routes).toEqual(["/(app)", ...SETTINGS_PAGES.map((p) => p.route)]);
    const actions = commands.flatMap((c) => (c.group === "do" ? [c] : []));
    expect(actions.map((a) => [a.id, a.action])).toEqual([
      ["theme", "/settings/appearance"],
      ["sign-out", "/logout"],
    ]);
  });

  test("theme_offers_exactly_the_themes_appearance_accepts", () => {
    const theme = commandsFor(true).find((c) => c.id === "theme");
    expect(theme?.group === "do" && theme.choose).toEqual({ field: "theme", choices: THEMES });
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
