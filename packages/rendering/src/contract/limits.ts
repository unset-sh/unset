// Hard limits. Text over a limit is refused, not cut: cutting for looks is the templates' job, and these exist so
// that no input can make a render slow or large.

export const WIDTH = 1200;
export const HEIGHT = 630;
/** The generated avatar's side, in pixels: a square PNG. */
export const AVATAR_SIDE = 512;

export const LIMITS = {
  /** Longest Unicode BCP 47 locale identifier, in UTF-16 code units. */
  lang: 255,
  /** Longest text per field, in UTF-16 code units, before cleaning. */
  text: {
    name: 640,
    handle: 253,
    bio: 2560,
    eyebrow: 120,
    label: 120,
    postText: 3000,
    title: 600,
    excerpt: 2560,
  },
  /** Largest picture file. */
  pictureBytes: 4 * 1024 * 1024,
  /** Longest picture side in pixels, read from the file's header before it is decoded. */
  pictureSide: 4096,
  /** A generated avatar, drawn from glyphs the caller laid out with @unset-sh/avatar's `glyphsOf`. */
  avatar: {
    /** Most glyphs: a square lays out 49 and a circle 53 (a 5 x 5 field and a ring of 28 dashes). */
    glyphs: 64,
    /** Largest glyph size, in the 100 x 100 view box. A square's glyphs are 13.6 and a circle's 11.8. */
    glyphSize: 30,
    /**
     * Every character a glyph may be: ascii-framed-v1's 16 symbols, the dot of an empty cell, and the box-drawing
     * frame and ring (packages/avatar/src/ascii-framed.ts).
     */
    characters: [
      "#",
      "+",
      "*",
      "%",
      "&",
      "@",
      "=",
      "x",
      "$",
      "~",
      "^",
      "o",
      "?",
      "!",
      "/",
      "\\",
      "·",
      "┌",
      "┐",
      "└",
      "┘",
      "─",
      "│",
    ],
  },
  /** Longest time one render may take. */
  renderMs: 5000,
} as const;
