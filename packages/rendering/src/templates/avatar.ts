// The generated avatar (ascii-framed-v1) as a picture, drawn like web's generated-avatar.svelte with brand's
// `data-generated-avatar` recipe: the glyphs in the mono family at weight 600 on the avatar ground, each centred on
// its point, a square with rounded corners or a circle. The glyphs come laid out by @unset-sh/avatar; this file only
// scales them from the 100 x 100 view box to the canvas and colours them.

import { type Look, looks } from "../brand.ts";
import { AVATAR_SIDE } from "../contract/limits.ts";
import type { ParsedAvatar } from "../contract/parse.ts";
import type { AvatarGlyph, Theme } from "../contract/types.ts";
import { box, type Node, text } from "../layout/tree.ts";

const SCALE = AVATAR_SIDE / 100;

/** Web's corner at 64px and up is 10px; drawn at 80px, that is an eighth of the side. */
const SQUARE_CORNER = AVATAR_SIDE * (10 / 80);

/**
 * Each glyph sits in a box two of its sizes wide and high, centred on its point, with its one line as high as the
 * box: the line's baseline then falls where the font's ascent and descent put it about the centre, which for the
 * mono family is close to web's `dy=".35em"` (tests/avatar.test.ts checks the drawing). The box is roomy so no
 * glyph is cut at its edge.
 */
function glyph(look: Look, ink: string, { x, y, ch, part, size, rotate }: AvatarGlyph): Node {
  const side = 2 * size * SCALE;
  const colour = part === "ink" ? ink : part === "frame" ? look.avatar.frame : look.avatar.accent;
  return text(ch, {
    position: "absolute",
    left: x * SCALE - side / 2,
    top: y * SCALE - side / 2,
    width: side,
    family: look.families.mono,
    weight: 600,
    size: size * SCALE,
    lineHeight: 2,
    colour,
    maxLines: 1,
    centred: true,
    ...(rotate !== undefined && { rotate }),
  });
}

/** Designed in both themes; drawn Light when none is asked for. */
export const theme: Theme = "light";

export function avatar(parsed: ParsedAvatar, chosen: Theme | undefined): Node {
  const look = looks[chosen ?? theme];
  const ink = look.avatar.inks[parsed.ink];
  return box(
    {
      position: "relative",
      width: AVATAR_SIDE,
      height: AVATAR_SIDE,
      backgroundColor: look.avatar.ground,
      borderRadius: parsed.shape === "circle" ? AVATAR_SIDE / 2 : SQUARE_CORNER,
      clip: true,
    },
    parsed.glyphs.map((each) => glyph(look, ink, each)),
  );
}
