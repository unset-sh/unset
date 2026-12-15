import { expect, test } from "vitest";
import { settingsTitle } from "./settings.ts";

test("a_settings_page_is_titled_with_its_index_label", () => {
  expect(settingsTitle("/(app)/settings/search")).toBe("Search defaults · unset");
  expect(settingsTitle("/(app)/settings/privacy")).toBe("Privacy & visibility · unset");
});
