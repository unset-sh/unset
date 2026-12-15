import { render } from "svelte/server";
import { beforeEach, expect, test, vi } from "vitest";
import { messageOf } from "#lib/errors/index.ts";
import Page from "./+page.svelte";

const state = vi.hoisted(() => ({ url: new URL("https://unset.test/me/pictures?shown=48") }));
vi.mock("$app/state", () => ({ page: state }));
beforeEach(() => {
  state.url = new URL("https://unset.test/me/pictures?shown=48");
});

type Props = Parameters<typeof Page>[1];
const data = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", pictures: null, avatar: null };

test("a library that failed to load says so with Try again, never 'No other pictures yet'", () => {
  const { body } = render(Page, { props: { data, form: null } as unknown as Props });
  expect(body).toContain("Your pictures couldn't be loaded");
  expect(body).toMatch(/<a[^>]*href="\/me\/pictures\?shown=48"[^>]*>[\s\S]*?Try again/);
  expect(body).not.toContain("No other pictures yet");
});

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

test("the form's way back says the picture was added, or why not", () => {
  state.url = new URL("https://unset.test/me/pictures?added");
  expect(render(Page, { props: { data, form: null } as unknown as Props }).body).toContain(
    "Added to your pictures, privately.",
  );
  state.url = new URL("https://unset.test/me/pictures?error=picture.unreadable");
  expect(render(Page, { props: { data, form: null } as unknown as Props }).body).toContain(
    messageOf("picture.unreadable"),
  );
});
