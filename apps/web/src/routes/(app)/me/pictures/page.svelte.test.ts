import { render, screen } from "@testing-library/svelte";
import { beforeEach, expect, test, vi } from "vitest";
import { messageOf } from "#lib/errors/index.ts";
import { openedForOf } from "#lib/server/http/policy.ts";
import Page from "./+page.svelte";

const state = vi.hoisted((): { url: URL; data: { openedFor?: string } } => ({
  url: new URL("https://unset.test/me/pictures?shown=48"),
  data: {},
}));
vi.mock("$app/state", () => ({ page: state }));
beforeEach(() => {
  state.url = new URL("https://unset.test/me/pictures?shown=48");
  state.data = {};
});

type Props = Parameters<typeof Page>[1];
const data = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", pictures: null, avatar: null };

test("a library that failed to load says so with Try again, never 'No other pictures yet'", () => {
  render(Page, { props: { data, form: null } as unknown as Props });
  expect(screen.getByText("Your pictures couldn't be loaded")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute("href", "/me/pictures?shown=48");
  expect(screen.queryByText(/No other pictures yet/)).not.toBeInTheDocument();
});

test("the form's way back says the picture was added, or why not", () => {
  state.url = new URL("https://unset.test/me/pictures?added");
  const added = render(Page, { props: { data, form: null } as unknown as Props });
  expect(screen.getByText("Added to your pictures, privately.")).toBeInTheDocument();
  added.unmount();
  state.url = new URL("https://unset.test/me/pictures?error=picture.unreadable");
  render(Page, { props: { data, form: null } as unknown as Props });
  expect(screen.getByText(messageOf("picture.unreadable"))).toBeInTheDocument();
});

const FILE = "bafkreibme22gw2h7y2h7tg2fhqotaqjucnbc24deqo72b6mkl2egezxhvy";
const PICTURE = {
  file: FILE,
  width: 4,
  height: 3,
  createdAt: "2026-12-02T12:00:00.000Z",
  records: [{ store: "public", rkey: "pic", cid: "bafyrecord" }],
  uses: [{ store: "public", card: "card", kind: "pictures" }],
};

test.each([
  ["again", /unset keeps trying/],
  ["asks", /unset stopped trying. Delete it again, or show it again/],
])(
  "a picture whose deletion waits (%s) says unset shows it to nobody else, and can be shown or deleted again",
  (deleting, says) => {
    state.url = new URL(`https://unset.test/me/pictures?open=${FILE}`);
    const { container } = render(Page, {
      props: { data: { ...data, pictures: [{ ...PICTURE, deleting }] }, form: null } as unknown as Props,
    });
    expect(screen.getByText(/unset shows this picture to nobody else/)).toHaveTextContent(says);
    expect(screen.getByRole("button", { name: "Show it again" }).closest("form")).toHaveAttribute("action", "?/keep");
    // What the API needs while the member's PDS is away.
    expect(container.querySelector('form[action="?/delete"] input[name="record"]')).toHaveValue("pic");
  },
);

test.each([
  [{ again: true, reason: "pds_unreachable" }, /unset keeps trying/],
  [{ again: true, reason: "session_ended" }, /after you reconnect/],
  [{ again: false, reason: "failed" }, /refused to delete it/],
  [{ again: false, reason: "scope_missing" }, /Sign in again, then delete it again/],
  [{ again: true, reason: "page_gone" }, /choose who can see your page: unset then deletes the picture/],
  [{ again: false, reason: "card_kept" }, /shows that card to nobody else either/],
])("a deletion answered %o never says deleted, also when the pictures cannot be read", (held, says) => {
  render(Page, { props: { data, form: { held, file: FILE } } as unknown as Props });
  expect(screen.getByText(/unset shows this picture to nobody else/)).toHaveTextContent(says);
  expect(screen.queryByText(/The picture is deleted/)).toBeNull();
  expect(screen.getByRole("button", { name: "Show it again" })).toBeEnabled();
});

test.each([
  ["waiting", { pictures: [{ ...PICTURE, deleting: "asks" }] }, null],
  ["just answered", {}, { held: { again: true, reason: "pds_unreachable" }, file: FILE }],
])("a %s deletion's forms name the member the page was drawn for, as the request gate asks", (_when, more, form) => {
  state.url = new URL(`https://unset.test/me/pictures?open=${FILE}`);
  state.data = { openedFor: data.did };
  const { container } = render(Page, { props: { data: { ...data, ...more }, form } as unknown as Props });
  const forms = [...container.querySelectorAll('form[action^="?/keep"], form[action^="?/delete"]')];
  expect(forms).toHaveLength(form === null ? 2 : 1);
  for (const each of forms) {
    expect(openedForOf(new URL(each.getAttribute("action") ?? "", state.url))).toBe(data.did);
  }
});

test.each([
  ["on no card", {}, true],
  ["only on a private card", { uses: [{ store: "private", card: "card", kind: "pictures" }] }, true],
  ["on a public card", { uses: [{ store: "public", card: "card", kind: "pictures" }] }, false],
  ["in the private library alone", { records: [{ store: "private", rkey: "pic", cid: "bafyrecord" }] }, false],
  ["being deleted", { deleting: "again" }, false],
])("a picture %s says whether its file is still public in the member's account", (_where, more, says) => {
  state.url = new URL(`https://unset.test/me/pictures?open=${FILE}`);
  const pictures = [{ ...PICTURE, uses: [], ...more }];
  render(Page, { props: { data: { ...data, pictures }, form: null } as unknown as Props });
  expect(screen.queryAllByText(/its file is still public in your account/)).toHaveLength(says ? 1 : 0);
});

test.each([
  ["said to be private", { private: true }, true],
  // Its only library record is private, and the file is public all the same, or nobody could tell.
  ["not said to be private", {}, false],
])("a picture the server has %s shows and speaks that", (_what, more, says) => {
  state.url = new URL(`https://unset.test/me/pictures?open=${FILE}`);
  const pictures = [{ ...PICTURE, uses: [], records: [{ store: "private", rkey: "pic", cid: "bafyrecord" }], ...more }];
  render(Page, { props: { data: { ...data, avatar: says ? null : FILE, pictures }, form: null } as unknown as Props });
  expect(screen.queryAllByText("Private")).toHaveLength(says ? 1 : 0);
  const tile = screen.getByRole("link", { name: /Picture added/ });
  if (says) expect(tile).toHaveAccessibleName(/, private$/);
  else expect(tile).not.toHaveAccessibleName(/private/);
});

test("the avatar is public anyway, so nothing is said of its picture", () => {
  state.url = new URL(`https://unset.test/me/pictures?open=${FILE}`);
  const pictures = [{ ...PICTURE, uses: [] }];
  render(Page, { props: { data: { ...data, avatar: FILE, pictures }, form: null } as unknown as Props });
  expect(screen.queryByText(/its file is still public in your account/)).toBeNull();
});

test("a picture unset cannot make private is said to stay public, with no promise", () => {
  state.url = new URL(`https://unset.test/me/pictures?open=${FILE}`);
  const pictures = [{ ...PICTURE, uses: [], stays: "read" }];
  render(Page, { props: { data: { ...data, pictures }, form: null } as unknown as Props });
  expect(screen.getByRole("alert")).toHaveTextContent(
    /^\s*Stays public Another app added this picture\..*delete it\.\s*$/,
  );
  expect(screen.queryByText(/as soon as it can/)).toBeNull();
});

test("a picture the last try could not read is said to be tried again, and not to be deleted", () => {
  state.url = new URL(`https://unset.test/me/pictures?open=${FILE}`);
  const pictures = [{ ...PICTURE, uses: [], stays: "retried" }];
  render(Page, { props: { data: { ...data, pictures }, form: null } as unknown as Props });
  expect(screen.getByRole("alert")).toHaveTextContent(
    /^\s*Not private yet This picture is still public\. The last time unset could read it, it couldn't move it\. We'll keep trying\.\s*$/,
  );
});
