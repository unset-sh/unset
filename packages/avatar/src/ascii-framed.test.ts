// The avatar is a spec: these fixed DIDs pin it, so any change to the seed, the generator or the order of draws fails
// here. The draws were checked against the design handoff's reference/ascii-framed-v1.ts (20,000 random DIDs, no
// difference while the reference's 8 symbols were in use). An accent symbol is shown in brackets, a dot as ·.
import { describe, expect, test } from "bun:test";
import { type Avatar, avatarFor, glyphsOf } from "./ascii-framed.ts";

function show(avatar: Avatar): string[] {
  return [
    `ink ${avatar.ink}`,
    ...avatar.field.map((row) =>
      row.map((cell) => (cell === null ? "·" : cell.accent ? `[${cell.ch}]` : cell.ch)).join(" "),
    ),
  ];
}

const FIXED: [did: string, field: string[]][] = [
  [
    "did:plc:ewvi7nxzyoun6zhxrhs64oiz",
    ["ink 4", "· / ! \\ ·", "/ · [^] · \\", "[!] o · o [!]", "· ! = ! ·", "· = # = ·"],
  ],
  ["did:plc:z72i7hdynmk6r22z27h6tvur", ["ink 5", "· ^ · ^ ·", "· · · · ·", "· # x # ·", "· · · · ·", "· ? $ ? ·"]],
  [
    "did:plc:44ybard66vv44zksje25o7dz",
    ["ink 4", "$ · [@] · $", "$ · + · $", "· [!] [#] [!] ·", "+ @ x @ +", "# · % · #"],
  ],
  ["did:web:unset.sh", ["ink 5", "· · · · ·", "· · / · ·", "· o · o ·", "\\ # + # /", "= · % · ="]],
  [
    "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa",
    ["ink 1", "[~] · ? · [~]", "· [+] · [+] ·", "· ? + ? ·", "/ % @ % \\", "\\ · + · /"],
  ],
];

describe("ascii-framed-v1", () => {
  test.each(FIXED)("draws %s the same every time", (did, field) => {
    expect(show(avatarFor(did))).toEqual(field);
  });

  test("the small field is the centre of the full one", () => {
    for (const [did] of FIXED) {
      const full = avatarFor(did);
      expect(avatarFor(did, true)).toEqual({
        ink: full.ink,
        field: full.field.slice(1, 4).map((row) => row.slice(1, 4)),
      });
    }
  });

  test("the circle and the square draw the same field", () => {
    for (const [did] of FIXED) {
      for (const small of [false, true]) {
        const avatar = avatarFor(did, small);
        const field = (shape: "circle" | "square") =>
          glyphsOf(avatar, shape)
            .filter((glyph) => glyph.rotate === undefined && !"┌┐└┘─│".includes(glyph.ch))
            .map(({ ch, part }) => `${ch}${part}`);
        expect(field("circle")).toEqual(field("square"));
        expect(field("square")).toHaveLength(avatar.field.length ** 2);
      }
    }
  });

  test("the square frames the field and the circle rings it with dashes", () => {
    const did = "did:plc:ewvi7nxzyoun6zhxrhs64oiz";
    const avatar = avatarFor(did);
    const square = glyphsOf(avatar, "square");
    expect(square).toHaveLength(49);
    expect(square.filter((glyph) => "┌┐└┘─│".includes(glyph.ch))).toHaveLength(24);
    expect(glyphsOf(avatar, "circle").filter((glyph) => glyph.rotate !== undefined)).toHaveLength(28);
    expect(glyphsOf(avatarFor(did, true), "circle").filter((glyph) => glyph.rotate !== undefined)).toHaveLength(16);
  });

  test("the field mirrors left to right, turning slanted symbols round", () => {
    const turned: Record<string, string> = { "/": "\\", "\\": "/" };
    for (let i = 0; i < 1000; i++) {
      for (const row of avatarFor(`did:plc:mirror-${i}`).field) {
        for (let x = 0; x < 2; x++) {
          const left = row[x] ?? null;
          const right = row[4 - x] ?? null;
          expect(right).toEqual(left === null ? null : { ...left, ch: turned[left.ch] ?? left.ch });
        }
      }
    }
  });

  test("two DIDs one character apart draw different avatars", () => {
    expect(show(avatarFor("did:plc:aaaaaaaaaaaaaaaaaaaaaaab"))).not.toEqual(
      show(avatarFor("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa")),
    );
  });

  // The handoff's collision check: 200,000 DIDs, no two full avatars alike. The small field (six free cells) may
  // repeat; it is drawn only below 24px.
  test("200,000 DIDs draw 200,000 different avatars", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200_000; i++) seen.add(show(avatarFor(`did:plc:collision-${i}`)).join("\n"));
    expect(seen.size).toBe(200_000);
  });
});
