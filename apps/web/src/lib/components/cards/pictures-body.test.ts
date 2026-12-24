// A pictures card as the server sends it, which is all a reader without a script gets.
import { render } from "svelte/server";
import { expect, test, vi } from "vitest";
import PicturesBody from "./pictures-body.svelte";

vi.mock("$app/state", () => ({ page: { data: {} } }));

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const CID = "bafyreihldkhcwijkde7gx4rpkkuw7pl6lbyu5gieunyc7ihactn5bkd2nm";
const drawn = (count: number, show: "mosaic" | "carousel", labels?: readonly string[]) => {
  const images = Array.from({ length: count }, (_, at) => ({
    image: { uri: `at://${DID}/sh.unset.embed.image/3jzfcijpj2z2${at + 2}`, cid: CID },
    alt: `Picture ${at + 1}`,
  }));
  const card = { kind: "pictures", images, show, ...(labels === undefined ? {} : { labels }) };
  const { body } = render(PicturesBody, {
    props: { card, label: "Pictures", size: { w: 2, h: 2 }, owner: DID } as never,
  });
  const [, without = ""] = /<noscript[^>]*>([\s\S]*)<\/noscript>/.exec(body) ?? [];
  return { body, without, names: [...without.matchAll(/alt="(Picture \d)"/g)].map(([, name]) => name) };
};

test.each([
  ["mosaic", ["Picture 3", "Picture 4"]],
  ["carousel", ["Picture 2", "Picture 3", "Picture 4"]],
] as const)("a %s has the pictures it leaves out in a disclosure that needs no script", (show, names) => {
  const { body, without, names: found } = drawn(4, show);
  // Any other display class would show the element's source where scripts run.
  expect(body).toContain('<noscript class="noscript:contents">');
  expect(without).toMatch(new RegExp(`<details[^>]*><summary[^>]*>${names.length} more pictures</summary>`));
  expect(found).toEqual(names);
});

test("nothing is disclosed when no picture is left out", () => {
  expect(drawn(2, "mosaic").body).not.toContain("<noscript");
  expect(drawn(1, "carousel").body).not.toContain("<noscript");
});

test("a labelled card's pictures stay behind their veil there too", () => {
  const { without } = drawn(4, "mosaic", ["nudity"]);
  expect(without.match(/data-sensitive/g)).toHaveLength(2);
  expect(without).not.toMatch(/alt="Picture/);
});
