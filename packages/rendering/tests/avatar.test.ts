// The generated avatar, tested through the public entry. The glyphs are did:web:unset.sh's, from gallery/unset-avatar.ts.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Renderer } from "@takumi-rs/core";
import * as unset from "../gallery/unset-avatar.ts";
import {
  AVATAR_SIDE,
  type AvatarGlyph,
  type AvatarInput,
  LIMITS,
  type RenderOptions,
  renderAvatar,
} from "../src/index.ts";
import { isPng, pngSize } from "./pictures.ts";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const square: AvatarInput = { ink: unset.ink, shape: "square", glyphs: unset.square };
const circle: AvatarInput = { ink: unset.ink, shape: "circle", glyphs: unset.circle };

async function drawn(input: AvatarInput, options?: RenderOptions): Promise<Uint8Array> {
  const result = await renderAvatar(input, options);
  assert.ok(result.ok, result.ok ? "" : `${result.reason} ${result.field ?? ""}`);
  assert.equal(result.width, AVATAR_SIDE);
  return result.png;
}

async function refused(input: unknown, options?: unknown): Promise<string> {
  const result = await renderAvatar(input as AvatarInput, options as RenderOptions);
  assert.equal(result.ok, false);
  return result.ok ? "" : [result.reason, result.field].filter(Boolean).join(" ");
}

// Takumi decodes a drawing back to RGBA pixels (format "raw"), so the tests can look at single pixels.
const decoder = new Renderer({ cache: { images: "none" } });
async function pixels(png: Uint8Array): Promise<(x: number, y: number) => number[]> {
  const style = { width: AVATAR_SIDE, height: AVATAR_SIDE };
  const raw = await decoder.render(
    { type: "image", src: "drawn", style },
    { ...style, format: "raw", images: [{ src: "drawn", data: png, cache: "none" }] },
  );
  return (x, y) => [...raw.subarray((y * AVATAR_SIDE + x) * 4, (y * AVATAR_SIDE + x) * 4 + 4)];
}

const resolved = JSON.parse(readFileSync(new URL(import.meta.resolve("@unset-sh/brand/resolved.json")), "utf8")) as {
  themes: Record<string, Record<string, string>>;
};
const rgba = (hex: string) => {
  const full = hex.length === 4 ? [...hex.slice(1)].map((digit) => digit + digit).join("") : hex.slice(1);
  return [0, 2, 4].map((at) => Number.parseInt(full.slice(at, at + 2), 16)).concat(255);
};

test("each shape and theme draws a 512 x 512 PNG, the same bytes every time", async () => {
  const seen = new Set<string>();
  for (const input of [square, circle]) {
    for (const theme of ["light", "dark"] as const) {
      const png = await drawn(input, { theme });
      assert.ok(isPng(png));
      assert.deepEqual(pngSize(png), { width: AVATAR_SIDE, height: AVATAR_SIDE });
      assert.equal(sha256(await drawn(input, { theme })), sha256(png));
      seen.add(sha256(png));
    }
  }
  // Light and dark differ, and so do the circle and the square.
  assert.equal(seen.size, 4);
});

test("an avatar is drawn Light when no theme is asked for", async () => {
  assert.equal(sha256(await drawn(square)), sha256(await drawn(square, { theme: "light" })));
});

test("the ground is the brand's avatar ground, and outside the circle and the square's corners is transparent", async () => {
  for (const theme of ["light", "dark"] as const) {
    const ground = rgba(resolved.themes[theme]?.["palette.avatar-ground"] ?? "");
    for (const input of [square, circle]) {
      const at = await pixels(await drawn(input, { theme }));
      assert.deepEqual(at(0, 0), [0, 0, 0, 0], `${input.shape} ${theme} corner`);
      assert.deepEqual(at(AVATAR_SIDE / 2, 2), ground, `${input.shape} ${theme} top edge`);
    }
    // The square's corner is rounded: 64px, 10px at web's 80px.
    const at = await pixels(await drawn(square, { theme }));
    assert.deepEqual(at(10, 10), [0, 0, 0, 0]);
    assert.deepEqual(at(64, 2), ground);
  }
});

test("the ink, the frame and the accent take the brand's chart, line and link colours", async () => {
  const one = (part: AvatarGlyph["part"]): AvatarInput => ({
    ink: 3,
    shape: "square",
    glyphs: [{ x: 50, y: 50, ch: "#", part, size: 30 }],
  });
  const colours = resolved.themes.dark ?? {};
  for (const [part, role] of [
    ["ink", "chart-3"],
    ["frame", "line"],
    ["accent", "link"],
  ] as const) {
    const at = await pixels(await drawn(one(part), { theme: "dark" }));
    const wanted = rgba(colours[`palette.${role}`] ?? "").join();
    const middle = Array.from({ length: 200 * 200 }, (_, i) => at(156 + (i % 200), 156 + Math.floor(i / 200)));
    assert.ok(
      middle.some((pixel) => pixel.join() === wanted),
      part,
    );
  }
});

/**
 * The box around every pixel that is not the ground, and its centre. It looks 40px in from the edges, past the
 * blended pixels of the square's rounded corners.
 */
async function inkBox(png: Uint8Array) {
  const at = await pixels(png);
  const ground = at(AVATAR_SIDE / 2, 2).join();
  let [left, top, right, bottom] = [AVATAR_SIDE, AVATAR_SIDE, -1, -1];
  for (let y = 40; y < AVATAR_SIDE - 40; y++) {
    for (let x = 40; x < AVATAR_SIDE - 40; x++) {
      if (at(x, y).join() === ground) continue;
      [left, top, right, bottom] = [Math.min(left, x), Math.min(top, y), Math.max(right, x), Math.max(bottom, y)];
    }
  }
  return { width: right - left + 1, height: bottom - top + 1, x: (left + right + 1) / 2, y: (top + bottom + 1) / 2 };
}

