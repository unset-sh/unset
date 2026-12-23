// A page left with typed words and come back to is drawn again for whoever is signed in by then, and a browser would put
// the old words into the new page's form, which names the new member. No form lets it: `autocomplete="off"` keeps a
// browser from restoring a form's fields (HTML, form-control-infrastructure, "off"; measured in Chromium and WebKit).
// WebKit still restores a field with a token of its own, so a field that holds a member's words has none.
import { expect, test } from "vitest";

const SOURCES = import.meta.glob<string>("./**/*.svelte", { query: "?raw", import: "default", eager: true });

/** The forms a browser may fill again, and why. */
const RESTORED = {
  "./routes/login/+page.svelte": "signs in: the handle is whoever's is typing it",
};
/** Tokens that hold nothing a later member could save: a code is refused, and a visitor's address is asked of no member. */
const HARMLESS = ["off", "one-time-code"];

const forms = Object.entries(SOURCES).flatMap(([file, source]) =>
  [...source.matchAll(/<form\b[^>]*?method="POST"(?<rest>[^>]*)/gi)].map((form) => ({ file, form: form[0] })),
);

test("every posting form keeps the browser from restoring what was typed", () => {
  expect(forms.length).toBeGreaterThan(80);
  const open = forms.filter(({ form }) => !form.includes('autocomplete="off"')).map(({ file }) => file);
  expect([...new Set(open)]).toEqual(Object.keys(RESTORED));
});

test("no field on a page that posts has a token that would restore it alone", () => {
  const files = new Set(forms.map(({ file }) => file));
  const tokens = [...files].flatMap((file) =>
    [...(SOURCES[file] ?? "").matchAll(/autocomplete="([^"]+)"/g)]
      .filter(([, token = ""]) => !HARMLESS.includes(token))
      .map(([, token]) => `${file} ${token}`),
  );
  expect(tokens.sort()).toEqual(["./routes/login/+page.svelte username", "./routes/report/+page.svelte email"]);
});
