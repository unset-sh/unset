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
