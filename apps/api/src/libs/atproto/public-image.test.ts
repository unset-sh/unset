// The public image reader against a fake network: the PLC directory, then the PDS's getRecord and getBlob.
import { describe, expect, test } from "bun:test";
import { NetGuardError } from "../egress/index.ts";
import type { Fetch } from "../egress/library-fetch.ts";
import { didDocument, identityOver } from "./identity.fake.ts";
import type { FoundPictureScreen } from "../../modules/image/contracts.ts";
import { createPublicImages } from "./public-image.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const RKEY = "3jzfcijpj2z2i";
const VERSION = "bafyreihldkhcwijkde7gx4rpkkuw7pl6lbyu5gieunyc7ihactn5bkd2nm";
// A WebP that carries an XMP chunk naming its author.
const WEBP = new TextEncoder().encode(
  "RIFF8\x00\x00\x00WEBPVP8X\n\x00\x00\x00\x04\x00\x00\x00\x00\x00\x00\x00\x00\x00VP8L\x06\x00\x00\x00pixelsXMP \x0b\x00\x00\x00<x>Jane</x>\x00",
);
// The raw sha256 CID of WEBP.
const WEBP_CID = "bafkreih4j5i765zcp45qgcgt4eprrhjytufkk6xtshmulofcf7tju7dlum";

const DOC = didDocument(DID, "https://pds.test");
const record = (link = WEBP_CID) => ({
  $type: "sh.unset.embed.image",
  image: { $type: "blob", ref: { $link: link }, mimeType: "image/webp", size: WEBP.length },
  aspectRatio: { width: 1, height: 1 },
  createdAt: "2026-12-01T12:00:00.000Z",
});
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Network = { record?: () => Response; file?: () => Response; plc?: () => Response };

function network(answers: Network = {}) {
  const asked: string[] = [];
  const fetch: Fetch = async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    asked.push(`${url.host}${url.pathname}`);
    if (url.host === "plc.test") return answers.plc?.() ?? json(DOC);
    if (url.pathname === "/xrpc/com.atproto.repo.getRecord") {
      expect(Object.fromEntries(url.searchParams)).toEqual({
        repo: DID,
        collection: "sh.unset.embed.image",
        rkey: RKEY,
        cid: VERSION,
      });
      return (
        answers.record?.() ?? json({ uri: `at://${DID}/sh.unset.embed.image/${RKEY}`, cid: VERSION, value: record() })
      );
    }
    if (url.pathname === "/xrpc/com.atproto.sync.getBlob") {
      expect(Object.fromEntries(url.searchParams)).toEqual({ did: DID, cid: WEBP_CID });
      return answers.file?.() ?? new Response(WEBP, { headers: { "content-type": "image/webp" } });
    }
    return json({ error: "NotFound" }, 404);
  };
  const images = createPublicImages({
    fetch,
    fileFetch: fetch,
    identity: identityOver({ fetch }),
    avatar: () => expect.unreachable(),
  });
  return { images, asked };
}

describe("a PDS's error in place of a file", () => {
  const missing = (more: string) => () =>
    new Response(`{"error":"BlobNotFound","message":"none"${more}}`, {
      status: 400,
      headers: { "content-type": "application/json" },
    });

  test("is read when it is as small and flat as any answer", async () => {
    const { images } = network({ file: missing("") });
    expect(await images.read(DID, RKEY, VERSION)).toEqual({ ok: false, reason: "not_found" });
  });

  test.each([
    ["is nested too deep to walk", `,"more":${'{"a":'.repeat(150)}1${"}".repeat(150)}`, "failed"],
    ["is over 1 MiB, though a file may be", `,"more":"${"a".repeat(1024 * 1024)}"`, "unavailable"],
  ] as const)("is refused when it %s", async (_what, more, reason) => {
    const { images } = network({ file: missing(more) });
    expect(await images.read(DID, RKEY, VERSION)).toEqual({ ok: false, reason });
  });
});

