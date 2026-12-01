// The only file that reads @unset-sh/brand. Colours, fonts and the mark come from there and from nowhere else.
// A brand package this file cannot read as expected stops the import, so a broken install is seen at start-up.

import { readFileSync } from "node:fs";
import type { Theme } from "./contract/types.ts";

/** The colours a preview uses, by what they are for. */
export type Palette = {
  ground: string;
  ink: string;
  inkMuted: string;
  line: string;
  portrait: string;
};

/**
 * The generated avatar's colours, as brand's `data-generated-avatar` recipe gives them: the ground, the five inks
 * (the chart colours, by the avatar's ink number), the frame (the line colour) and the accent (the link colour).
 */
export type AvatarPalette = {
  ground: string;
  inks: Record<1 | 2 | 3 | 4 | 5, string>;
  frame: string;
  accent: string;
};

export type BrandFont = { family: string; data: Uint8Array };

/** What a template draws with: one theme's colours and mark, and the font families. */
export type Look = {
  palette: Palette;
  avatar: AvatarPalette;
  families: { display: string; mono: string };
  mark: { svg: Uint8Array; widthPerHeight: number };
};

const brandFile = (path: string) => readFileSync(new URL(import.meta.resolve(`@unset-sh/brand/${path}`)));
const brandJson = (path: string): unknown => JSON.parse(brandFile(path).toString("utf8"));

type Resolved = { themes: Record<Theme, Record<string, unknown>> };
type Contract = {
  typography: { families: { name: string; roles: string[]; assetSourceId: string }[] };
  mark: { dimensions: { ringDiameter: number; gap: number } };
  sources: { id: string; path: string }[];
};

const resolved = brandJson("resolved.json") as Resolved;
const contract = brandJson("contract.json") as Contract;

function colour(role: string, theme: Theme): string {
  const value = resolved.themes[theme]?.[`palette.${role}`];
  if (typeof value !== "string") throw new Error(`@unset-sh/brand has no ${theme} colour for palette.${role}`);
  return value;
}

function palette(theme: Theme): Palette {
  return {
    ground: colour("ground", theme),
    ink: colour("ink", theme),
    inkMuted: colour("ink-muted", theme),
    line: colour("line", theme),
    // The designs put the letter avatar one step below the ground in Light and one step above it in Dark.
    portrait: colour(theme === "light" ? "surface-sunken" : "surface-card", theme),
  };
}

function avatarPalette(theme: Theme): AvatarPalette {
  const ink = (n: number) => colour(`chart-${n}`, theme);
  return {
    ground: colour("avatar-ground", theme),
    inks: { 1: ink(1), 2: ink(2), 3: ink(3), 4: ink(4), 5: ink(5) },
    frame: colour("line", theme),
    accent: colour("link", theme),
  };
}

/** The family the brand names for a role, such as headings or code. */
function familyFor(role: string): { name: string; assetSourceId: string } {
  const family = contract.typography.families.find((candidate) => candidate.roles.includes(role));
  if (!family) throw new Error(`@unset-sh/brand names no font family for ${role}`);
  return family;
}

function font(family: { name: string; assetSourceId: string }): BrandFont {
  const source = contract.sources.find((candidate) => candidate.id === family.assetSourceId);
  if (!source) throw new Error(`@unset-sh/brand ships no font file for ${family.name}`);
  return { family: family.name, data: brandFile(source.path) };
}

// Three rings and the two gaps between them, over one ring's height.
const { ringDiameter: ring, gap } = contract.mark.dimensions;
const markWidthPerHeight = (3 * ring + 2 * gap) / ring;
if (!Number.isFinite(markWidthPerHeight) || markWidthPerHeight <= 0) {
  throw new Error("@unset-sh/brand has no usable mark geometry");
}

const display = familyFor("headings");
const mono = familyFor("code");
const families = { display: display.name, mono: mono.name };

/** The brand's own font files, one for each family. src/fonts.ts adds what they lack. */
export const fonts: BrandFont[] = [font(display), font(mono)];

// The mark is drawn in the opposite tone of the ground: the Onyx mark on Platinum, the Platinum mark on Onyx.
export const looks: Record<Theme, Look> = {
  light: {
    palette: palette("light"),
    avatar: avatarPalette("light"),
    families,
    mark: { svg: brandFile("logo/unset-mark-onyx.svg"), widthPerHeight: markWidthPerHeight },
  },
  dark: {
    palette: palette("dark"),
    avatar: avatarPalette("dark"),
    families,
    mark: { svg: brandFile("logo/unset-mark-platinum.svg"), widthPerHeight: markWidthPerHeight },
  },
};
