import { describe, expect, test, vi } from "vitest";
import { GET } from "./+server.ts";
const { libraryImage } = vi.hoisted(() => ({ libraryImage: vi.fn() }));
vi.mock("#lib/server/compose.ts", () => ({ services: () => ({ accounts: { libraryImage } }) }));
const params = {
  did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa",
  rkey: "3lbxyz2kl5c2a",
  cid: "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku",
};
const event = (signedIn: boolean) =>
  ({
    params,
    locals: { member: signedIn ? { token: "session-token" } : undefined, deadline: AbortSignal.timeout(5000) },
  }) as unknown as Parameters<typeof GET>[0];

describe("library image route", () => {
  test("a visitor's picture may be kept by any cache for five minutes", async () => {
    libraryImage.mockResolvedValueOnce({ ok: true, bytes: new Uint8Array([1]) });
    const response = await GET(event(false));
    expect(response.headers.get("cache-control")).toBe("public, max-age=300");
    expect(response.headers.get("vary")).toBeNull();
  });
  test("a member's picture is kept only in their own browser, per session", async () => {
    libraryImage.mockResolvedValueOnce({ ok: true, bytes: new Uint8Array([1]) });
    const response = await GET(event(true));
    expect(libraryImage).toHaveBeenLastCalledWith(expect.anything(), expect.any(AbortSignal), "session-token");
    expect(response.headers.get("cache-control")).toBe("private, max-age=300");
    expect(response.headers.get("vary")).toBe("Cookie");
  });
  test("a refused picture is never answered as one", async () => {
    libraryImage.mockResolvedValueOnce({ ok: false, code: "http.not_found" });
    await expect(GET(event(true))).rejects.toMatchObject({ status: 404 });
  });
});
