// The privacy page as the server renders it after a save: the message is the one place the reader is sent to.
import { render } from "svelte/server";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({ page: { url: new URL("https://unset.test/settings/privacy") } }));

const data = {
  error: null,
  visibility: "public",
  lists: null,
  listsError: null,
  people: [],
  connections: { friendRequests: "anyone", followerCount: "public" },
  externalContent: "click",
  sensitivePictures: { nudity: "blur", sexual: "blur", porn: "show", graphicMedia: "hide" },
  search: null,
  searchError: null,
  siteListed: true,
};
type Props = Parameters<typeof Page>[1];
const draw = (form: unknown) => render(Page, { props: { data, form } as unknown as Props }).body;

test("a saved message can take focus, and each Save names it as where to land with no script", () => {
  const body = draw({ connectionsSaved: true });
  expect(body).toMatch(/<p id="result" role="status" tabindex="-1">/);
  for (const action of ["visibility", "connections", "external", "pictures", "addChosen"])
    expect(body).toContain(`action="?/${action}#result"`);
});

test("each picture label shows the member's choice, and the choice before it for a stale tab", () => {
  const body = draw(null);
  expect(body).toMatch(/name="pornWas" value="show"/);
  expect(body).toMatch(/<input[^>]*name="graphicMedia"[^>]*value="hide"[^>]*checked/);
});

test("a refused save is the focus target too", () => {
  expect(draw({ connectionsError: "Try again." })).toMatch(
    /<div(?=[^>]*id="result")(?=[^>]*role="alert")(?=[^>]*tabindex="-1")[^>]*>/,
  );
});

test("each Save button has its own name", () => {
  const names = [...draw(null).matchAll(/<button(?=[^>]*\sform=")[^>]*>([\s\S]*?)<\/button>/g)].map((m) =>
    m[1]?.replaceAll(/<!--[\s\S]*?-->/g, "").trim(),
  );
  expect(names.length).toBeGreaterThan(2);
  expect(new Set(names).size).toBe(names.length);
});

test("each part that failed to load says so with Try again, never an empty list", () => {
  const failed = { ...data, visibility: null, error: "x", people: null, connections: null, externalContent: null };
  const body = render(Page, { props: { data: failed, form: null } as unknown as Props }).body;
  for (const title of [
    "Who can see your page couldn't be loaded",
    "Your close friends couldn't be loaded",
    "Your connection choices couldn't be loaded",
    "Your outside content choice couldn't be loaded",
    "Your search and AI choices couldn't be loaded",
  ])
    expect(body).toContain(title);
  expect(body.match(/href="\/settings\/privacy"[^>]*>[\s\S]*?Try again/g)?.length).toBeGreaterThanOrEqual(5);
  expect(body).not.toContain("Nobody yet.");
});
