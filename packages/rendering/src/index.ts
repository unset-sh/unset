// @unset-sh/rendering: supplied data in, a preview image or an avatar out. This is the only public entry.

import { readFileSync } from "node:fs";
import { AVATAR_SIDE, HEIGHT, LIMITS, WIDTH } from "./contract/limits.ts";
import { type ParsedPreview, parseAvatarInput, parseInput } from "./contract/parse.ts";
import type { CheckedPicture } from "./contract/picture.ts";
import type { AvatarInput, AvatarResult, PreviewInput, RenderOptions, RenderResult, Theme } from "./contract/types.ts";
import { fonts } from "./fonts.ts";
import { draw, inspectPicture } from "./render.ts";
import { avatar } from "./templates/avatar.ts";
import { compose } from "./templates/compose.ts";

export type {
  ArticlePreview,
  AvatarGlyph,
  AvatarInput,
  AvatarResult,
  FailureReason,
  Person,
  Picture,
  PostPreview,
  PreviewInput,
  ProfilePreview,
  RenderFailure,
  RenderOptions,
  RenderResult,
  Theme,
} from "./contract/types.ts";
export { AVATAR_SIDE, HEIGHT, LIMITS, WIDTH };

const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  version: string;
};

/** This package's version. Same input and same version give the same image, so it belongs in a cache key. */
export const version: string = packageJson.version;

function pictureOf(preview: ParsedPreview): { picture: CheckedPicture; field: string } | undefined {
  if (preview.kind === "profile" && preview.person.picture)
    return { picture: preview.person.picture, field: "picture" };
  if (preview.kind === "post" && preview.author.picture)
    return { picture: preview.author.picture, field: "author.picture" };
  return undefined;
}

async function render(preview: ParsedPreview, theme: Theme | undefined): Promise<RenderResult> {
  const signal = AbortSignal.timeout(LIMITS.renderMs);
  const supplied = pictureOf(preview);
  if (supplied) {
    const problem = await inspectPicture(supplied.picture, fonts, signal);
    if (problem) return { ok: false, reason: problem, field: supplied.field };
  }
  const png = await draw(compose(preview, theme), { width: WIDTH, height: HEIGHT }, fonts, preview.lang, signal);
  if (png === "text-not-covered") return { ok: false, reason: "text-not-covered" };
  return { ok: true, png, width: WIDTH, height: HEIGHT };
}

/**
 * Draws the preview image for a profile, a post or an article.
 *
 * It never throws and never reaches outside the process: no network, no environment, and no file except the
 * fonts and artwork that ship in this package and in @unset-sh/brand. When no image can be drawn, the result
 * says why, and the app shows its default image.
 */
export async function renderPreview(input: PreviewInput, options?: RenderOptions): Promise<RenderResult> {
  const parsed = parseInput(input, options);
  if (!parsed.ok) return parsed;
  try {
    return await render(parsed.preview, parsed.theme);
  } catch {
    return { ok: false, reason: "render-failed" };
  }
}

/**
 * Draws a generated avatar as a 512 x 512 PNG, for an app to store where a picture is expected. The app lays it out
 * with @unset-sh/avatar: `avatarFor(did)` gives the ink, and `glyphsOf(avatar, shape)` the glyphs. Left out, the
 * theme is Light.
 *
 * Like `renderPreview`, it never throws and never reaches outside the process. A glyph list that is not one
 * @unset-sh/avatar could lay out is refused with the field that is wrong.
 */
export async function renderAvatar(input: AvatarInput, options?: RenderOptions): Promise<AvatarResult> {
  const parsed = parseAvatarInput(input, options);
  if (!parsed.ok) return parsed;
  try {
    const tree = avatar(parsed.avatar, parsed.theme);
    const side = { width: AVATAR_SIDE, height: AVATAR_SIDE };
    const png = await draw(tree, side, fonts, undefined, AbortSignal.timeout(LIMITS.renderMs));
    if (png === "text-not-covered") return { ok: false, reason: "text-not-covered" };
    return { ok: true, png, width: AVATAR_SIDE, height: AVATAR_SIDE };
  } catch {
    return { ok: false, reason: "render-failed" };
  }
}
