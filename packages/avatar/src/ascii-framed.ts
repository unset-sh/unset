// The generated avatar `ascii-framed-v1`: a mirrored field of ASCII symbols drawn from a member's DID, shown wherever
// the member has no picture. Ported from the avatar design handoff's reference/ascii-framed-v1.ts (Alex, 2026-12-01).
// The seed, the generator and the order of its draws are the spec: the same DID gives the same avatar on every page,
// device and server, and ascii-framed.test.ts pins fixed DIDs so a change cannot slip through. A future v2 gets its own
// version prefix and never changes a v1 avatar. Colours are brand's (the `data-generated-avatar` recipe); this module
// only says which glyph goes where and which of the five inks it uses.
//
// One build per DID; the shape is a drawing choice: a person's avatar is a circle, a community's a square, and the
// symbols, ink and accents are the same in both. Changes from the reference, both Alex's (2026-12-01): 16 symbols
// rather than 8, so fewer avatars look alike; and the small field (below 24px) is the centre of the full one rather
// than a separate draw, so a mention matches the profile it names.
import { sha256 } from "@noble/hashes/sha2.js";

const VERSION = "ascii-framed-v1";
const SYMBOLS = ["#", "+", "*", "%", "&", "@", "=", "x", "$", "~", "^", "o", "?", "!", "/", "\\"] as const;
/** The right half mirrors the left, so a slanted symbol turns round. */
const MIRROR: Readonly<Record<string, string>> = { "/": "\\", "\\": "/" };
const FIELD = 5;
const INKS = 5;
/** Below this many pixels the avatar draws its small field (3×3), which stays crisp. */
export const SMALL_BELOW = 24;

/** A field cell: a symbol, in the ink or the accent colour, or null for a dim dot. */
export type Cell = { readonly ch: string; readonly accent: boolean } | null;

export interface Avatar {
  /** Which of the five inks (1 to 5, brand's chart colours) the symbols use. */
  readonly ink: number;
  /** The mirrored field, 5×5, or its centre 3×3 when small. */
  readonly field: readonly (readonly Cell[])[];
}

export type Shape = "circle" | "square";

/** One glyph to draw in a 100×100 view box, centred on (x, y). */
export interface Glyph {
  readonly x: number;
  readonly y: number;
  readonly ch: string;
  readonly part: "frame" | "accent" | "ink";
  readonly size: number;
  /** Degrees, about (x, y): the circle's ring turns each dash along it. */
  readonly rotate?: number;
}

/** sfc32, seeded from the first 128 bits of SHA-256("ascii-framed-v1|" + did). */
function generator(did: string): () => number {
  const digest = sha256(new TextEncoder().encode(`${VERSION}|${did}`));
  const view = new DataView(digest.buffer, digest.byteOffset, digest.byteLength);
  let a = view.getUint32(0);
  let b = view.getUint32(4);
  let c = view.getUint32(8);
  let d = view.getUint32(12);
  return () => {
    a |= 0;
    b |= 0;
    c |= 0;
    d |= 0;
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
}

/**
 * The member's avatar from their DID, never their handle (handles change). The draws: the ink, then each field row,
 * the left half and the centre column from left to right: a roll above 0.4 makes a symbol (then a roll for which one,
 * then the accent roll, above 0.85), otherwise a dot. The right half mirrors the left.
 */
export function avatarFor(did: string, small = false): Avatar {
  const r = generator(did);
  const ink = Math.floor(r() * INKS) + 1;
  const half = Math.ceil(FIELD / 2);
  const field: Cell[][] = [];
  for (let y = 0; y < FIELD; y++) {
    const row: Cell[] = [];
    for (let x = 0; x < half; x++) {
      let cell: Cell = null;
      if (r() > 0.4) {
        const ch = SYMBOLS[Math.floor(r() * SYMBOLS.length)] ?? "#";
        cell = { ch, accent: r() > 0.85 };
      }
      row[x] = cell;
      // The centre column is its own mirror image.
      if (x < FIELD - 1 - x) row[FIELD - 1 - x] = cell === null ? null : { ...cell, ch: MIRROR[cell.ch] ?? cell.ch };
    }
    field.push(row);
  }
  return { ink, field: small ? field.slice(1, 4).map((row) => row.slice(1, 4)) : field };
}

function fieldGlyph(cell: Cell, x: number, y: number, size: number): Glyph {
  if (cell === null) return { x, y, ch: "·", part: "frame", size };
  return { x, y, ch: cell.ch, part: cell.accent ? "accent" : "ink", size };
}

function frameChar(x: number, y: number, last: number): string | undefined {
  const top = y === 0;
  const bottom = y === last;
  const left = x === 0;
  const right = x === last;
  if (top && left) return "┌";
  if (top && right) return "┐";
  if (bottom && left) return "└";
  if (bottom && right) return "┘";
  if (top || bottom) return "─";
  if (left || right) return "│";
  return undefined;
}

/** Where each glyph sits in a 100×100 view box: the field inside a box-drawing frame (square) or a ring of dashes (circle). */
export function glyphsOf(avatar: Avatar, shape: Shape): Glyph[] {
  const n = avatar.field.length;
  const small = n < FIELD;
  const glyphs: Glyph[] = [];
  if (shape === "square") {
    const cells = n + 2;
    const cell = 100 / cells;
    for (let y = 0; y < cells; y++) {
      for (let x = 0; x < cells; x++) {
        const cx = (x + 0.5) * cell;
        const cy = (y + 0.5) * cell;
        const frame = frameChar(x, y, cells - 1);
        glyphs.push(
          frame === undefined
            ? fieldGlyph(avatar.field[y - 1]?.[x - 1] ?? null, cx, cy, cell * 0.95)
            : { x: cx, y: cy, ch: frame, part: "frame", size: cell * 0.95 },
        );
      }
    }
    return glyphs;
  }
  // The circle (design 5d): the field scaled into a centred square, inside a ring of dashes on radius 44, each turned
  // along the ring, starting at the top.
  const side = small ? 52 : 62;
  const offset = (100 - side) / 2;
  const cell = side / n;
  avatar.field.forEach((row, y) =>
    row.forEach((c, x) =>
      glyphs.push(fieldGlyph(c, offset + (x + 0.5) * cell, offset + (y + 0.5) * cell, cell * 0.95)),
    ),
  );
  const dashes = small ? 16 : 28;
  for (let i = 0; i < dashes; i++) {
    const angle = (i / dashes) * Math.PI * 2 - Math.PI / 2;
    glyphs.push({
      x: 50 + 44 * Math.cos(angle),
      y: 50 + 44 * Math.sin(angle),
      ch: "─",
      part: "frame",
      size: small ? 14 : 11,
      rotate: (i / dashes) * 360,
    });
  }
  return glyphs;
}
