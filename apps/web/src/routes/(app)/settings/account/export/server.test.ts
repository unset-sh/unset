import { describe, expect, test, vi } from "vitest";
import { AppError } from "#lib/errors/index.ts";
import { GET } from "./+server.ts";
const { exportData } = vi.hoisted(() => ({ exportData: vi.fn() }));
vi.mock("#lib/server/compose.ts", () => ({ services: () => ({ accounts: { exportData } }) }));
const event = (signedIn: boolean, site?: string) =>
  ({
    request: new Request("https://unset.test/settings/account/export", {
      headers: site === undefined ? {} : { "sec-fetch-site": site },
    }),
    locals: { member: signedIn ? { token: "session-token" } : undefined, deadline: AbortSignal.timeout(5000) },
    cookies: { delete: vi.fn(), set: vi.fn() },
  }) as unknown as Parameters<typeof GET>[0];

describe("data export download", () => {
  test("a visitor gets nothing and backend is not asked", async () => {
    exportData.mockClear();
    expect((await GET(event(false))).status).toBe(401);
    expect(exportData).not.toHaveBeenCalled();
  });

  test("a member downloads their export as a file no cache keeps", async () => {
    const data = { account: { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" }, signIns: [{ address: "192.0.2.7" }] };
    exportData.mockResolvedValueOnce({ ok: true, data });
    const response = await GET(event(true));
    expect(exportData).toHaveBeenLastCalledWith("session-token", expect.any(AbortSignal));
    expect(response.headers.get("content-disposition")).toMatch(
      /^attachment; filename="unset-data-\d{4}-\d\d-\d\d\.json"$/,
    );
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual(data);
  });

  test("only a page of ours starts an export: anything else lands on Settings › Account and nothing is asked", async () => {
    exportData.mockClear();
    for (const site of ["cross-site", "same-site", "none"])
      await expect(GET(event(true, site))).rejects.toMatchObject({
        status: 303,
        location: "/settings/account#your-data",
      });
    expect(exportData).not.toHaveBeenCalled();
    for (const site of ["same-origin", undefined]) {
      exportData.mockResolvedValueOnce({ ok: true, data: {} });
      expect((await GET(event(true, site))).status).toBe(200);
    }
  });

  test("a refusal goes back to Settings › Account to say why, never as a file", async () => {
    exportData.mockResolvedValueOnce({ ok: false, code: "export.sign_in_again" });
    await expect(GET(event(true))).rejects.toMatchObject({
      status: 303,
      location: "/settings/account?export_error=export.sign_in_again#your-data",
    });
  });

  test("an export backend never answered goes back to say so, and a redirect or an unknown error is left as it is", async () => {
    exportData.mockRejectedValueOnce(new AppError("service.unavailable"));
    await expect(GET(event(true))).rejects.toMatchObject({
      status: 303,
      location: "/settings/account?export_error=service.unavailable#your-data",
    });
    for (const cause of [{ status: 303, location: "/login" }, new TypeError("broken")]) {
      exportData.mockRejectedValueOnce(cause);
      await expect(GET(event(true))).rejects.toBe(cause);
    }
  });
});
