// The generated avatar a profile save adds (generated-avatar.ts, operations.ts `edit`): drawn and uploaded before
// the compare-and-swap save, named only in a record that has none, and never at the cost of the member's edit.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import type { Pictures, StoredBlob } from "../../shared/records/profile.ts";
import type { AvatarPorts, AvatarSkip } from "./generated-avatar.ts";
import { createProfiles, type ProfileStore } from "./operations.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const NOW = "2026-12-01T10:00:00.000Z";

/** Valid raw-codec CIDs (sha256 of each picture's name), one for each picture. */
const LINKS: Pictures<string> = {
  circleDark: "bafkreihrgy6rza4stutsdfb5ujosebk6tgb5txxaxaubnnhcgtfrjbrupu",
  circleLight: "bafkreihxqm4qwftln6mc4nkw3nbx6bn45gxqyoo37fq25ogtb5bvxal6ii",
  squareDark: "bafkreibltfkvdb5h4rnleuhfiasnipnnqshoorbha7sllurvpksnmenqde",
  squareLight: "bafkreig3rz63z27y2rl7dbakoze5nhk2aucov4bc36tll2f5e7j7jtsnmm",
};
const blob = (link: string, mimeType = "image/png"): StoredBlob => ({
  $type: "blob",
  ref: { $link: link },
  mimeType,
  size: 9000,
});
const BLOBS: Pictures<StoredBlob> = {
  circleDark: blob(LINKS.circleDark),
  circleLight: blob(LINKS.circleLight),
  squareDark: blob(LINKS.squareDark),
  squareLight: blob(LINKS.squareLight),
};
const PNGS: Pictures<Uint8Array> = {
  circleDark: new Uint8Array([1]),
  circleLight: new Uint8Array([2]),
  squareDark: new Uint8Array([3]),
  squareLight: new Uint8Array([4]),
};
const GENERATED = { scheme: "ascii-framed-v1", ...BLOBS };
/** A picture the member set elsewhere. */
const OWN_PICTURE = blob("bafkreic3hf2wkhb4vojnargas3odbioc3fjfjf2forzn4sgfd3ftmpi7ji", "image/jpeg");

/**
 * A profile store over one record, and avatar ports that record what they were asked. `between` is a record another
 * client writes after this edit's first read, before its save.
 */
function world(
  options: {
    stored?: unknown;
    draw?: AvatarPorts["draw"];
    upload?: AvatarPorts["upload"];
    loadFails?: boolean;
    between?: unknown;
  } = {},
) {
  let value: unknown = options.stored ?? null;
  const events: string[] = [];
  const skipped: AvatarSkip[] = [];
  const store: ProfileStore = {
    load: async () => {
      events.push("load");
      return options.loadFails
        ? { ok: false, failure: "pds_unreachable" }
        : { ok: true, value, cid: value === null ? null : "cid" };
    },
    save: async (_did, build) => {
      if ("between" in options) value = options.between;
      const built = build(value, value === null ? null : "cid");
      if (!built.ok) return built;
      value = built.record;
      events.push("save");
      return { ok: true, cid: "cid" };
    },
  };
  const profiles = createProfiles({
    store,
    handleOf: async () => undefined,
    now: () => NOW,
    official: () => false,
    pictures: { draft: async () => undefined, upload: async () => ({ ok: false, failure: "failed" }) },
    avatar: {
      draw:
        options.draw ??
        (async () => {
          events.push("draw");
          return PNGS;
        }),
      upload:
        options.upload ??
        (async (_did, pictures) => {
          expect(pictures).toEqual(PNGS);
          events.push("upload");
          return { ok: true, blobs: BLOBS };
        }),
      skipped: (reason) => skipped.push(reason),
    },
  });
  /** An edit from a page opened on `stored`. */
  const edit = (change: Parameters<typeof profiles.edit>[1]) =>
    profiles.edit(DID, change, options.stored === undefined ? "" : "cid");
  return { edit, events, skipped, value: () => value };
}

