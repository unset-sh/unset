import { describe, expect, test } from "vitest";
import { FRAME_SOURCES, frameOf } from "./providers.ts";

describe("frameOf", () => {
  test("a known site's share link becomes its privacy-minded player", () => {
    const youtube = "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ";
    for (const link of [
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10",
      "https://youtu.be/dQw4w9WgXcQ?si=abc",
      "https://youtube.com/shorts/dQw4w9WgXcQ",
      "https://m.youtube.com/watch?v=dQw4w9WgXcQ",
    ]) {
      expect(frameOf(link)).toEqual({ site: "YouTube", src: youtube });
    }
    expect(frameOf("https://vimeo.com/76979871")?.src).toBe("https://player.vimeo.com/video/76979871?dnt=1");
    expect(frameOf("https://open.spotify.com/intl-de/track/4uLU6hMCjMI75M1A2tKUQC?si=x")?.src).toBe(
      "https://open.spotify.com/embed/track/4uLU6hMCjMI75M1A2tKUQC",
    );
    expect(frameOf("https://soundcloud.com/artist/a-song")?.src).toBe(
      "https://w.soundcloud.com/player/?url=https%3A%2F%2Fsoundcloud.com%2Fartist%2Fa-song&visual=true&show_comments=false",
    );
    expect(frameOf("https://codepen.io/someone/pen/abcDEF1")?.src).toBe(
      "https://codepen.io/someone/embed/abcDEF1?default-tab=result",
    );
  });

  test("every frame comes from an origin the page allows", () => {
    for (const link of ["https://youtu.be/dQw4w9WgXcQ", "https://vimeo.com/1", "https://codepen.io/a/pen/b"]) {
      const src = frameOf(link)?.src ?? "";
      expect(FRAME_SOURCES).toContain(new URL(src).origin);
    }
  });

  test("any other address stays a link", () => {
    for (const link of [
      "http://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "https://www.youtube.com/watch?v=short",
      "https://www.youtube.com/channel/UCabc",
      "https://evil.example/watch?v=dQw4w9WgXcQ",
      "https://www.youtube.com.evil.example/watch?v=dQw4w9WgXcQ",
      "https://user@youtu.be/dQw4w9WgXcQ",
      "https://youtu.be:8443/dQw4w9WgXcQ",
      "https://vimeo.com/channels/staff",
      "https://open.spotify.com/user/someone",
      "https://soundcloud.com/artist",
      "https://github.com/unset-sh/unset",
      "javascript:alert(1)",
      "not a url",
    ]) {
      expect(frameOf(link)).toBeUndefined();
    }
  });
});
