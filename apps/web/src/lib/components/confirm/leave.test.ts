// How a navigation the leave question held back carries on once the member chooses to leave.
import { expect, test } from "vitest";
import { resumeOf } from "./leave.ts";

const ORIGIN = "https://unset.test";
const to = (href: string) => ({ url: new URL(href) });

test("back_and_forward_go_the_same_number_of_steps", () => {
  expect(resumeOf({ type: "popstate", delta: -1, to: to(`${ORIGIN}/home`) }, ORIGIN)).toEqual({
    kind: "history",
    delta: -1,
  });
});

test("a_link_on_this_site_goes_through_the_app_and_one_elsewhere_loads_the_document", () => {
  expect(resumeOf({ type: "link", to: to(`${ORIGIN}/explore?q=a`) }, ORIGIN)).toEqual({
    kind: "app",
    url: new URL(`${ORIGIN}/explore?q=a`),
  });
  expect(resumeOf({ type: "goto", to: to("https://elsewhere.example/") }, ORIGIN)).toEqual({
    kind: "document",
    url: new URL("https://elsewhere.example/"),
  });
});

test("a_form_is_sent_again", () => {
  const form = {} as HTMLFormElement;
  const submitter = {} as HTMLElement;
  const event = { target: form, submitter } as unknown as SubmitEvent;
  expect(resumeOf({ type: "form", event, to: to(`${ORIGIN}/search?q=a`) }, ORIGIN)).toEqual({
    kind: "form",
    form,
    submitter,
  });
});

test("nowhere_to_go_resumes_nothing", () => {
  expect(resumeOf({ type: "link", to: null }, ORIGIN)).toBeNull();
});
