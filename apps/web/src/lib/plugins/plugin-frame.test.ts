// The frame as the server draws it: Svelte writes an `onload` it was given as an attribute, which the page's content
// policy refuses.
import { render } from "svelte/server";
import { expect, test } from "vitest";
import PluginFrame from "./plugin-frame.svelte";

test("the server draws the frame without a script of its own", () => {
  const props = { title: "Hello", src: "/plugins/hello/wrapper", opened: "", invoke: async () => undefined };
  const { body } = render(PluginFrame, { props });
  expect(body).toContain("<iframe");
  expect(body).not.toMatch(/\son\w+=/);
});
