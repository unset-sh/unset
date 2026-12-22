// The themes a member can choose (Settings › Appearance, and the command palette's Theme). Brand draws each one:
// dark its default tokens, light its `[data-theme="light"]` and system follows the device (packages/brand README).
// Anyone who has not chosen, signed-out visitors included, gets the device's preference.
export const THEMES = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
] as const;

export type Theme = (typeof THEMES)[number]["value"];

const DEFAULT_THEME: Theme = "system";

export const isTheme = (value: unknown): value is Theme => THEMES.some((theme) => theme.value === value);

export const themeOr = (value: unknown): Theme => (isTheme(value) ? value : DEFAULT_THEME);

/** Puts a saved theme on the open page, as the gate draws it on the next one (hooks.server.ts `themed`). */
export function wearTheme(theme: Theme): void {
  document.documentElement.dataset["theme"] = theme;
  document
    .querySelector('meta[name="color-scheme"]')
    ?.setAttribute("content", theme === "system" ? "light dark" : theme);
}
