// card-pictures.ts: a picture is found and taken out wherever a card holds it, its text included.
import { describe, expect, test } from "bun:test";
import { imageUris, withoutImages } from "./card-pictures.ts";

const uri = (rkey: string) => `at://did:plc:pictures/sh.unset.embed.image/${rkey}`;
const use = (rkey: string) => ({ image: { uri: uri(rkey), cid: `cid-${rkey}` }, alt: "" });

describe("imageUris and withoutImages", () => {
  test("find and drop a picture wherever a card holds it", () => {
    const projects = { $type: "sh.unset.card.projects", items: [{ title: "A", image: use("a") }, { title: "B" }] };
    expect([...imageUris(projects)]).toEqual([uri("a")]);
    expect(withoutImages(projects, new Set([uri("a")]))).toEqual({
      $type: "sh.unset.card.projects",
      items: [{ title: "A" }, { title: "B" }],
    });
    const pictures = { $type: "sh.unset.card.pictures", images: [use("a"), use("b")] };
    expect(withoutImages(pictures, new Set([uri("a")]))).toEqual({
      $type: "sh.unset.card.pictures",
      images: [use("b")],
    });
  });

  test("a markdown card loses the picture from its text too", () => {
    const doc = {
      $type: "sh.unset.md.defs#document",
      text: `Before ![shore](${uri("a")}) after ![b](${uri("b")})`,
      images: [use("a"), use("b")],
    };
    expect(withoutImages(doc, new Set([uri("a")]))).toEqual({
      $type: "sh.unset.md.defs#document",
      text: `Before  after ![b](${uri("b")})`,
      images: [use("b")],
    });
  });

  test("a text that still names the picture another way is refused", () => {
    const doc = { $type: "sh.unset.md.defs#document", text: `![shore][a]\n\n[a]: ${uri("a")}`, images: [use("a")] };
    expect(withoutImages(doc, new Set([uri("a")]))).toBeUndefined();
  });
});
