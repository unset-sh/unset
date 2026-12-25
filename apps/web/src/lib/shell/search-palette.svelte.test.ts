// search-palette.svelte rendered in the DOM: when the live people search asks, when it stops, and whose answer it shows.
import { render, screen } from "@testing-library/svelte";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PEOPLE_PAUSE_MS } from "./commands.ts";
import { SHELL_TEXT as T } from "./nav.ts";
import SearchPalette from "./search-palette.svelte";

vi.mock("$app/navigation", () => ({ refreshAll: () => {} }));
vi.mock("$app/forms", () => ({ enhance: () => ({}) }));

type Asked = { url: string; signal: AbortSignal; answer: (response: Response) => Promise<void> };
let asked: Asked[] = [];

/** People found, as GET /search/people answers. */
const people = (name: string) => Response.json({ results: [{ did: `did:plc:${name}`, displayName: name }] });
/** What a browser's fetch gives for a redirect it was told not to follow; the constructor makes none. */
const redirected = () => ({ type: "opaqueredirect" }) as Response;

const pause = () => vi.advanceTimersByTimeAsync(PEOPLE_PAUSE_MS);

beforeEach(() => {
  asked = [];
  vi.useFakeTimers();
  // Answers when the test says so, even once it was cancelled: an answer may be on its way in when that happens.
  vi.stubGlobal("fetch", (url: string, { signal }: { signal: AbortSignal }) => {
    const { promise, resolve } = Promise.withResolvers<Response>();
    asked.push({
      url,
      signal,
      answer: async (response) => {
        resolve(response);
        await vi.advanceTimersByTimeAsync(0);
      },
    });
    return promise;
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The top bar's field with `words` typed, and the ways a member leaves it and comes back. */
async function typed(words: string) {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  render(SearchPalette, { props: { signedIn: true, variant: "bar" } });
  const field = screen.getByRole("combobox");
  await user.type(field, words);
  return {
    user,
    field,
    /** Focus leaves the field, which closes the list and keeps the words. */
    leave: async () => {
      field.blur();
      await vi.advanceTimersByTimeAsync(0);
    },
    comeBack: async () => {
      field.focus();
      await vi.advanceTimersByTimeAsync(0);
    },
  };
}

test("a pause in typing asks once, and shows who was found", async () => {
  await typed("ada");
  expect(asked).toHaveLength(0);
  await pause();
  expect(asked.map(({ url }) => url)).toEqual(["/search/people?q=ada"]);
  await asked[0]?.answer(people("Ada"));
  expect(screen.getByText("Ada")).toBeInTheDocument();
});

test("closing during the pause asks nothing", async () => {
  const { leave } = await typed("ada");
  await leave();
  await pause();
  expect(asked).toHaveLength(0);
});

test("closing while a search is on its way cancels it, and its answer is not kept", async () => {
  const { leave, comeBack } = await typed("ada");
  await pause();
  expect(asked[0]?.signal.aborted).toBe(false);
  await leave();
  expect(asked[0]?.signal.aborted).toBe(true);
  await asked[0]?.answer(people("Old"));
  await comeBack();
  expect(screen.queryByText("Old")).not.toBeInTheDocument();
  expect(screen.getByText(T.peopleSearching)).toBeInTheDocument();
});

test("reopening with the same words searches again, and only that answer shows", async () => {
  const { leave, comeBack } = await typed("ada");
  await pause();
  await leave();
  await comeBack();
  await pause();
  expect(asked).toHaveLength(2);
  await asked[1]?.answer(people("New"));
  await asked[0]?.answer(people("Old"));
  expect(screen.getByText("New")).toBeInTheDocument();
  expect(screen.queryByText("Old")).not.toBeInTheDocument();
});

test("reopening after an answer keeps it, once, until the new one comes", async () => {
  const { leave, comeBack } = await typed("ada");
  await pause();
  await asked[0]?.answer(people("Ada"));
  await leave();
  await comeBack();
  await pause();
  expect(screen.getByText("Ada")).toBeInTheDocument();
  await asked[1]?.answer(people("Ada"));
  expect(screen.getByText("Ada")).toBeInTheDocument();
});

test("closing the dialog during the pause asks nothing either", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const { rerender } = render(SearchPalette, { props: { signedIn: true, open: true } });
  await user.type(screen.getByRole("combobox"), "ada");
  await rerender({ open: false });
  await pause();
  expect(asked).toHaveLength(0);
});

test("a redirect that comes late does not replace the newer answer", async () => {
  const { leave, comeBack } = await typed("ada");
  await pause();
  await leave();
  await comeBack();
  await pause();
  await asked[1]?.answer(people("New"));
  await asked[0]?.answer(redirected());
  expect(screen.getByText("New")).toBeInTheDocument();
  expect(screen.queryByText(T.peopleNeedsAccount)).not.toBeInTheDocument();
});

test.each([
  [
    "answers",
    (body: PromiseWithResolvers<string>) => body.resolve('{"results":[{"did":"did:plc:o","displayName":"Old"}]}'),
  ],
  ["breaks off", (body: PromiseWithResolvers<string>) => body.reject(new Error("broken off"))],
])("a body still being read when the words change is dropped when it %s", async (_, end) => {
  const { user, field } = await typed("ada");
  await pause();
  const body = Promise.withResolvers<string>();
  await asked[0]?.answer({ type: "basic", text: () => body.promise } as Response);
  // Back to the words the slow answer was for, so only its signal tells it from theirs.
  await user.type(field, "m{Backspace}");
  end(body);
  await vi.advanceTimersByTimeAsync(0);
  expect(screen.getByText(T.peopleSearching)).toBeInTheDocument();
});

test("a redirect to a gate says so in the palette", async () => {
  await typed("ada");
  await pause();
  await asked[0]?.answer(redirected());
  expect(screen.getByText(T.peopleNeedsAccount)).toBeInTheDocument();
});

test("people found for earlier words leave the list with them", async () => {
  const { user, field } = await typed("ada");
  await pause();
  await asked[0]?.answer(people("Ada"));
  await user.type(field, "m");
  expect(screen.queryByText("Ada")).not.toBeInTheDocument();
  await pause();
  await asked[1]?.answer(people("Adam"));
  expect(screen.getByText("Adam")).toBeInTheDocument();
});
