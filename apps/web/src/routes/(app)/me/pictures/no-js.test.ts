// The pictures page as the server renders it, for a browser without JavaScript: the client never draws <noscript>.
import { render } from "svelte/server";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({ page: { url: new URL("https://unset.test/me/pictures?shown=48") } }));

type Props = Parameters<typeof Page>[1];
const data = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", pictures: null, avatar: null };

test("with script off, a plain form sends the picture to POST /me/images and says unset strips it", () => {
  const { body } = render(Page, { props: { data, form: null } as unknown as Props });
  const plain = /<noscript>([\s\S]*?)<\/noscript>/.exec(body)?.[1] ?? "";
  expect(plain).toMatch(
    /<form[^>]*method="POST"[^>]*action="\/me\/images\?then=pictures"[^>]*enctype="multipart\/form-data"/,
  );
  expect(plain).toMatch(/<input[^>]*type="file"[^>]*name="picture"/);
  expect(plain).toContain("unset removes them");
  expect(plain).not.toContain("needs JavaScript");
});
