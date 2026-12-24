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
  moving: false,
  undecided: 0,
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

test.each(["connections", "external", "pictures"])("the answer to a save of %s is said, and focused", (choice) => {
  for (const [form, role, says] of [
    [{ [`${choice}Error`]: "Try again." }, "alert", /^Try again\.$/],
    [{ [`${choice}Saved`]: true }, "status", /^Saved\.$/],
  ] as const) {
    const { container, unmount } = draw(form);
    const [answer, ...others] = container.querySelectorAll("#result");
    expect(others).toEqual([]);
    expect(answer).toHaveAttribute("role", role);
    expect(answer).toHaveTextContent(says);
    expect(answer).toHaveFocus();
    expect(answer?.closest("form")).toHaveAttribute("id", `${choice}-form`);
    unmount();
  }
});

test("a choice refused while the page's level cannot be read says so, not that nothing was changed", () => {
  const props = { data: { ...data, visibility: null, error: "x" }, form: { error: "Not saved." } };
  const { container } = render(Page, { props: props as unknown as Props });
  expect(container.querySelector("#result")).toHaveTextContent("Not saved.");
  expect(screen.queryByText("Who can see your page couldn't be loaded")).not.toBeInTheDocument();
});

test("a page opened to more people whose cards reach them later says it is saved, and that nothing is left to do", () => {
  const { container } = draw({ saved: "public", unmoved: 0, finishing: false, late: true, undecided: 0 });
  expect(container.querySelector("#result")).toHaveTextContent(
    "Saved. Cards for followers, friends or close friends may take a little longer to reach them. You don't have to do anything.",
  );
});

test("a page closed while a picture of it is still public says so", () => {
  const { container } = draw({
    saved: "only-me",
    unmoved: 0,
    finishing: false,
    late: false,
    undecided: 0,
    picturesPublic: true,
  });
  expect(container.querySelector("#result")).toHaveTextContent(
    "Saved. Some of your pictures can still be opened outside unset, though unset finds no public card that shows them. unset makes them private as soon as it can.",
  );
});

test("a page closed while a picture of another app stays public says that it stays", () => {
  const { container } = draw({
    saved: "only-me",
    unmoved: 0,
    finishing: false,
    late: false,
    undecided: 0,
    picturesPublic: false,
    picturesStay: "listed",
  });
  expect(container.querySelector("#result")).toHaveTextContent(
    /^Saved\. Some pictures that another app added to your account stay public\./,
  );
});

const MOVING =
  "unset is still moving your cards, and others may see them until then. If a card needs a choice from you, the editor asks you.";

test.each([
  ["only-me", "Your page: not only me yet."],
  ["friends", "Your page: not only friends yet."],
])(
  "a page being closed to %s never says that it is saved or in effect, now and when it is opened again",
  (level, says) => {
    const { container } = draw({ saved: level, unmoved: 2, finishing: true, late: false, undecided: 0 });
    expect(container.querySelector("#result")).toHaveTextContent(`${says} ${MOVING}`);
    expect(container.querySelector("#result")).not.toHaveTextContent(/Saved|in effect/);
    document.body.replaceChildren();
    const show = (moving: boolean) =>
      render(Page, { props: { data: { ...data, visibility: level, moving }, form: null } as unknown as Props });
    show(true);
    expect(screen.getByRole("status")).toHaveTextContent(`${says} ${MOVING}`);
    document.body.replaceChildren();
    show(false);
    expect(screen.queryByRole("status")).toBeNull();
  },
);

const ONE =
  "One card needs a choice from you, and others may see it and its pictures outside unset until then. The editor asks you.";
const TWO =
  "2 cards need a choice from you, and others may see them and their pictures outside unset until then. The editor asks you.";

test.each([
  ["only-me", 1, false, `Your page: not only me yet. ${ONE}`],
  ["friends", 2, false, `Your page: not only friends yet. ${TWO}`],
  [
    "only-me",
    1,
    true,
    `Your page: not only me yet. unset is still moving your cards, and others may see them until then. ${ONE}`,
  ],
  ["public", 1, false, `Saved. ${ONE}`],
])(
  "a page set to %s over %i cards that wait for a choice says so, still moving: %s",
  (level, undecided, moving, says) => {
    const { container } = draw({ saved: level, unmoved: 0, finishing: moving, late: false, undecided });
    expect(container.querySelector("#result")?.textContent?.replace(/\s+/g, " ").trim()).toBe(says);
    document.body.replaceChildren();
    const opened = { ...data, visibility: level, moving, undecided };
    render(Page, { props: { data: opened, form: null } as unknown as Props });
    expect(screen.getByRole("status")).toHaveTextContent(says.replace("Saved. ", ""));
  },
);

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

test.each([
  [true, "Your server seems to have gone back to an earlier state. Some things you had closed may be there again."],
  [false, "It was opened to more people outside unset, or a change here didn't finish."],
])("a page that waits for the member's choice says why, put back: %s", (putBack, why) => {
  const opened = { ...data, visibility: "only-me", reopened: true, putBack };
  render(Page, { props: { data: opened, form: null } as unknown as Props });
  expect(screen.getByRole("status")).toHaveTextContent(
    `Save who can see your page again ${why} Until you save your choice, unset keeps to the one shown here.`,
  );
});
