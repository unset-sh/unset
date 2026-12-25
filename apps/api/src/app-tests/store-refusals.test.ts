// What each route that reads or writes the caller's own repo or space answers when that fails (shared/store-failure.ts).
import { expect, test } from "bun:test";
import { internalApi } from "../app.ts";
import type { Did } from "../shared/identity/index.ts";
import { testDeps, WEB_ORIGIN } from "./test-deps/index.ts";
import { problemOf } from "./test-deps/requests.ts";

const ME = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const OTHER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
const FAILURES = [
  ["session_ended", 401, "Unauthorized"],
  ["scope_missing", 403, "Forbidden"],
  ["failed", 502, "Bad Gateway"],
  ["pds_unreachable", 503, "Service Unavailable"],
] as const;

test.each([
  ["GET", "/me/profile"],
  ["PATCH", "/me/profile", { displayName: "Ada", cid: "" }],
  ["GET", "/me/style"],
  ["PATCH", "/me/style", { accent: "blue", cid: "" }],
  ["GET", "/me/preferences"],
  ["PATCH", "/me/preferences", { searchSafeSearch: 0 }],
  ["GET", "/me/notification-settings"],
  ["PATCH", "/me/notification-settings", { changes: [{ source: "people", show: false }] }],
  ["POST", "/reports", { subject: OTHER, reason: "spam" }],
] as const)("%s %s answers each failure of the caller's data server with its own problem", async (...route) => {
  const [method, path, body] = route;
  for (const [reason, status, title] of FAILURES) {
    const failing = async () => ({ ok: false, reason }) as const;
    const app = internalApi(
      testDeps({
        sessions: {
          current: async () => ({ did: ME, expiresAt: new Date() }),
          viewer: async () => ({ did: ME, userId: "u", sessionId: "s", sessionCreatedAt: new Date(0) }),
        },
        authorizer: { may: async () => "allow" },
        profiles: { get: failing, edit: failing },
        styles: { get: failing, edit: failing },
        preferences: { get: failing, edit: failing },
        notificationSettings: { list: failing, edit: failing },
        report: async () => ({ ok: false, failure: reason }),
      }),
    );
    const response = await app.handle(
      new Request(`http://backend${path}`, {
        method,
        headers: { "content-type": "application/json", origin: WEB_ORIGIN, cookie: "s=1" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    expect(response.status).toBe(status);
    expect(await problemOf(response)).toEqual({ type: "about:blank", title, status, code: reason });
  }
});
