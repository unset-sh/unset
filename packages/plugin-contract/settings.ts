// A plugin's options (manifest `settings`, lexicon sh.unset.plugin.manifest#setting): Core draws the form, keeps the
// member's values and hands them to the plugin through sh.unset.plugin.settings.read.

export type Setting =
  | { readonly key: string; readonly label: string; readonly description?: string; readonly kind: "toggle" }
  | {
      readonly key: string;
      readonly label: string;
      readonly description?: string;
      readonly kind: "text";
      readonly maxLength: number;
    }
  | {
      readonly key: string;
      readonly label: string;
      readonly description?: string;
      readonly kind: "choice";
      readonly choices: readonly string[];
    };

export type SettingValue = boolean | string;
export type SettingValues = Readonly<Record<string, SettingValue>>;

const KEY = /^[a-z][a-zA-Z0-9]{0,39}$/;
// eslint-disable-next-line no-control-regex -- the refused characters are the control characters
const PLAIN = /^[^\u0000-\u001f\u007f]+$/u;
const DEFAULT_TEXT_LENGTH = 200;

type Raw = {
  readonly key: string;
  readonly label: string;
  readonly description?: string | undefined;
  readonly kind: string;
  readonly choices?: readonly string[] | undefined;
  readonly maxLength?: number | undefined;
};

/** The settings as Core draws them, or why the first one cannot be: its index and what it must be. */
export const parseSettings = (
  raw: readonly Raw[],
): readonly Setting[] | { readonly at: number; readonly why: string } => {
  const seen = new Set<string>();
  const settings: Setting[] = [];
  for (const [at, s] of raw.entries()) {
    if (!KEY.test(s.key) || seen.has(s.key))
      return { at, why: "Each key is unique: a lowercase letter, then up to 39 of a-z, A-Z and 0-9." };
    seen.add(s.key);
    if (!PLAIN.test(s.label) || (s.description !== undefined && !PLAIN.test(s.description)))
      return { at, why: "A label, and a description if any, is one line of plain text." };
    const about = {
      key: s.key,
      label: s.label,
      ...(s.description === undefined ? {} : { description: s.description }),
    };
    const extra =
      s.kind !== "choice" && s.choices !== undefined
        ? "choices"
        : s.kind !== "text" && s.maxLength !== undefined
          ? "maxLength"
          : null;
    if (extra !== null) return { at, why: `Only a ${extra === "choices" ? "choice" : "text"} setting has ${extra}.` };
    if (s.kind === "toggle") settings.push({ ...about, kind: "toggle" });
    else if (s.kind === "text")
      settings.push({ ...about, kind: "text", maxLength: s.maxLength ?? DEFAULT_TEXT_LENGTH });
    else if (s.kind === "choice") {
      const choices = s.choices ?? [];
      if (choices.length < 2 || new Set(choices).size !== choices.length || !choices.every((c) => PLAIN.test(c)))
        return { at, why: "A choice has 2 to 12 distinct options, each one line of plain text." };
      settings.push({ ...about, kind: "choice", choices });
    } else return { at, why: "kind is toggle, text or choice." };
  }
  return settings;
};

const fallback = (setting: Setting): SettingValue =>
  setting.kind === "toggle" ? false : setting.kind === "text" ? "" : (setting.choices[0] ?? "");

const fits = (setting: Setting, value: unknown): value is SettingValue =>
  setting.kind === "toggle"
    ? typeof value === "boolean"
    : typeof value === "string" &&
      (setting.kind === "text"
        ? value.length <= setting.maxLength && (value === "" || PLAIN.test(value))
        : setting.choices.includes(value));

/**
 * The value of each setting, from what was stored: a value that no longer fits its setting (the plugin changed it in
 * a later version) and one never set take the default, and a stored key the manifest no longer names is left out.
 */
export const settingValues = (settings: readonly Setting[], stored: unknown): SettingValues => {
  const from = typeof stored === "object" && stored !== null ? (stored as Record<string, unknown>) : {};
  return Object.fromEntries(
    settings.map((s) => [s.key, Object.hasOwn(from, s.key) && fits(s, from[s.key]) ? from[s.key] : fallback(s)]),
  ) as SettingValues;
};

/** The values a member sent, each fitting its setting, or the first key that does not; one left out is its default. */
export const parseSettingValues = (
  settings: readonly Setting[],
  sent: unknown,
): { readonly ok: true; readonly values: SettingValues } | { readonly ok: false; readonly refused: string } => {
  if (typeof sent !== "object" || sent === null || Array.isArray(sent)) return { ok: false, refused: "values" };
  const values = sent as Record<string, unknown>;
  const unknown = Object.keys(values).find((key) => !settings.some((s) => s.key === key));
  if (unknown !== undefined) return { ok: false, refused: unknown };
  const bad = settings.find((s) => Object.hasOwn(values, s.key) && !fits(s, values[s.key]));
  if (bad !== undefined) return { ok: false, refused: bad.key };
  return { ok: true, values: settingValues(settings, values) };
};