describe("a library image read", () => {
  test("answers_the_file_the_record_version_names", async () => {
    const { images, asked } = network();
    const result = await images.read(DID, RKEY, VERSION);
    expect(result).toEqual({ ok: true, bytes: expect.any(Uint8Array) as Uint8Array, pixels: { width: 1, height: 1 } });
    const served = new TextDecoder().decode(result.ok ? result.bytes : undefined);
    expect(served).toStartWith("RIFF");
    expect(served).toContain("pixels");
    expect(served).not.toContain("Jane");
    expect(asked).toEqual([
      `plc.test/${encodeURIComponent(DID)}`,
      "pds.test/xrpc/com.atproto.repo.getRecord",
      "pds.test/xrpc/com.atproto.sync.getBlob",
    ]);
  });

  test("for the member's own space it is the stored file, and only if a reader could be given it", async () => {
    const { images } = network();
    expect(await images.readStored(DID, RKEY, VERSION)).toEqual({
      ok: true,
      bytes: new Uint8Array(WEBP),
      pixels: { width: 1, height: 1 },
    });
    const other = network({ file: () => new Response(new TextEncoder().encode("RIFF\x08\x00\x00\x00WEBPVP8X")) });
    expect(await other.images.readStored(DID, RKEY, VERSION)).toEqual({ ok: false, reason: "failed" });
  });

  test("a_pds_that_answers_another_version_is_not_found", async () => {
    const other = "bafyreidfayvfuwqa7qlnopdjiqrxzs6blmoeu4rujcjtnci5beludirz2a";
    const { images, asked } = network({
      record: () => json({ uri: `at://${DID}/sh.unset.embed.image/${RKEY}`, cid: other, value: record() }),
    });
    expect(await images.read(DID, RKEY, VERSION)).toEqual({ ok: false, reason: "not_found" });
    expect(asked).not.toContain("pds.test/xrpc/com.atproto.sync.getBlob");
  });

  test("a_missing_record_or_file_is_not_found", async () => {
    const missing = (error: string) => () => json({ error, message: "gone" }, 400);
    expect(await network({ record: missing("RecordNotFound") }).images.read(DID, RKEY, VERSION)).toEqual({
      ok: false,
      reason: "not_found",
    });
    expect(await network({ file: missing("BlobNotFound") }).images.read(DID, RKEY, VERSION)).toEqual({
      ok: false,
      reason: "not_found",
    });
  });

  test("a_record_that_breaks_the_lexicon_is_not_found", async () => {
    const bad = { ...record(), image: { ...record().image, mimeType: "image/png" } };
    const { images } = network({
      record: () => json({ uri: `at://${DID}/sh.unset.embed.image/${RKEY}`, cid: VERSION, value: bad }),
    });
    expect(await images.read(DID, RKEY, VERSION)).toEqual({ ok: false, reason: "not_found" });
  });

  test("other_bytes_than_the_record_names_are_refused", async () => {
    const { images } = network({ file: () => new Response(new TextEncoder().encode("RIFF\x08\x00\x00\x00WEBPVP8X")) });
    expect(await images.read(DID, RKEY, VERSION)).toEqual({ ok: false, reason: "failed" });
  });

  test("a_directory_that_does_not_answer_is_unavailable", async () => {
    const down = () => {
      throw new NetGuardError("egress.timeout");
    };
    for (const plc of [down, () => json({}, 503)]) {
      expect(await network({ plc }).images.read(DID, RKEY, VERSION)).toEqual({ ok: false, reason: "unavailable" });
    }
  });

  test("an_unknown_did_is_not_found_and_a_down_pds_is_unavailable", async () => {
    expect(
      await network({ plc: () => json({ message: "DID not registered" }, 404) }).images.read(DID, RKEY, VERSION),
    ).toEqual({
      ok: false,
      reason: "not_found",
    });
    expect(
      await network({ file: () => json({ error: "InternalServerError" }, 500) }).images.read(DID, RKEY, VERSION),
    ).toEqual({
      ok: false,
      reason: "unavailable",
    });
  });
});

describe("an avatar read", () => {
  const PNG = new TextEncoder().encode("\x89PNG\r\n\x1a\nfake");
  const PNG_CID = "bafkreihq2ouapkad4vx6yblobxr3mjbx3xn2mpvrnbhgbkjuegpkcf7zzq";
  const profile = {
    $type: "sh.unset.actor.profile",
    avatar: { $type: "blob", ref: { $link: PNG_CID }, mimeType: "image/png", size: PNG.length },
  };
  const fetchOf =
    (value: unknown): Fetch =>
    async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.host === "plc.test") return json(DOC);
      if (url.pathname === "/xrpc/com.atproto.repo.getRecord")
        return json({ uri: `at://${DID}/sh.unset.actor.profile/self`, cid: VERSION, value });
      if (url.pathname === "/xrpc/com.atproto.sync.getBlob") return new Response(PNG);
      return json({ error: "NotFound" }, 404);
    };
  const fetch = fetchOf(profile);
  const identity = identityOver({ fetch });

  test("the_very_file_the_profile_names_is_screened_for_its_account_and_only_what_that_gives_is_served", async () => {
    const screened: unknown[] = [];
    const answers = [
      { ok: true, bytes: WEBP },
      { ok: false, reason: "not_found" },
    ] as const;
    for (const answer of answers) {
      const avatar: FoundPictureScreen = async (...asked) => (screened.push(asked), answer);
      const images = createPublicImages({ fetch, fileFetch: fetch, identity, avatar });
      expect(await images.readAvatar(DID, PNG_CID)).toEqual(answer);
    }
    expect(screened).toEqual([
      [PNG, DID],
      [PNG, DID],
    ]);
  });

  test("another_file_than_the_profile_names_is_not_screened_or_served", async () => {
    const swapped: Fetch = async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      return url.includes("getBlob") ? new Response(WEBP) : fetch(input);
    };
    const images = createPublicImages({
      fetch,
      fileFetch: swapped,
      identity,
      avatar: () => expect.unreachable(),
    });
    expect(await images.readAvatar(DID, PNG_CID)).toEqual({ ok: false, reason: "failed" });
  });

  test("a_record_of_another_type_in_the_profile's_place_names_no_avatar", async () => {
    const other = fetchOf({ ...profile, $type: "sh.unset.actor.page" });
    const images = createPublicImages({
      fetch: other,
      fileFetch: other,
      identity,
      avatar: () => expect.unreachable(),
    });
    for (const expected of [undefined, PNG_CID])
      expect(await images.readAvatar(DID, expected)).toEqual({ ok: false, reason: "not_found" });
  });

  test("a_stored_generated_avatar_is_no_chosen_picture", async () => {
    const generatedAvatar = { scheme: "ascii-framed-v1", circleDark: profile.avatar };
    const old = fetchOf({ ...profile, generatedAvatar });
    const images = createPublicImages({
      fetch: old,
      fileFetch: old,
      identity,
      avatar: () => expect.unreachable(),
    });
    for (const expected of [undefined, PNG_CID])
      expect(await images.readAvatar(DID, expected)).toEqual({ ok: false, reason: "not_found" });
  });
});
