// What a member chose in Settings › Accessibility for this browser. The choices travel as one `__Host-access` cookie,
// a dot-separated list of these words, and reach the page as the html element's data-access, which brand's recipes
// read (packages/brand/src/recipes.css). Anything else in the cookie is no choice.
export const TEXT_SIZES = [
  { value: "default", label: "Default", hint: "The size Unset is designed at" },
  { value: "text-large", label: "Large", hint: "Text and spacing one eighth bigger" },
  { value: "text-larger", label: "Larger", hint: "Text and spacing one quarter bigger" },
] as const;

export type TextSize = (typeof TEXT_SIZES)[number]["value"];

export type Access = Readonly<{
  reduceMotion: boolean;
  textSize: TextSize;
  moreContrast: boolean;
  readAloud: boolean;
  hideCounts: boolean;
}>;

export const NO_ACCESS_CHOICES: Access = {
  reduceMotion: false,
  textSize: "default",
  moreContrast: false,
  readAloud: false,
  hideCounts: false,
};

const WORDS = new Set(["reduce-motion", "text-large", "text-larger", "more-contrast", "read-aloud", "hide-counts"]);

/** The cookie's words as choices; a cookie with any unknown word, or none, is no choice at all. */
export function accessOf(value: string | undefined): Access {
  if (value === undefined || value === "") return NO_ACCESS_CHOICES;
  const words = value.split(".");
  if (!words.every((word) => WORDS.has(word))) return NO_ACCESS_CHOICES;
  return {
    reduceMotion: words.includes("reduce-motion"),
    textSize: words.includes("text-larger") ? "text-larger" : words.includes("text-large") ? "text-large" : "default",
    moreContrast: words.includes("more-contrast"),
    readAloud: words.includes("read-aloud"),
    hideCounts: words.includes("hide-counts"),
  };
}

/** The choices as words: dot-joined in the cookie, space-joined on the html element's data-access. */
export function accessWords(access: Access): string[] {
  return [
    access.reduceMotion ? "reduce-motion" : null,
    access.textSize === "default" ? null : access.textSize,
    access.moreContrast ? "more-contrast" : null,
    access.readAloud ? "read-aloud" : null,
    access.hideCounts ? "hide-counts" : null,
  ].filter((word) => word !== null);
}

export const isTextSize = (value: unknown): value is TextSize => TEXT_SIZES.some((size) => size.value === value);
