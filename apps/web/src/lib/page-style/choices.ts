// The looks a member can give their page (the `style` of sh.unset.actor.page); brand's recipes draw each one from its data attributes.
export const ACCENTS = [
  { value: "default", label: "unset teal" },
  { value: "blue", label: "Blue" },
  { value: "violet", label: "Violet" },
  { value: "rose", label: "Rose" },
  { value: "orange", label: "Orange" },
  { value: "green", label: "Green" },
] as const;

export const TYPOGRAPHY = [
  { value: "default", label: "Grotesk", hint: "unset's own face throughout" },
  {
    value: "editorial",
    label: "Editorial",
    hint: "Serif headings, clean text",
  },
  { value: "classic", label: "Classic", hint: "Serif throughout, like a book" },
  { value: "mono", label: "Typewriter", hint: "Monospaced headings" },
  { value: "system", label: "Your device", hint: "The face your device uses" },
] as const;

export type Accent = (typeof ACCENTS)[number]["value"];
export type Typography = (typeof TYPOGRAPHY)[number]["value"];
export type PageStyle = Readonly<{ accent: Accent; typography: Typography }>;

export const DEFAULT_STYLE: PageStyle = {
  accent: "default",
  typography: "default",
};

export const isAccent = (value: unknown): value is Accent => ACCENTS.some((choice) => choice.value === value);
export const isTypography = (value: unknown): value is Typography =>
  TYPOGRAPHY.some((choice) => choice.value === value);

/** The attributes brand's recipes read, on the element that holds the page. */
export const styleAttributes = (style: PageStyle | null | undefined) => ({
  "data-page-accent": style?.accent ?? DEFAULT_STYLE.accent,
  "data-page-type": style?.typography ?? DEFAULT_STYLE.typography,
});
