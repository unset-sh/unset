import { expect, test, vi } from "vitest";
import { pending } from "./pending.ts";

function submit(prevent: boolean) {
  vi.stubGlobal("window", new EventTarget());
  const form = Object.assign(new EventTarget(), { ariaBusy: null as string | null, removeAttribute: vi.fn() });
  const button = { setAttribute: vi.fn(), removeAttribute: vi.fn() };
  pending(form as never);
  const event = Object.assign(new Event("submit", { cancelable: true }), { submitter: button });
  form.addEventListener("submit", (e) => prevent && e.preventDefault());
  form.dispatchEvent(event);
  return { form, button };
}

test("a form that submits natively is busy and its button disabled", async () => {
  vi.useFakeTimers();
  const { form, button } = submit(false);
  vi.runAllTimers();
  expect(form.ariaBusy).toBe("true");
  expect(button.setAttribute).toHaveBeenCalledWith("disabled", "");
});

test("a submit the page's script took over (SvelteKit's GET form) stays usable", () => {
  vi.useFakeTimers();
  const { form, button } = submit(true);
  vi.runAllTimers();
  expect(form.ariaBusy).toBeNull();
  expect(button.setAttribute).not.toHaveBeenCalled();
});
