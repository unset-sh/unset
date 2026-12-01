import { describe, expect, test } from "vitest";
import { drawingOf, libraryImageAddress, libraryImageUrl } from "./library-image.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const CID = "bafyreihldkhcwijkde7gx4rpkkuw7pl6lbyu5gieunyc7ihactn5bkd2nm";

describe("libraryImageUrl", () => {
  test("is_the_image_route_for_a_library_image_record", () => {
    expect(libraryImageUrl({ uri: `at://${DID}/sh.unset.embed.image/3jzfcijpj2z2i`, cid: CID })).toBe(
      `/images/did%3Aplc%3Aaaaaaaaaaaaaaaaaaaaaaaaa/3jzfcijpj2z2i/${CID}`,
    );
  });

  test("names_nothing_for_another_collection_a_handle_or_a_bad_cid", () => {
    expect(libraryImageUrl({ uri: `at://${DID}/sh.unset.card/3jzfcijpj2z2i`, cid: CID })).toBeUndefined();
    expect(libraryImageUrl({ uri: "at://alice.test/sh.unset.embed.image/3jzfcijpj2z2i", cid: CID })).toBeUndefined();
    expect(libraryImageUrl({ uri: `at://${DID}/sh.unset.embed.image/a/b`, cid: CID })).toBeUndefined();
    expect(libraryImageUrl({ uri: `at://${DID}/sh.unset.embed.image/3jzf?x`, cid: CID })).toBeUndefined();
    expect(libraryImageUrl({ uri: `at://${DID}/sh.unset.embed.image/3jzfcijpj2z2i`, cid: "QmX" })).toBeUndefined();
  });
});

describe("libraryImageAddress", () => {
  test("takes_each_part_only_in_its_shape", () => {
    expect(libraryImageAddress(DID, "3jzfcijpj2z2i", CID)).toEqual({ did: DID, rkey: "3jzfcijpj2z2i", cid: CID });
    expect(libraryImageAddress("did:plc:a/b", "x", CID)).toBeUndefined();
    expect(libraryImageAddress(DID, "../x", CID)).toBeUndefined();
    expect(libraryImageAddress(DID, "..", CID)).toBeUndefined();
    expect(libraryImageAddress(DID, "x", "B".repeat(20))).toBeUndefined();
  });
});

describe("drawingOf", () => {
  test("draws_a_library_image_and_nothing_for_a_draft_or_another_record", () => {
    const uri = `at://${DID}/sh.unset.embed.image/3jzfcijpj2z2i`;
    expect(drawingOf({ image: { uri, cid: CID } })).toBe(libraryImageUrl({ uri, cid: CID }));
    expect(drawingOf({ draft: "0b9c4f9e-3a52-4d8e-9a7f-1c2d3e4f5a6b" })).toBeUndefined();
    expect(drawingOf({ image: { uri: `at://${DID}/sh.unset.card/3jzfcijpj2z2i`, cid: CID } })).toBeUndefined();
  });
});
