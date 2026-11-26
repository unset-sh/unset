// The themes a member can choose (Settings › Appearance, and the command palette's Theme). Brand draws each one:
// dark is its default, light its `[data-theme="light"]` and system follows the device (packages/brand README).
export const THEMES = [
  { value: "dark", label: "Dark" },
  { value: "light", label: "Light" },
  { value: "system", label: "System" },
] as const;

export type Theme = (typeof THEMES)[number]["value"];

export const isTheme = (value: unknown): value is Theme => THEMES.some((theme) => theme.value === value);
