// The frame in the DOM: it is given its channel once, when both pages have loaded.
import { fireEvent, render, screen } from "@testing-library/svelte";
import { expect, test, vi } from "vitest";
import PluginFrame from "./plugin-frame.svelte";

const openFrameChannel = vi.hoisted(() => vi.fn(() => ({ close: () => undefined })));
vi.mock("./frame-channel.ts", () => ({ openFrameChannel }));

test("the frame gets one channel, however often its page loads", async () => {
  render(PluginFrame, { props: { title: "Hello", src: "about:blank", opened: "", invoke: async () => undefined } });
  const frame = await screen.findByTitle("Hello");
  await fireEvent.load(frame);
  await fireEvent.load(frame);
  expect(openFrameChannel).toHaveBeenCalledTimes(1);
});
