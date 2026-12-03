// The contract between an app and the toolkit. The app decides what is shown; these types are all it can say.

/** A picture as bytes the app has already processed and is allowed to show. There is no field for an address. */
export type Picture = {
  bytes: Uint8Array;
  mediaType: "image/jpeg" | "image/png" | "image/webp";
};

/** A person as shown on a preview. `handle` comes without the leading at sign; the template adds it. */
export type Person = {
  name: string;
  handle: string;
  picture?: Picture;
};

export type ProfilePreview = Person & {
  kind: "profile";
  bio?: string;
  /** The small line above the name, for example "Meet Mika". Left out, the line stays empty. */
  eyebrow?: string;
  /** Unicode BCP 47 locale accepted by Intl.getCanonicalLocales, at most 255 code units. */
  lang?: string;
};

export type PostPreview = {
  kind: "post";
  author: Person;
  text: string;
  /** Unicode BCP 47 locale accepted by Intl.getCanonicalLocales, at most 255 code units. */
  lang?: string;
};

export type ArticlePreview = {
  kind: "article";
  author: { name: string };
  title: string;
  excerpt?: string;
  /** The small line above the title, for example "Essay · 4 min read". Left out, the line stays empty. */
  label?: string;
  /** Unicode BCP 47 locale accepted by Intl.getCanonicalLocales, at most 255 code units. */
  lang?: string;
};

export type PreviewInput = ProfilePreview | PostPreview | ArticlePreview;

export type Theme = "dark" | "light";

/**
 * One glyph of a generated avatar, as @unset-sh/avatar's `glyphsOf` lays it out: a character centred on (x, y) in
 * a 100 x 100 view box, `size` high, turned `rotate` degrees about its centre. `ink` glyphs take the avatar's ink,
 * `frame` glyphs (the frame, the ring and the dots) the line colour, and `accent` glyphs the link colour.
 */
export type AvatarGlyph = {
  x: number;
  y: number;
  ch: string;
  part: "ink" | "frame" | "accent";
  size: number;
  rotate?: number;
};

/** A generated avatar: @unset-sh/avatar's `avatarFor(did).ink` and `glyphsOf(avatar, shape)`, with that shape. */
export type AvatarInput = {
  /** Which of the brand's five chart colours the symbols use, 1 to 5. */
  ink: number;
  shape: "circle" | "square";
  glyphs: AvatarGlyph[];
};

export type RenderOptions = {
  /** Left out, each template uses the theme it was designed in, and an avatar is drawn Light. */
  theme?: Theme;
};

/**
 * Why no image was drawn. The app shows its default image instead.
 *
 * - `invalid-input`: a field is missing, empty or of the wrong type.
 * - `input-too-large`: a text, a picture or an avatar's glyph list is over a hard limit in `LIMITS`.
 * - `picture-unreadable`: the picture is not a JPEG, PNG or WebP file that decodes.
 * - `text-not-covered`: the text holds a character no bundled font can draw.
 * - `render-failed`: the renderer failed or ran out of time.
 */
export type FailureReason =
  "invalid-input" | "input-too-large" | "picture-unreadable" | "text-not-covered" | "render-failed";

/** A failure names the reason and the input field, never the field's content. */
export type RenderFailure = { ok: false; reason: FailureReason; field?: string };

export type RenderResult = { ok: true; png: Uint8Array; width: 1200; height: 630 } | RenderFailure;

/** A 512 x 512 PNG. A square avatar has rounded corners and a circle is round; outside them is transparent. */
export type AvatarResult = { ok: true; png: Uint8Array; width: 512; height: 512 } | RenderFailure;
