// The privacy page after a save: the message is the one place the reader is sent to.
import { render, screen } from "@testing-library/svelte";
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
const draw = (form: unknown) => render(Page, { props: { data, form } as unknown as Props });

test("each picture label shows the member's choice, and the choice before it for a stale tab", () => {
  const { container } = draw(null);
  expect(container.querySelector('input[name="pornWas"]')).toHaveAttribute("value", "show");
  expect(container.querySelector('input[name="graphicMedia"][value="hide"]')).toBeChecked();
});

test("a refused save is the focus target too", () => {
  const { container } = draw({ connectionsError: "Try again." });
  const refused = screen.getByText("Try again.").closest('[role="alert"]');
  expect(refused).toBe(container.querySelector("#result"));
  expect(refused).toHaveAttribute("role", "alert");
  expect(refused).toHaveAttribute("tabindex", "-1");
});

test("a choice refused while the page's level cannot be read says so, not that nothing was changed", () => {
  const props = { data: { ...data, visibility: null, error: "x" }, form: { error: "Not saved." } };
  const { container } = render(Page, { props: props as unknown as Props });
  expect(container.querySelector("#result")).toHaveTextContent("Not saved.");
  expect(screen.queryByText("Who can see your page couldn't be loaded")).not.toBeInTheDocument();
});

test("a page opened to more people whose cards reach them later says it is saved, and that nothing is left to do", () => {
  const { container } = draw({ saved: "public", unmoved: 0, finishing: false, late: true });
  expect(container.querySelector("#result")).toHaveTextContent(
    "Saved. Cards for followers, friends or close friends may take a little longer to reach them. You don't have to do anything.",
  );
});

test("a page closed while a picture of it is still public says so", () => {
  const { container } = draw({ saved: "only-me", unmoved: 0, finishing: false, late: false, picturesPublic: true });
  expect(container.querySelector("#result")).toHaveTextContent(
    "Saved. Some of your pictures can still be opened outside unset, though no public card shows them. unset makes them private as soon as it can.",
  );
});

test("each Save button has its own name", () => {
  const { container } = draw(null);
  const names = [...container.querySelectorAll("button[form]")].map((button) => button.textContent?.trim());
  expect(names.length).toBeGreaterThan(2);
  expect(new Set(names).size).toBe(names.length);
});

test("each part that failed to load says so with Try again, never an empty list", () => {
  const failed = { ...data, visibility: null, error: "x", people: null, connections: null, externalContent: null };
  render(Page, { props: { data: failed, form: null } as unknown as Props });
  for (const title of [
    "Who can see your page couldn't be loaded",
    "Your close friends couldn't be loaded",
    "Your connection choices couldn't be loaded",
    "Your outside content choice couldn't be loaded",
    "Your search and AI choices couldn't be loaded",
  ])
    expect(screen.getByText(title)).toBeInTheDocument();
  const again = screen.getAllByRole("link", { name: /Try again/ });
  expect(again.filter((link) => link.getAttribute("href") === "/settings/privacy").length).toBeGreaterThanOrEqual(5);
  expect(screen.queryByText("Nobody yet.")).not.toBeInTheDocument();
});
