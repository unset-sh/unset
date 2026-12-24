import { fireEvent, render, screen, waitFor, within } from "@testing-library/svelte";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import AvatarPicker from "./avatar-picker.svelte";

const { refreshAll } = vi.hoisted(() => ({ refreshAll: vi.fn<() => Promise<void>>() }));
vi.mock("$app/navigation", () => ({ refreshAll }));

const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAMAAAAoyzS7AAAAA1BMVEX/AAAZ4gk3AAAACklEQVQImWNgAAAAAgAB9HFkpgAAAABJRU5ErkJggg==",
  ),
  (letter) => letter.charCodeAt(0),
);
const DRAFT = { id: "6f1c9a2e-0b3d-4c5e-8f7a-1b2c3d4e5f60", width: 1, height: 1 };

/** The versions the avatar was saved over, and what the server answers each save. */
let asked: unknown[];
let answers: Response[];

beforeEach(() => {
  asked = [];
  // jsdom draws nothing: the browser's own picture calls answer one pixel.
  vi.stubGlobal("createImageBitmap", () => Promise.resolve({ width: 1, height: 1, close: () => undefined }));
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      getContext = () => ({ drawImage: () => undefined });
      convertToBlob = () => Promise.resolve(new Blob([PNG], { type: "image/png" }));
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.stubGlobal("fetch", (url: string, init: { body: FormData }) => {
    if (url.includes("/me/images")) return Promise.resolve(Response.json(DRAFT, { status: 201 }));
    asked.push(init.body.get("cid"));
    return Promise.resolve(answers.shift());
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Picks a file, and gives the editor's Save. */
async function pick(): Promise<HTMLElement> {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]') as HTMLInputElement;
  await fireEvent.change(input, { target: { files: [new File([PNG], "me.png", { type: "image/png" })] } });
  return within(await screen.findByRole("dialog")).getByRole("button", { name: "Save" });
}

test.each([
  ["the member's", undefined],
  ["a community's", { did: "did:plc:cccccccccccccccccccccccc", handle: "riders.c.unset.test", name: "Riders" }],
])(
  "%s picture is saved over the version it was chosen on, and over a newer one only once that was shown",
  async (_, community) => {
    const view = render(AvatarPicker, {
      props: { chosen: true, version: "opened", ...(community === undefined ? {} : { community }) },
    });
    answers = [new Response("profile.conflict", { status: 409 }), new Response(null, { status: 204 })];
    refreshAll.mockImplementation(() => view.rerender({ version: "newest" }));
    const save = await pick();
    // The page reads it again while the picture is being placed, and another file is tried.
    await view.rerender({ version: "newer" });
    await pick();
    await fireEvent.click(save);
    await screen.findByText(/changed somewhere else, so/);
    await waitFor(() => expect(save).toBeEnabled());
    await fireEvent.click(save);
    await waitFor(() => expect(asked).toEqual(["opened", "newest"]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  },
);
