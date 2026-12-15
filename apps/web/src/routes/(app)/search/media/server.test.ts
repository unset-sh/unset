import { describe, expect, test, vi } from "vitest";
import { GET } from "./+server.ts";
const { searchMedia } = vi.hoisted(() => ({ searchMedia: vi.fn() }));
vi.mock("#lib/server/compose.ts", () => ({ services: () => ({ accounts: { searchMedia } }) }));
const path = "/image?url=https://example.com/a&h=" + "a".repeat(64);
const event = (signedIn: boolean, mediaPath = path) =>
  ({
    url: new URL("https://unset.example/search/media?" + new URLSearchParams({ path: mediaPath }).toString()),
    locals: { member: signedIn ? { token: "session-token" } : undefined, deadline: AbortSignal.timeout(5000) },
  }) as Parameters<typeof GET>[0];

describe("search media route", () => {
  test("denies unauthenticated and malformed requests before the backend", async () => {
    searchMedia.mockClear();
    await expect(GET(event(false))).rejects.toMatchObject({ status: 401 });
    for (const value of ["https://remote.example/x", "/search?q=x", "/image?" + "x".repeat(8192)])
      await expect(GET(event(true, value))).rejects.toMatchObject({ status: 404 });
    expect(searchMedia).not.toHaveBeenCalled();
  });
  test("relays native bytes privately with safe response headers", async () => {
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    searchMedia.mockResolvedValueOnce({ ok: true, bytes: bytes.buffer, contentType: "image/png" });
    const response = await GET(event(true));
    expect(searchMedia).toHaveBeenLastCalledWith("session-token", expect.any(AbortSignal), path);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
  });
  test("provider failure never becomes a successful image response", async () => {
    searchMedia.mockResolvedValueOnce({ ok: false, code: "search.unavailable" });
    await expect(GET(event(true))).rejects.toMatchObject({ status: 503 });
  });
});
