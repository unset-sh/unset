// The request form while the member goes from one community to another without a new document: SvelteKit keeps the page's
// component and gives it the next community's data.
import type { ComponentProps } from "svelte";
import { fireEvent, render, screen } from "@testing-library/svelte";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({ page: { url: new URL("https://unset.test/communities/a/join"), data: {} } }));

const props = (letter: string, questions: string[]) =>
  ({
    data: {
      community: { did: `did:plc:${letter.repeat(24)}`, handle: `${letter}.c.unset.test` },
      form: { rules: [], questions },
    },
    form: null,
  }) as unknown as ComponentProps<typeof Page>;
const fields = () => screen.getAllByRole<HTMLTextAreaElement>("textbox").map((field) => field.value);

test.each([
  ["the same question", "Why join?"],
  ["another question", "Which hills?"],
])("an answer typed for one community is not in the next one's form, which asks %s there", async (_, next) => {
  const view = render(Page, { props: props("a", ["Why join?", "Why join?"]) });
  const [first, second] = screen.getAllByRole("textbox");
  await fireEvent.input(first as HTMLElement, { target: { value: "For the views" } });
  await fireEvent.input(second as HTMLElement, { target: { value: "And the people" } });
  // The same community read again keeps what is typed.
  await view.rerender(props("a", ["Why join?", "Why join?"]));
  expect(fields()).toEqual(["For the views", "And the people"]);
  // Its questions in another order take their answers along, and equal ones stay apart.
  await view.rerender(props("a", ["Where?", "Why join?", "Why join?"]));
  expect(fields()).toEqual(["", "For the views", "And the people"]);
  await view.rerender(props("b", [next, next, "Why join?"]));
  expect(fields()).toEqual(["", "", ""]);
});