test("a glyph turns about its centre: a dash turned 90 degrees stands upright where it lay", async () => {
  const dash = (rotate?: number): AvatarInput => ({
    ink: 1,
    shape: "square",
    glyphs: [{ x: 50, y: 50, ch: "─", part: "ink", size: 30, ...(rotate !== undefined && { rotate }) }],
  });
  const flat = await inkBox(await drawn(dash()));
  const upright = await inkBox(await drawn(dash(90)));
  assert.ok(flat.width > 3 * flat.height, `flat ${JSON.stringify(flat)}`);
  assert.ok(upright.height > 3 * upright.width, `upright ${JSON.stringify(upright)}`);
  assert.ok(Math.abs(upright.height - flat.width) <= 2 && Math.abs(upright.width - flat.height) <= 2);
  // The turn is about the glyph's point (256, 256), not the dash's own centre, which sits a little off it: a
  // quarter turn takes the dash's centre (x, y) to (512 - y, x), and a half turn to (512 - x, 512 - y).
  const near = (a: number, b: number) => Math.abs(a - b) <= 1;
  const middle = AVATAR_SIDE / 2;
  assert.ok(near(upright.x, 2 * middle - flat.y) && near(upright.y, flat.x), JSON.stringify({ flat, upright }));
  const half = await inkBox(await drawn(dash(180)));
  assert.ok(near(half.x, 2 * middle - flat.x) && near(half.y, 2 * middle - flat.y), JSON.stringify({ flat, half }));
});

test("a glyph sits where web's text-anchor middle and dy .35em put it", async () => {
  // Measured against Chrome drawing web's SVG at 512px with the same font (2026-12-01): the whole avatar lines up
  // within half a pixel. There a "+" of size 20 centred on (25, 75) inks from 103 to 152 across and 362 to 410 down,
  // its centre 2.5px below the point, because .35em is not quite the middle of the font's ascent and descent.
  const glyph = { x: 25, y: 75, ch: "+", part: "ink", size: 20 } as const;
  const plus = await inkBox(await drawn({ ink: 1, shape: "square", glyphs: [glyph] }));
  assert.ok(Math.abs(plus.x - 128) <= 1 && Math.abs(plus.y - 386.5) <= 1, JSON.stringify(plus));
});

test("an input that @unset-sh/avatar could not have laid out is refused, with the field", async () => {
  const glyph = { x: 50, y: 50, ch: "#", part: "ink", size: 10 };
  const with_ = (change: Record<string, unknown>) => ({ ink: 1, shape: "circle", glyphs: [{ ...glyph, ...change }] });
  assert.equal(await refused(null), "invalid-input input");
  assert.equal(await refused({ ...with_({}), ink: 0 }), "invalid-input ink");
  assert.equal(await refused({ ...with_({}), ink: 6 }), "invalid-input ink");
  assert.equal(await refused({ ...with_({}), ink: 2.5 }), "invalid-input ink");
  assert.equal(await refused({ ...with_({}), shape: "hexagon" }), "invalid-input shape");
  assert.equal(await refused({ ...with_({}), glyphs: [] }), "invalid-input glyphs");
  assert.equal(await refused({ ...with_({}), glyphs: "#" }), "invalid-input glyphs");
  const many = Array.from({ length: LIMITS.avatar.glyphs + 1 }, () => glyph);
  assert.equal(await refused({ ...with_({}), glyphs: many }), "input-too-large glyphs");
  const holed: unknown[] = [glyph];
  holed[2] = glyph;
  assert.equal(await refused({ ...with_({}), glyphs: holed }), "invalid-input glyphs[1]");
  for (const ch of ["", "##", "A", "<", "\u{1F331}", 35]) {
    assert.equal(await refused(with_({ ch })), "invalid-input glyphs[0].ch", String(ch));
  }
  assert.equal(await refused(with_({ part: "fill" })), "invalid-input glyphs[0].part");
  for (const x of [-0.1, 100.1, Number.NaN, Number.POSITIVE_INFINITY, "50"]) {
    assert.equal(await refused(with_({ x })), "invalid-input glyphs[0].x", String(x));
    assert.equal(await refused(with_({ y: x })), "invalid-input glyphs[0].y", String(x));
  }
  for (const size of [0, -1, LIMITS.avatar.glyphSize + 0.1]) {
    assert.equal(await refused(with_({ size })), "invalid-input glyphs[0].size", String(size));
  }
  for (const rotate of [-1, 360, Number.NaN, "90"]) {
    assert.equal(await refused(with_({ rotate })), "invalid-input glyphs[0].rotate", String(rotate));
  }
  assert.equal(await refused(with_({}), { theme: "sepia" }), "invalid-input options.theme");
});

test("every character ascii-framed-v1 lays out is drawn", async () => {
  const glyphs = LIMITS.avatar.characters.map((ch, i) => ({
    x: 10 + (i % 8) * 11,
    y: 20 + Math.floor(i / 8) * 30,
    ch,
    part: "ink" as const,
    size: 10,
  }));
  await drawn({ ink: 1, shape: "square", glyphs });
  await drawn({
    ink: 1,
    shape: "square",
    glyphs: [{ x: 0, y: 100, ch: "#", part: "ink", size: LIMITS.avatar.glyphSize }],
  });
});
