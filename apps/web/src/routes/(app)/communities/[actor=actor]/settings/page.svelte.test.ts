import type { ComponentProps } from "svelte";
import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

const { refreshAll } = vi.hoisted(() => ({ refreshAll: vi.fn() }));
vi.mock("$app/navigation", () => ({ refreshAll }));

const props = (avatar: { file: string | null; cid: string }) =>
  ({
    data: {
      community: {
        did: "did:plc:cccccccccccccccccccccccc",
        handle: "riders.c.unset.test",
        about: { displayName: "Riders" },
      },
      joinPolicy: "open",
      form: { rules: [], questions: [] },
      avatar,
    },
    form: null,
  }) as unknown as ComponentProps<typeof Page>;

test("an avatar changed over another admin's says so, and the next try is made over the one shown", async () => {
  const view = render(Page, { props: props({ file: "mine", cid: "opened" }) });
  const asked: unknown[] = [];
  const sent: string[] = [];
  const answers = [new Response("profile.conflict", { status: 409 }), new Response(null, { status: 204 })];
  vi.stubGlobal("fetch", (address: string, init: { body: FormData }) => {
    sent.push(address);
    asked.push(init.body.get("cid"));
    return Promise.resolve(answers.shift());
  });
  refreshAll.mockImplementation(() => view.rerender(props({ file: "theirs", cid: "newer" })));
  try {
    await fireEvent.click(screen.getByRole("button", { name: "Remove picture" }));
    await screen.findByText(/Riders changed somewhere else, so its avatar was not saved\./);
    await fireEvent.click(screen.getByRole("button", { name: "Remove picture" }));
    await screen.findByText("Riders's generated avatar is back.");
    expect(asked).toEqual(["opened", "newer"]);
    const address = "/communities/riders.c.unset.test/avatar?community=did:plc:cccccccccccccccccccccccc";
    expect(sent).toEqual([address, address]);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("a picture chosen for one community is put away when the page shows another", async () => {
  vi.stubGlobal("createImageBitmap", () => Promise.resolve({ width: 1, height: 1, close: () => undefined }));
  const context = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  try {
    const riders = props({ file: null, cid: "" });
    const view = render(Page, { props: riders });
    const file = new File(["png"], "me.png", { type: "image/png" });
    await fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, {
      target: { files: [file] },
    });
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    await view.rerender({
      ...riders,
      data: {
        ...riders.data,
        community: { did: "did:plc:dddddddddddddddddddddddd", handle: "riders.c.unset.test" },
      },
    } as typeof riders);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  } finally {
    context.mockRestore();
    vi.unstubAllGlobals();
  }
});
