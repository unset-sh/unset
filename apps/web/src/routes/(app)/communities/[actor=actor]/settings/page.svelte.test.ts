import type { ComponentProps } from "svelte";
import { fireEvent, render, screen } from "@testing-library/svelte";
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
  const answers = [new Response("profile.conflict", { status: 409 }), new Response(null, { status: 204 })];
  vi.stubGlobal("fetch", (_: string, init: { body: FormData }) => {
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
  } finally {
    vi.unstubAllGlobals();
  }
});