describe("a profile without a generated avatar", () => {
  test("a first save uploads the four pictures, then names them, with the dark circle as the picture", async () => {
    const w = world();
    expect(await w.edit({ displayName: "Alice" })).toEqual({
      ok: true,
      profile: { did: DID, cid: "cid", displayName: "Alice" },
    });
    expect(w.events).toEqual(["load", "draw", "upload", "save"]);
    expect(w.value()).toEqual({
      $type: "sh.unset.actor.profile",
      displayName: "Alice",
      generatedAvatar: GENERATED,
      avatar: BLOBS.circleDark,
      createdAt: NOW,
    });
    expect(w.skipped).toEqual([]);
  });

  test("a picture the member set is kept, and the generated avatar is added beside it", async () => {
    const w = world({ stored: { $type: "sh.unset.actor.profile", avatar: OWN_PICTURE, createdAt: NOW } });
    expect((await w.edit({ description: "Hi" })).ok).toBe(true);
    expect(w.value()).toEqual({
      $type: "sh.unset.actor.profile",
      avatar: OWN_PICTURE,
      description: "Hi",
      generatedAvatar: GENERATED,
      createdAt: NOW,
    });
  });
});

describe("a profile that has one", () => {
  test("is not drawn or uploaded again, and keeps what it names", async () => {
    const stored = { $type: "sh.unset.actor.profile", avatar: OWN_PICTURE, generatedAvatar: GENERATED, createdAt: NOW };
    const w = world({ stored });
    expect((await w.edit({ displayName: "Alice" })).ok).toBe(true);
    expect(w.events).toEqual(["load", "save"]);
    expect(w.value()).toEqual({ ...stored, displayName: "Alice" });
  });

  test("written by another save after this edit's read is a conflict, and keeps that save's pictures", async () => {
    const theirs = { scheme: "ascii-framed-v1", ...BLOBS, circleDark: blob(LINKS.squareLight) };
    const between = {
      $type: "sh.unset.actor.profile",
      generatedAvatar: theirs,
      avatar: theirs.circleDark,
      createdAt: NOW,
    };
    const w = world({ between });
    expect(await w.edit({ displayName: "Alice" })).toEqual({ ok: false, reason: "conflict" });
    expect(w.value()).toEqual(between);
  });
});

describe("a failure saves the edit without the avatar and says why", () => {
  const plain = { $type: "sh.unset.actor.profile", displayName: "Alice", createdAt: NOW };

  test("a grant without the blob scope", async () => {
    const w = world({ upload: async () => ({ ok: false, failure: "scope_missing" }) });
    expect((await w.edit({ displayName: "Alice" })).ok).toBe(true);
    expect(w.value()).toEqual(plain);
    expect(w.skipped).toEqual(["scope_missing"]);
  });

  test("an upload the PDS refused or did not answer in time", async () => {
    for (const failure of ["failed", "pds_unreachable"] as const) {
      const w = world({ upload: async () => ({ ok: false, failure }) });
      expect((await w.edit({ displayName: "Alice" })).ok).toBe(true);
      expect(w.value()).toEqual(plain);
      expect(w.skipped).toEqual([failure]);
    }
  });

  test("an avatar that could not be drawn is not uploaded", async () => {
    let uploads = 0;
    const w = world({
      draw: async () => null,
      upload: async () => {
        uploads += 1;
        return { ok: true, blobs: BLOBS };
      },
    });
    expect((await w.edit({ displayName: "Alice" })).ok).toBe(true);
    expect(w.value()).toEqual(plain);
    expect(uploads).toBe(0);
    expect(w.skipped).toEqual(["draw_failed"]);
  });

  test("blobs the lexicon would refuse are never named", async () => {
    for (const blobs of [
      { ...BLOBS, squareLight: blob(LINKS.squareLight, "image/jpeg") },
      { ...BLOBS, circleDark: { ...BLOBS.circleDark, size: 1_000_001 } },
      { ...BLOBS, circleLight: { ...BLOBS.circleLight, ref: { $link: "not-a-cid" } } },
    ]) {
      const w = world({ upload: async () => ({ ok: true, blobs }) });
      expect((await w.edit({ displayName: "Alice" })).ok).toBe(true);
      expect(w.value()).toEqual(plain);
      expect(w.skipped).toEqual(["blob_invalid"]);
    }
  });

  test("a first read that fails is left to the save, which reports its own answer", async () => {
    const w = world({ loadFails: true });
    expect((await w.edit({ displayName: "Alice" })).ok).toBe(true);
    expect(w.events).toEqual(["load", "save"]);
    expect(w.value()).toEqual(plain);
    expect(w.skipped).toEqual([]);
  });

  test("a refused field draws and uploads nothing", async () => {
    const w = world();
    expect((await w.edit({ displayName: 7 })).ok).toBe(false);
    expect(w.events).toEqual([]);
  });
});
