import { describe, expect, test } from "vitest";
import type { PublicCard } from "../card-board/cards.ts";
import { reportHref, reportItems } from "./subjects.ts";

const OWNER = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const image = (rkey: string) => ({
  image: { uri: `at://${OWNER}/sh.unset.embed.image/${rkey}`, cid: "bafy" },
  alt: "",
});

describe("reportItems", () => {
  test("a repo card and each of its pictures", () => {
    const card = {
      kind: "pictures",
      surface: "outlined",
      images: [image("a"), image("b")],
      rkey: "3jzf",
    } as PublicCard;
    expect(reportItems(card, OWNER)).toEqual([
      { label: "Report this card", uri: `at://${OWNER}/sh.unset.card/3jzf` },
      { label: "Report picture 1", uri: `at://${OWNER}/sh.unset.embed.image/a` },
      { label: "Report picture 2", uri: `at://${OWNER}/sh.unset.embed.image/b` },
    ]);
  });

  test("a private card has no address of its own; its one picture still has", () => {
    const card = { kind: "pictures", surface: "outlined", images: [image("a")] } as PublicCard;
    expect(reportItems(card, OWNER)).toEqual([
      { label: "Report the picture", uri: `at://${OWNER}/sh.unset.embed.image/a` },
    ]);
    expect(reportItems({ kind: "text", text: "hi" } as PublicCard, OWNER)).toEqual([]);
  });

  test("the form's address carries the item and the way back", () => {
    expect(reportHref(`at://${OWNER}/sh.unset.card/3jzf`, "/@alice.test")).toBe(
      `/report?subject=at%3A%2F%2F${encodeURIComponent(OWNER)}%2Fsh.unset.card%2F3jzf&from=%2F%40alice.test`,
    );
  });
});
