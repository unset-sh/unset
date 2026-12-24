// member-avatar.svelte: a photo lies over the generated avatar, which shows whenever no photo is drawn.
import { fireEvent, render } from "@testing-library/svelte";
import { afterEach, describe, expect, test, vi } from "vitest";
import MemberAvatar from "./member-avatar.svelte";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const CID = "bafkreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const OTHER = "bafkreibbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

afterEach(() => void vi.useRealTimers());

function drawn(avatar?: string | null) {
  const { container, rerender } = render(MemberAvatar, {
    did: DID,
    size: 48,
    class: "size-12",
    ...(avatar === undefined ? {} : { avatar }),
  });
  const photo = () => container.querySelector("img");
  /** The answer for the photo arrives, `width` pixels wide. */
  const arrives = (width: number) => {
    const img = photo();
    if (img === null) throw new Error("no photo asked for");
    Object.defineProperties(img, { naturalWidth: { value: width }, complete: { value: true } });
    return fireEvent.load(img);
  };
  const generatedShows = () =>
    container.querySelector("[data-generated-avatar]")?.classList.contains("invisible") === false;
  /** What a script on the page reads, without Svelte's empty anchors. */
  const markup = () => container.innerHTML.replace(/<!--.*?-->/g, "");
  return { photo, arrives, generatedShows, markup, rerender };
}

describe("a member's avatar", () => {
  test("without a photo the generated avatar is drawn and nothing is asked for", () => {
    const { photo, generatedShows } = drawn(null);
    expect(generatedShows()).toBe(true);
    expect(photo()).toBeNull();
  });

  test.each([
    ["a known photo", CID, `/avatars/${DID}?v=${CID}`],
    ["a photo nobody checked for yet", undefined, `/avatars/${DID}`],
  ])("%s lies over the generated avatar until it is drawn, then shows alone", async (_what, avatar, src) => {
    const { photo, arrives, generatedShows } = drawn(avatar);
    expect(decodeURIComponent(photo()?.getAttribute("src") ?? "")).toBe(src);
    expect(generatedShows()).toBe(true);
    await arrives(1024);
    expect(photo()).not.toBeNull();
    expect(generatedShows()).toBe(false);
  });

  test("a photo the viewer may not see ends as the avatar of a member without one", async () => {
    const without = drawn(null).markup();
    const refused = drawn(CID);
    await refused.arrives(1);
    expect(refused.markup()).toBe(without);
    const asked = drawn();
    await asked.arrives(1);
    expect(asked.markup()).toBe(without);
  });

  test("a photo that fails is asked for once more, at the same address, and then ends the same way", async () => {
    vi.useFakeTimers();
    const failing = drawn(CID);
    const first = failing.photo() as HTMLImageElement;
    await fireEvent.error(first);
    expect(failing.generatedShows()).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    const again = failing.photo() as HTMLImageElement;
    expect(again).not.toBe(first);
    expect(again.getAttribute("src")).toBe(first.getAttribute("src"));
    await fireEvent.error(again);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(failing.markup()).toBe(drawn(null).markup());
  });

  test("a photo that comes the second time is drawn", async () => {
    vi.useFakeTimers();
    const { photo, arrives, generatedShows } = drawn(CID);
    await fireEvent.error(photo() as HTMLImageElement);
    await vi.advanceTimersByTimeAsync(10_000);
    await arrives(1024);
    expect(generatedShows()).toBe(false);
  });

  test("a new photo starts over", async () => {
    const { photo, arrives, generatedShows, rerender } = drawn(CID);
    await arrives(1024);
    await rerender({ avatar: OTHER });
    expect(photo()?.getAttribute("src")).toContain(OTHER);
    expect(generatedShows()).toBe(true);
    await fireEvent.error(photo() as HTMLImageElement);
    await rerender({ avatar: CID });
    expect(photo()).not.toBeNull();
  });
});
