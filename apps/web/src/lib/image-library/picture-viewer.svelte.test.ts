// The picture viewer's next button, for a member who asked for less motion on their device or in Settings, and without.
import { fireEvent, render, screen } from "@testing-library/svelte";
import { afterEach, expect, test, vi } from "vitest";
import PictureViewer from "./picture-viewer.svelte";

/** The device's wish: jsdom has no such setting, so the browser's answer is stood in for before Svelte asks. */
const device = vi.hoisted(() => {
  const query = Object.assign(new EventTarget(), { matches: false });
  window.matchMedia = (media) => Object.assign(query, { media }) as unknown as MediaQueryList;
  return query;
});
afterEach(() => {
  device.matches = false;
  delete document.documentElement.dataset.access;
});

const slides = ["a", "b"].map((key) => ({ key, src: `/pictures/${key}.webp`, width: 40, height: 30 }));

test.each([
  ["nowhere", "smooth"],
  ["on the device", "instant"],
  ["in Settings", "instant"],
])("less motion asked for %s: the next picture comes by a scroll that is %s", async (asked, behavior) => {
  device.matches = asked === "on the device";
  if (asked === "in Settings") document.documentElement.dataset.access = "contrast reduce-motion";
  // jsdom lays nothing out and has no scrollTo.
  const scrollTo = vi.fn<(to: ScrollToOptions) => void>();
  Object.assign(Element.prototype, { scrollTo });
  render(PictureViewer, { props: { open: true, slides, title: "Pictures" } });
  const next = await screen.findByRole("button", { name: "Next picture" });
  scrollTo.mockClear();
  await fireEvent.click(next);
  expect(scrollTo).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ behavior }));
});
