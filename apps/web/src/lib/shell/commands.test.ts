// The commands the palette exposes without opening another view.
import { describe, expect, test } from "vitest";
import { commandsFor } from "./commands.ts";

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
      "/(app)/settings/appearance",
      "/(app)/settings/security",
      "/(app)/settings/devices",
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
