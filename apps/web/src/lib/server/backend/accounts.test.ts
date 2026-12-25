// backend/accounts.ts: what each backend answer becomes for a route. A refusal backend documents is its catalog code;
// a session that is gone says so; anything outside the contract, or a backend that does not answer, is unavailable.
// The answers below are the server's own route schemas (documented at backend's /openapi/json).
import type { treaty } from "@elysia/eden";
import { describe, expect, test } from "vitest";
import { AppError } from "../../errors/index.ts";
import { type Accounts, createBackendAccounts } from "./accounts.ts";
import type { ServerApp } from "./client.ts";
import { unreachable } from "./accounts-test-fixtures.ts";

const NONCE = `${"A".repeat(42)}Q`;
const TOKEN = "s".repeat(32);
const EXPIRES_AT = new Date(Date.now() + 3 * 86_400_000).toISOString();

/** True only for `any`: the server's type must never degrade to it here, or Eden checks nothing. */
type IsAny<T> = 0 extends 1 & T ? true : false;
type Api = ReturnType<typeof treaty<ServerApp>>;
const typed: [
  IsAny<Api>,
  IsAny<Api["me"]["profile"]["get"]>,
  IsAny<Awaited<ReturnType<Api["me"]["profile"]["get"]>>["data"]>,
  IsAny<Extract<Awaited<ReturnType<Accounts["profile"]>>, { ok: true }>["profile"]>,
  IsAny<Parameters<Accounts["editProfile"]>[1]>,
] = [false, false, false, false, false];

type Seen = { url: string; method: string; headers: Headers; body: unknown; signal: AbortSignal | null | undefined };

/** Accounts over a backend that answers `status` with `body`, recording what it was sent. */
function over(status: number, body?: unknown) {
  const seen: Seen[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({
      url: input instanceof Request ? input.url : input.toString(),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body,
      signal: init?.signal,
    });
    if (body === undefined) return new Response(null, { status });
    const problem = status >= 400;
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": problem ? "application/problem+json" : "application/json" },
    });
  }) as typeof fetch;
  return { accounts: createBackendAccounts({ url: "http://backend.internal:3000", fetcher }), seen };
}

const problem = (status: number, code: string) => ({ type: "about:blank", title: "x", status, code });
const deadline = () => AbortSignal.timeout(5000);

describe("backend accounts", () => {
  test("metadata_is_fetched_without_browser_credentials_under_the_deadline", async () => {
    const metadata = {
      client_id: "https://unset.example/oauth-client-metadata.json",
      application_type: "web",
      redirect_uris: ["https://unset.example/auth/callback"],
      scope: "atproto",
      response_types: ["code"],
      grant_types: ["authorization_code", "refresh_token"],
      dpop_bound_access_tokens: true,
      token_endpoint_auth_method: "private_key_jwt",
      token_endpoint_auth_signing_alg: "ES256",
      jwks: {
        keys: [{ kty: "EC", crv: "P-256", alg: "ES256", kid: "public-test", x: "A".repeat(43), y: "B".repeat(43) }],
      },
    };
    const { accounts, seen } = over(200, metadata);
    const signal = deadline();
    expect(JSON.parse(await accounts.oauthClientMetadata(signal))).toEqual(metadata);
    expect(seen[0]?.url).toBe("http://backend.internal:3000/auth/oauth-client-metadata");
    expect(seen[0]?.headers.has("authorization")).toBe(false);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(seen[0]?.signal).toBe(signal);
    await expect(over(503, problem(503, "failed")).accounts.oauthClientMetadata(deadline())).rejects.toThrow(
      "service.unavailable",
    );
  });

  test("service_did_document_is_relayed_as_json_and_absent_as_null", async () => {
    const document = {
      "@context": ["https://www.w3.org/ns/did/v1"],
      id: "did:web:unset.test",
      verificationMethod: [
        {
          id: "did:web:unset.test#atproto",
          type: "Multikey",
          controller: "did:web:unset.test",
          publicKeyMultibase: "zQ3s",
        },
      ],
    };
    const { accounts, seen } = over(200, document);
    expect(JSON.parse((await accounts.serviceDidDocument(deadline())) ?? "null")).toEqual(document);
    expect(seen[0]?.url).toBe("http://backend.internal:3000/auth/service-did-document");
    expect(await over(404, problem(404, "not_found")).accounts.serviceDidDocument(deadline())).toBeNull();
    await expect(over(503, problem(503, "failed")).accounts.serviceDidDocument(deadline())).rejects.toThrow(
      "service.unavailable",
    );
  });

  test("the_api_type_is_not_any", () => {
    expect(typed).toEqual([false, false, false, false, false]);
  });

  test("start_sends_the_handle_and_nonce_and_returns_the_url", async () => {
    const { accounts, seen } = over(200, { url: "https://pds.example/oauth/authorize?request_uri=x" });
    expect(await accounts.startSignIn("alice.example.com", NONCE, deadline())).toEqual({
      ok: true,
      url: "https://pds.example/oauth/authorize?request_uri=x",
    });
    expect(seen[0]).toMatchObject({
      url: "http://backend.internal:3000/auth/sign-in/atproto",
      method: "POST",
      body: { handle: "alice.example.com", nonce: NONCE },
    });
    expect(seen[0]?.headers.has("authorization")).toBe(false);
  });

  test("start_maps_each_documented_refusal", async () => {
    for (const [status, code, expected] of [
      [400, "handle_unverified", "login.handle_unverified"],
      [400, "handle_not_found", "login.handle_not_found"],
      [400, "invalid_request", "login.handle_invalid"],
      [422, "invalid_request", "login.handle_invalid"],
      [503, "identity_unavailable", "login.identity_unavailable"],
      [503, "pds_unreachable", "login.pds_unreachable"],
      [502, "failed", "login.failed"],
      [400, "already_signed_in", "login.already_signed_in"],
    ] as const) {
      const { accounts } = over(status, problem(status, code));
      expect(await accounts.startSignIn("alice.example.com", NONCE, deadline())).toEqual({ ok: false, code: expected });
    }
  });

  test("complete_returns_the_token_and_maps_each_refusal", async () => {
    const { accounts, seen } = over(200, { sessionToken: TOKEN, expiresAt: EXPIRES_AT });
    expect(
      await accounts.completeSignIn(
        "code=c&state=s&iss=x",
        NONCE,
        { userAgent: "Firefox/140.0", address: null, held: null },
        deadline(),
      ),
    ).toEqual({
      ok: true,
      token: TOKEN,
      expiresAt: EXPIRES_AT,
    });
    expect(seen[0]?.body).toEqual({ query: "code=c&state=s&iss=x", nonce: NONCE });
    // The member's browser's User-Agent goes as the call's own, so backend can name the session.
    expect(seen[0]?.headers.get("user-agent")).toBe("Firefox/140.0");
    for (const [status, code, expected] of [
      [400, "consent_denied", "login.consent_denied"],
      [400, "expired", "login.expired"],
      [400, "state_mismatch", "login.state_mismatch"],
      [400, "account_mismatch", "login.account_mismatch"],
      [400, "other_account", "login.other_account"],
      [400, "scope_missing", "login.scope_insufficient"],
      [503, "pds_unreachable", "login.pds_unreachable"],
      [502, "failed", "login.failed"],
    ] as const) {
      const refused = over(status, problem(status, code)).accounts;
      expect(
        await refused.completeSignIn("code=c", NONCE, { userAgent: null, address: null, held: null }, deadline()),
      ).toEqual({
        ok: false,
        code: expected,
      });
    }
  });

  test("callback_success_requires_a_transportable_token", async () => {
    for (const token of ["", "é", "a b", "a\r\nb", "a\n", "a\r", "a\u2028", "a;b", "a=b", "=", "a".repeat(1025)]) {
      const { accounts } = over(200, { sessionToken: token, expiresAt: EXPIRES_AT });
      await expect(
        accounts.completeSignIn("code=c", NONCE, { userAgent: null, address: null, held: null }, deadline()),
      ).rejects.toThrow("service.unavailable");
    }
    for (const token of ["opaque-token._~+/==", "/".repeat(1024)]) {
      const { accounts } = over(200, { sessionToken: token, expiresAt: EXPIRES_AT });
      expect(
        await accounts.completeSignIn("code=c", NONCE, { userAgent: null, address: null, held: null }, deadline()),
      ).toEqual({
        ok: true,
        token,
        expiresAt: EXPIRES_AT,
      });
    }
  });

  test("callback_and_current_session_require_a_future_date_time", async () => {
    for (const expiresAt of [
      undefined,
      null,
      123,
      "",
      "not a date",
      "2099",
      "2099-02-30T00:00:00.000Z",
      "+010000-01-01T00:00:00.000Z",
      new Date(0).toISOString(),
    ]) {
      const callback = over(200, { sessionToken: TOKEN, expiresAt }).accounts;
      await expect(
        callback.completeSignIn("code=c", NONCE, { userAgent: null, address: null, held: null }, deadline()),
      ).rejects.toThrow("service.unavailable");
      const current = over(200, { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", expiresAt, email: "confirmed" }).accounts;
      await expect(current.memberOf(TOKEN, null, deadline())).rejects.toThrow("service.unavailable");
    }
  });

  test("chat_passkeys_are_listed_and_one_is_removed_by_id", async () => {
    const passkey = {
      id: "AAAAAAAAAAAAAAAAAAAAAA",
      createdAt: "2026-12-02T01:00:00.000Z",
      lastUsedAt: null,
      unlocks: true,
    };
    const listed = over(200, { data: [passkey] });
    expect(await listed.accounts.chatPasskeys(TOKEN, deadline())).toEqual({ ok: true, passkeys: [passkey] });
    expect(listed.seen[0]?.url).toBe("http://backend.internal:3000/me/chat/passkeys");
    const removed = over(204);
    expect(await removed.accounts.removeChatPasskey(TOKEN, passkey.id, deadline())).toEqual({ ok: true });
    expect([removed.seen[0]?.method, removed.seen[0]?.url]).toEqual([
      "DELETE",
      `http://backend.internal:3000/me/chat/passkeys/${passkey.id}`,
    ]);
    for (const [status, code, expected] of [
      [403, "passkey_required", "security.passkey_required"],
      [404, "not_found", "security.not_found"],
      [503, "chat_unavailable", "chat.unavailable"],
    ] as const) {
      const refused = over(status, problem(status, code)).accounts;
      expect(await refused.removeChatPasskey(TOKEN, passkey.id, deadline())).toEqual({ ok: false, code: expected });
    }
  });

  test("installing_a_plugin_without_a_fresh_confirmation_maps_to_its_step", async () => {
    for (const [status, code, expected] of [
      [403, "passkey_required", "security.passkey_required"],
      [403, "sign_in_again", "plugins.sign_in_again"],
      [409, "author_changed", "plugins.author_changed"],
      [409, "switched_off", "plugins.switched_off"],
      [409, "removal_unfinished", "plugins.removal_unfinished"],
    ] as const) {
      const refused = over(status, problem(status, code)).accounts;
      expect(await refused.installPlugin(TOKEN, "hello", [], "did:web:unset.sh", {}, deadline())).toEqual({
        ok: false,
        code: expected,
      });
    }
  });

  test("options_are_saved_to_the_installation_they_were_read_from", async () => {
    const saved = over(204);
    expect(await saved.accounts.savePluginSettings(TOKEN, "hello", "7", { digest: true }, deadline())).toEqual({
      ok: true,
    });
    expect(saved.seen[0]?.body).toEqual({ version: "7", values: { digest: true } });
    const refused = over(409, problem(409, "installation_changed")).accounts;
    expect(await refused.savePluginSettings(TOKEN, "hello", "7", {}, deadline())).toEqual({
      ok: false,
      code: "plugins.settings_changed",
    });
  });

  test("chat_history_is_deleted_and_each_refusal_maps", async () => {
    const deleted = over(204);
    expect(await deleted.accounts.deleteChatHistory(TOKEN, deadline())).toEqual({ ok: true });
    expect([deleted.seen[0]?.method, deleted.seen[0]?.url]).toEqual([
      "DELETE",
      "http://backend.internal:3000/me/chat/history",
    ]);
    for (const [status, code, expected] of [
      [403, "passkey_required", "security.passkey_required"],
      [403, "passkey_missing", "chat.history_needs_passkey"],
      [404, "not_found", "chat.no_history"],
      [503, "chat_unavailable", "chat.unavailable"],
    ] as const) {
      const refused = over(status, problem(status, code)).accounts;
      expect(await refused.deleteChatHistory(TOKEN, deadline())).toEqual({ ok: false, code: expected });
    }
  });

  test("devices_lists_the_member_s_browsers_and_ends_one_by_id", async () => {
    const device = {
      id: "0193b2a8-0000-7000-8000-000000000001",
      current: false,
      label: "Firefox on Linux",
      createdAt: "2026-11-26T01:00:00.000Z",
      lastActiveAt: "2026-11-26T01:00:00.000Z",
      address: "192.0.2.7",
    };
    const listed = over(200, { data: [device] });
    expect(await listed.accounts.devices(TOKEN, deadline())).toEqual({ ok: true, devices: [device] });
    expect([listed.seen[0]?.url, listed.seen[0]?.headers.get("authorization")]).toEqual([
      "http://backend.internal:3000/me/sessions",
      `Bearer ${TOKEN}`,
    ]);
    const ended = over(204);
    expect(await ended.accounts.endDevice(TOKEN, device.id, deadline())).toEqual({ ok: true });
    expect([ended.seen[0]?.method, ended.seen[0]?.url]).toEqual([
      "DELETE",
      `http://backend.internal:3000/me/sessions/${device.id}`,
    ]);
    for (const [status, code, expected] of [
      [403, "sign_in_again", "devices.sign_in_again"],
      [403, "forbidden", "devices.forbidden"],
      [409, "current_session", "devices.current"],
      [404, "not_found", "devices.not_found"],
      [422, "invalid_request", "devices.not_found"],
      [503, "authorization_unavailable", "devices.unavailable"],
    ] as const) {
      const refused = over(status, problem(status, code)).accounts;
      expect(await refused.endDevice(TOKEN, device.id, deadline())).toEqual({ ok: false, code: expected });
    }
    const gone = over(401, problem(401, "no_session")).accounts;
    expect(await gone.devices(TOKEN, deadline())).toEqual({
      ok: false,
      code: "login.session_ended",
      sessionEnded: true,
    });
  });

  test("delete_account_sends_the_session_and_maps_every_refusal", async () => {
    const deleted = over(204);
    expect(await deleted.accounts.deleteAccount(TOKEN, deadline())).toEqual({
      ok: true,
      finished: true,
      recordsLeft: false,
    });
    expect(await over(202).accounts.deleteAccount(TOKEN, deadline())).toEqual({
      ok: true,
      finished: false,
      recordsLeft: false,
    });
    for (const [status, finished] of [
      [200, true],
      [202, false],
    ] as const) {
      const { accounts } = over(status, { finished, recordsLeft: true });
      expect(await accounts.deleteAccount(TOKEN, deadline(), { records: "delete" })).toEqual({
        ok: true,
        finished,
        recordsLeft: true,
      });
    }
    expect([deleted.seen[0]?.method, deleted.seen[0]?.url, deleted.seen[0]?.headers.get("authorization")]).toEqual([
      "DELETE",
      "http://backend.internal:3000/me/account",
      `Bearer ${TOKEN}`,
    ]);
    const withRecords = over(204);
    await withRecords.accounts.deleteAccount(TOKEN, deadline(), { records: "delete" });
    expect(withRecords.seen[0]?.url).toBe("http://backend.internal:3000/me/account?records=delete");
    for (const [status, code, expected] of [
      [403, "sign_in_again", "account.sign_in_again"],
      [403, "passkey_required", "security.passkey_required"],
      [403, "forbidden", "account.forbidden"],
      [503, "authorization_unavailable", "account.unavailable"],
      [503, "failed", "account.delete_failed"],
      [503, "records_failed", "account.records_failed"],
      [403, "records_refused", "account.records_refused"],
      [409, "deletion_changed", "account.deletion_changed"],
      [422, "invalid_request", "account.unavailable"],
    ] as const) {
      const refused = over(status, problem(status, code)).accounts;
      expect(await refused.deleteAccount(TOKEN, deadline())).toEqual({ ok: false, code: expected });
    }
    expect(await over(401, problem(401, "no_session")).accounts.deleteAccount(TOKEN, deadline())).toEqual({
      ok: false,
      code: "login.session_ended",
      sessionEnded: true,
    });
    // A code outside the route's contract, or no answer at all, is unavailable.
    await expect(over(403, problem(403, "untrusted_origin")).accounts.deleteAccount(TOKEN, deadline())).rejects.toThrow(
      "service.unavailable",
    );
    await expect(over(500).accounts.deleteAccount(TOKEN, deadline())).rejects.toThrow("service.unavailable");
  });

  test("notifications_reads_the_inbox_and_marks_and_dismisses_by_id", async () => {
    const entry = {
      id: "00000000-0000-4000-8000-000000000001",
      reason: "sign_in",
      topic: null,
      text: null,
      sentAt: "2026-11-28T06:30:25.000Z",
      seen: false,
    };
    // Whom an entry is about has to reach the page: it opens and matches entries by these.
    const about = { ...entry, plugin: null, place: null };
    const friend = {
      ...about,
      reason: "friend_request",
      topic: "ada.example.com",
      member: `did:plc:${"a".repeat(24)}`,
    };
    const joined = { ...about, reason: "community_accepted", topic: "riders", community: `did:plc:${"c".repeat(24)}` };
    const listed = over(200, { data: [entry, friend, joined], count: 1, cursor: entry.id });
    const signal = deadline();
    expect(await listed.accounts.notifications(TOKEN, signal, 5)).toEqual({
      ok: true,
      list: { entries: [entry, friend, joined], count: 1, next: entry.id, heldBack: false },
    });
    expect([listed.seen[0]?.method, listed.seen[0]?.url, listed.seen[0]?.headers.get("authorization")]).toEqual([
      "GET",
      "http://backend.internal:3000/me/notifications?limit=5",
      `Bearer ${TOKEN}`,
    ]);
    expect(listed.seen[0]?.headers.has("cookie")).toBe(false);
    expect(listed.seen[0]?.signal).toBe(signal);
    expect(await over(200, { data: [], count: 0 }).accounts.notifications(TOKEN, deadline(), 50)).toEqual({
      ok: true,
      list: { entries: [], count: 0, next: null, heldBack: false },
    });
    const narrowed = over(200, { data: [], count: 3 });
    await narrowed.accounts.notifications(TOKEN, signal, 50, { filter: "unread", after: "17_x" });
    const { searchParams } = new URL(narrowed.seen[0]?.url ?? "");
    expect(Object.fromEntries(searchParams)).toEqual({ limit: "50", filter: "unread", cursor: "17_x" });
    const calls = [
      [
        "seen",
        { upTo: entry.id },
        (a: ReturnType<typeof over>["accounts"]) => a.markNotificationsSeen(TOKEN, signal, entry.id),
      ],
      [
        "dismissals",
        { ids: [entry.id] },
        (a: ReturnType<typeof over>["accounts"]) => a.dismissNotifications(TOKEN, signal, [entry.id]),
      ],
      [
        "dismissals",
        { upTo: entry.id },
        (a: ReturnType<typeof over>["accounts"]) => a.dismissNotificationsUpTo(TOKEN, signal, entry.id),
      ],
    ] as const;
    for (const [path, body, run] of calls) {
      const sent = over(204);
      expect(await run(sent.accounts)).toEqual({ ok: true });
      expect(sent.seen[0]).toMatchObject({
        method: "POST",
        url: `http://backend.internal:3000/me/notifications/${path}`,
        body,
      });
      expect(sent.seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
      expect(sent.seen[0]?.headers.has("cookie")).toBe(false);
      expect(sent.seen[0]?.signal).toBe(signal);
    }
  });

  test.each([
    ["list", (a: Accounts, signal: AbortSignal) => a.notifications(TOKEN, signal, 5)],
    [
      "seen",
      (a: Accounts, signal: AbortSignal) =>
        a.markNotificationsSeen(TOKEN, signal, "00000000-0000-4000-8000-000000000001"),
    ],
    [
      "dismissals_by_id",
      (a: Accounts, signal: AbortSignal) =>
        a.dismissNotifications(TOKEN, signal, ["00000000-0000-4000-8000-000000000001"]),
    ],
    [
      "dismissals_up_to",
      (a: Accounts, signal: AbortSignal) =>
        a.dismissNotificationsUpTo(TOKEN, signal, "00000000-0000-4000-8000-000000000001"),
    ],
  ] as const)("notification_%s_transport_failure_is_unavailable", async (_operation, run) => {
    const fetcher = Object.assign(async () => Promise.reject(unreachable()), {
      preconnect: fetch.preconnect,
    });
    const accounts = createBackendAccounts({ url: "http://backend.internal:3000", fetcher });
    await expect(run(accounts, deadline())).rejects.toThrow("service.unavailable");
  });

  test("notification_refusals_are_mapped_and_say_when_the_session_is_gone", async () => {
    for (const [status, code, expected] of [
      [401, "no_session", { ok: false, code: "login.session_ended", sessionEnded: true }],
      [403, "forbidden", { ok: false, code: "notifications.forbidden" }],
      [422, "invalid_request", { ok: false, code: "http.bad_request" }],
      [503, "authorization_unavailable", { ok: false, code: "notifications.unavailable" }],
      [500, "failed", { ok: false, code: "notifications.unavailable" }],
    ] as const) {
      const refused = over(status, problem(status, code)).accounts;
      expect(await refused.notifications(TOKEN, deadline(), 5)).toEqual(expected);
      expect(await refused.markNotificationsSeen(TOKEN, deadline(), "x")).toEqual(expected);
      expect(await refused.dismissNotifications(TOKEN, deadline(), ["x"])).toEqual(expected);
      expect(await refused.dismissNotificationsUpTo(TOKEN, deadline(), "x")).toEqual(expected);
    }
    await expect(
      over(403, problem(403, "untrusted_origin")).accounts.notifications(TOKEN, deadline(), 5),
    ).rejects.toThrow(AppError);
  });

  test("the owner's cards are every card on the page, an unknown one included, and nothing web cannot edit", async () => {
    const cards = [
      { kind: "text", text: "", rkey: "3jzfcijpj2z2a", cid: "bafyone" },
      { kind: "skills", items: [], rkey: "3jzfcijpj2z2b", cid: "baftwo", layout: { x: 0, y: 2, w: 2, h: 1 } },
      { kind: "unknown", rkey: "3jzfcijpj2z2c", cid: "bafthree", surface: "plain" },
    ];
    const { accounts, seen } = over(200, { cards });
    expect(await accounts.ownCards(TOKEN, deadline())).toEqual({ ok: true, cards });
    expect(seen[0]?.url).toBe("http://backend.internal:3000/me/page/documents");
    for (const odd of [
      { kind: "poll", rkey: "3jzfcijpj2z2d", cid: "baffour" },
      { kind: "toString", rkey: "3jzfcijpj2z2d", cid: "baffour" },
      { kind: "skills", items: [], rkey: "", cid: "baffour" },
      { kind: "skills", items: [], rkey: "3jzfcijpj2z2d", cid: "" },
    ]) {
      await expect(over(200, { cards: [odd] }).accounts.ownCards(TOKEN, deadline())).rejects.toThrow(AppError);
    }
  });

  test("a public profile is read with no session", async () => {
    const profile = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", handle: "handle.invalid", displayName: "Ada" };
    const cards = [
      { kind: "text", text: "A day on the coast." },
      { kind: "skills", items: ["Svelte"], layout: { x: 0, y: 2, w: 2, h: 1 } },
    ];
    const search = { indexable: true, title: "Ada — notes" };
    const style = { accent: "default", typography: "default" };
    const { accounts, seen } = over(200, { ...profile, cards, search, style });
    expect(await accounts.publicProfile(profile.did, deadline())).toEqual({ ok: true, profile, cards, search, style });
    expect(seen[0]?.headers.has("authorization")).toBe(false);
    expect(seen[0]?.url).toBe(`http://backend.internal:3000/users/${encodeURIComponent(profile.did)}/profile`);
    await expect(
      over(200, { ...profile, cards: [{ kind: "text", text: " " }] }).accounts.publicProfile("x", deadline()),
    ).rejects.toThrow(AppError);
    const missing = over(404, problem(404, "not_found")).accounts;
    expect(await missing.publicProfile("missing.example", deadline())).toEqual({ ok: false, code: "http.not_found" });
    await expect(over(400, problem(400, "invalid_request")).accounts.publicProfile("x", deadline())).resolves.toEqual({
      ok: false,
      code: "http.not_found",
    });
    await expect(
      over(503, problem(503, "pds_unreachable")).accounts.publicProfile(profile.did, deadline()),
    ).resolves.toEqual({
      ok: false,
      code: "service.unavailable",
    });
  });

  test("search_choices_are_read_and_saved_with_the_session_and_each_refusal_is_mapped", async () => {
    const choices = { searchEngines: true, aiSearch: false, title: "Ada" };
    const read = over(200, choices);
    expect(await read.accounts.searchChoices(TOKEN, deadline())).toEqual({ ok: true, choices });
    expect(read.seen[0]?.url).toBe("http://backend.internal:3000/me/discoverability");
    expect(read.seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    const saved = over(200, choices);
    expect(await saved.accounts.setSearchChoices(TOKEN, choices, deadline())).toEqual({ ok: true, choices });
    expect(saved.seen[0]).toMatchObject({ method: "PUT", body: choices });
    const tooLong = over(400, { ...problem(400, "text_too_long"), field: "title" });
    expect(await tooLong.accounts.setSearchChoices(TOKEN, choices, deadline())).toEqual({
      ok: false,
      code: "profile.too_long",
      field: "title",
    });
    for (const [status, code, mapped] of [
      [401, "no_session", "login.session_ended"],
      [403, "forbidden", "profile.forbidden"],
      [503, "authorization_unavailable", "discoverability.unavailable"],
      [400, "text_invalid", "profile.invalid"],
      [500, "failed", "discoverability.unavailable"],
    ] as const) {
      const refused = await over(status, problem(status, code)).accounts.setSearchChoices(TOKEN, choices, deadline());
      expect(refused).toMatchObject({ ok: false, code: mapped });
    }
    await expect(over(409, problem(409, "conflict")).accounts.searchChoices(TOKEN, deadline())).rejects.toThrow(
      "service.unavailable",
    );
  });

  test("the_listing_is_read_with_no_session_and_any_failure_throws", async () => {
    const members = [{ did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", handle: "ada.example.com" }];
    const { accounts, seen } = over(200, { data: members });
    expect(await accounts.listedMembers("ai-search", deadline())).toEqual(members);
    expect(seen[0]?.url).toBe("http://backend.internal:3000/discoverable-profiles?for=ai-search");
    expect(seen[0]?.headers.has("authorization")).toBe(false);
    for (const [status, code] of [
      [503, "authorization_unavailable"],
      [500, "failed"],
      [404, "not_found"],
    ] as const) {
      await expect(
        over(status, problem(status, code)).accounts.listedMembers("search-engines", deadline()),
      ).rejects.toThrow(AppError);
    }
  });

  test("a_library_image_is_its_bytes_from_the_address_with_no_session", async () => {
    const file = new Uint8Array([82, 73, 70, 70, 8, 0, 0, 0, 87, 69, 66, 80]);
    const image = {
      did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa",
      rkey: "3jzfcijpj2z2i",
      cid: "bafyreihldkhcwijkde7gx4rpkkuw7pl6lbyu5gieunyc7ihactn5bkd2nm",
    };
    const seen: string[] = [];
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push(input instanceof Request ? input.url : input.toString());
      expect(new Headers(init?.headers).has("authorization")).toBe(false);
      return new Response(file, { headers: { "content-type": "application/octet-stream" } });
    }) as typeof fetch;
    const accounts = createBackendAccounts({ url: "http://backend.internal:3000", fetcher });
    const read = await accounts.libraryImage(image, deadline());
    expect(read.ok && new Uint8Array(read.bytes)).toEqual(file);
    expect(seen).toEqual([
      `http://backend.internal:3000/users/${encodeURIComponent(image.did)}/images/${image.rkey}/${image.cid}`,
    ]);
    expect(await over(404, problem(404, "not_found")).accounts.libraryImage(image, deadline())).toEqual({
      ok: false,
      code: "http.not_found",
    });
    expect(await over(502, problem(502, "failed")).accounts.libraryImage(image, deadline())).toEqual({
      ok: false,
      code: "service.unavailable",
    });
    // A JSON answer to an image is out of contract.
    await expect(over(200, { bytes: [] }).accounts.libraryImage(image, deadline())).rejects.toThrow(AppError);
  });

  test("calls_for_a_member_send_the_token_as_a_bearer_and_no_cookie", async () => {
    const session = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", expiresAt: EXPIRES_AT, email: "unconfirmed" };
    const { accounts, seen } = over(200, session);
    expect(await accounts.memberOf(TOKEN, null, deadline())).toEqual(session);
    expect(seen[0]?.url).toBe("http://backend.internal:3000/me/session");
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
  });

  test("member_of_carries_the_email_status_and_refuses_one_outside_the_contract", async () => {
    const did = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
    for (const email of ["confirmed", "unconfirmed", "unknown"]) {
      expect(await over(200, { did, expiresAt: EXPIRES_AT, email }).accounts.memberOf(TOKEN, null, deadline())).toEqual(
        {
          did,
          expiresAt: EXPIRES_AT,
          email,
        },
      );
    }
    // An older backend without the field, or a value it does not declare: unavailable, never a guess.
    for (const email of [undefined, "verified", true]) {
      await expect(
        over(200, { did, expiresAt: EXPIRES_AT, email }).accounts.memberOf(TOKEN, null, deadline()),
      ).rejects.toThrow("service.unavailable");
    }
  });

  test("check_email_asks_backend_with_the_bearer_and_maps_every_refusal", async () => {
    const { accounts, seen } = over(200, { email: "confirmed" });
    expect(await accounts.checkEmail(TOKEN, deadline())).toEqual({ ok: true, email: "confirmed" });
    expect(seen[0]?.method).toBe("POST");
    expect(seen[0]?.url).toBe("http://backend.internal:3000/me/email/check");
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(await over(401, problem(401, "no_session")).accounts.checkEmail(TOKEN, deadline())).toEqual({
      ok: false,
      code: "login.session_ended",
      sessionEnded: true,
    });
    for (const [status, code] of [
      [503, "pds_unreachable"],
      [500, "failed"],
    ] as const) {
      expect(await over(status, problem(status, code)).accounts.checkEmail(TOKEN, deadline())).toEqual({
        ok: false,
        code: "email.unavailable",
      });
    }
    await expect(over(200, { email: "maybe" }).accounts.checkEmail(TOKEN, deadline())).rejects.toThrow(
      "service.unavailable",
    );
    await expect(over(403, problem(403, "untrusted_origin")).accounts.checkEmail(TOKEN, deadline())).rejects.toThrow(
      "service.unavailable",
    );
  });

  test("member_of_is_null_for_no_session_and_throws_when_backend_cannot_say", async () => {
    expect(await over(401, problem(401, "no_session")).accounts.memberOf(TOKEN, null, deadline())).toBeNull();
    await expect(over(500, problem(500, "failed")).accounts.memberOf(TOKEN, null, deadline())).rejects.toThrow(
      "service.unavailable",
    );
  });

  test("sign_out_tells_ended_from_failed", async () => {
    expect(await over(204).accounts.signOut(TOKEN, null, deadline())).toBe("ok");
    expect(await over(401, problem(401, "no_session")).accounts.signOut(TOKEN, null, deadline())).toBe("ended");
    expect(await over(503, problem(503, "failed")).accounts.signOut(TOKEN, null, deadline())).toEqual({
      ok: false,
      code: "logout.failed",
    });
  });

  test("profile_keeps_a_date_like_display_name_a_string", async () => {
    const profile = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", handle: "alice.example.com", displayName: "2026-11-24" };
    expect(await over(200, profile).accounts.profile(TOKEN, deadline())).toEqual({ ok: true, profile });
  });

  test("profile_refusals_say_when_the_session_is_gone", async () => {
    for (const [status, code, expected] of [
      [401, "no_session", { ok: false, code: "login.session_ended", sessionEnded: true }],
      [401, "session_ended", { ok: false, code: "login.reconnect" }],
      [403, "scope_missing", { ok: false, code: "login.scope_insufficient" }],
      [403, "forbidden", { ok: false, code: "profile.forbidden" }],
      [502, "failed", { ok: false, code: "profile.pds_unavailable" }],
      [503, "pds_unreachable", { ok: false, code: "profile.pds_unavailable" }],
      [503, "authorization_unavailable", { ok: false, code: "service.unavailable" }],
    ] as const) {
      expect(await over(status, problem(status, code)).accounts.profile(TOKEN, deadline())).toEqual(expected);
    }
  });

  test("edit_profile_sends_a_patch_and_maps_each_refusal", async () => {
    const profile = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", displayName: "Alice", description: "Designer" };
    const { accounts, seen } = over(200, profile);
    const edit = { displayName: "Alice", description: "Designer", cid: "cid" };
    expect(await accounts.editProfile(TOKEN, edit, deadline())).toEqual({ ok: true, profile });
    expect(seen[0]).toMatchObject({ method: "PATCH", body: edit });
    for (const [status, code, expected] of [
      [400, "text_invalid", "profile.invalid"],
      [400, "text_too_long", "profile.too_long"],
      [403, "forbidden", "profile.forbidden"],
      [409, "conflict", "profile.conflict"],
      [502, "failed", "profile.pds_unavailable"],
      [503, "authorization_unavailable", "service.unavailable"],
    ] as const) {
      const refused = over(status, problem(status, code)).accounts;
      expect(await refused.editProfile(TOKEN, { displayName: "Alice", cid: "" }, deadline())).toEqual({
        ok: false,
        code: expected,
      });
    }
  });

  test("a_refused_field_is_named_only_when_it_is_one_the_profile_has", async () => {
    const named = (field: unknown) => over(400, { ...problem(400, "text_too_long"), field }).accounts;
    expect(await named("description").editProfile(TOKEN, { description: "x", cid: "" }, deadline())).toEqual({
      ok: false,
      code: "profile.too_long",
      field: "description",
    });
    for (const field of ["handle", "__proto__", 7]) {
      expect(await named(field).editProfile(TOKEN, { description: "x", cid: "" }, deadline())).toEqual({
        ok: false,
        code: "profile.too_long",
      });
    }
  });

  test("visibility_is_read_and_set_and_each_refusal_mapped", async () => {
    expect(await over(200, { visibility: "signed-in" }).accounts.visibility(TOKEN, deadline())).toEqual({
      ok: true,
      visibility: "signed-in",
    });
    const { accounts, seen } = over(200, { visibility: "owner-only" });
    expect(await accounts.setVisibility(TOKEN, "owner-only", deadline())).toEqual({
      ok: true,
      visibility: "owner-only",
    });
    expect(seen[0]).toMatchObject({ method: "PATCH", body: { visibility: "owner-only" } });
    for (const [status, code, expected] of [
      [401, "session_ended", { ok: false, code: "login.reconnect" }],
      [409, "conflict", { ok: false, code: "privacy.conflict" }],
      [503, "authorization_unavailable", { ok: false, code: "privacy.unavailable" }],
      [503, "pds_unreachable", { ok: false, code: "privacy.unavailable" }],
      [502, "record_invalid", { ok: false, code: "profile.invalid" }],
    ] as const) {
      const refused = over(status, problem(status, code)).accounts;
      expect(await refused.setVisibility(TOKEN, "public", deadline())).toEqual(expected);
    }
  });

  test("an_answer_outside_the_contract_is_unavailable", async () => {
    for (const [status, body] of [
      [403, problem(403, "untrusted_origin")],
      [400, problem(400, "made_up")],
      [400, { code: "__proto__" }],
      [500, "not json"],
      [404, undefined],
    ] as const) {
      await expect(over(status, body).accounts.profile(TOKEN, deadline())).rejects.toThrow(AppError);
    }
  });

  test("a_backend_that_does_not_answer_is_unavailable_with_its_cause_unsent", async () => {
    const down = createBackendAccounts({
      url: "http://backend.internal:3000",
      fetcher: (async () => Promise.reject(unreachable())) as unknown as typeof fetch,
    });
    const refused = down.startSignIn("alice.example.com", NONCE, deadline());
    await expect(refused).rejects.toThrow(AppError);
    await expect(refused).rejects.toThrow("service.unavailable");
    await expect(down.memberOf(TOKEN, null, deadline())).rejects.toThrow("service.unavailable");
    await expect(down.signOut(TOKEN, null, deadline())).rejects.toThrow("service.unavailable");
  });

  test("malformed_json_is_unavailable_without_exposing_the_parser_error", async () => {
    const fetcher = Object.assign(
      async () => new Response("{", { status: 200, headers: { "content-type": "application/json" } }),
      { preconnect: fetch.preconnect },
    );
    const accounts = createBackendAccounts({ url: "http://backend.internal:3000", fetcher });
    const refused = accounts.profile(TOKEN, deadline());
    await expect(refused).rejects.toThrow(AppError);
    await expect(refused).rejects.toMatchObject({ code: "service.unavailable", message: "service.unavailable" });
  });

  test("a_cancelled_request_is_unavailable_without_exposing_the_abort_reason", async () => {
    const signal = AbortSignal.abort(new Error("synthetic backend cancellation"));
    let received: AbortSignal | null | undefined;
    const fetcher = Object.assign(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        received = init?.signal;
        return Promise.reject(init?.signal?.reason as unknown);
      },
      { preconnect: fetch.preconnect },
    );
    const accounts = createBackendAccounts({ url: "http://backend.internal:3000", fetcher });
    const refused = accounts.profile(TOKEN, signal);
    await expect(refused).rejects.toThrow(AppError);
    await expect(refused).rejects.toMatchObject({ code: "service.unavailable", message: "service.unavailable" });
    expect(received).toBe(signal);
  });

  test("a_success_without_the_answer_it_promises_is_unavailable", async () => {
    for (const body of [undefined, null, "a page of a proxy"]) {
      const { accounts } = over(body === undefined ? 204 : 200, body);
      await expect(accounts.profile(TOKEN, deadline())).rejects.toMatchObject({ code: "service.unavailable" });
      await expect(accounts.passkeys(TOKEN, deadline())).rejects.toMatchObject({ code: "service.unavailable" });
      await expect(accounts.listedMembers("search-engines", deadline())).rejects.toMatchObject({
        code: "service.unavailable",
      });
    }
  });

  test.each([
    ["read", "service.unavailable", (a: Accounts, signal: AbortSignal) => a.profile(TOKEN, signal)],
    [
      "write",
      "http.outcome_unknown",
      (a: Accounts, signal: AbortSignal) => a.addBookmark(TOKEN, { subject: "at://did:plc:a/b/c", key: "k" }, signal),
    ],
  ] as const)("a_%s_left_while_backend_is_silent_stops_once_and_has_no_known_outcome", async (_kind, code, run) => {
    const leaving = new AbortController();
    const asked: string[] = [];
    let stopped = 0;
    const fetcher = Object.assign(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_answer, lost) => {
          asked.push(init?.method ?? "GET");
          init?.signal?.addEventListener("abort", () => {
            stopped += 1;
            lost(init.signal?.reason as Error);
          });
          leaving.abort();
        }),
      { preconnect: fetch.preconnect },
    );
    const outcome = run(createBackendAccounts({ url: "http://backend.internal:3000", fetcher }), leaving.signal);
    // Thrown, never a refusal: a refusal says the write did not happen, and nobody knows that here.
    await expect(outcome).rejects.toMatchObject({ code });
    expect({ asked: asked.length, stopped }).toEqual({ asked: 1, stopped: 1 });
  });

  test("eden_and_raw_upload_share_the_supplied_tls_and_keep_their_request_options", async () => {
    const tls = { cert: "synthetic-cert", key: "synthetic-key", ca: "synthetic-ca" };
    const draft = { id: "0b9c4f9e-3a52-4d8e-9a7f-1c2d3e4f5a6b", width: 2560, height: 1440 };
    const seen: (Seen & { tls: BunFetchRequestInit["tls"] })[] = [];
    const fetcher = Object.assign(
      async (input: RequestInfo | URL, init?: BunFetchRequestInit) => {
        seen.push({
          url: input instanceof Request ? input.url : input.toString(),
          method: init?.method ?? "GET",
          headers: new Headers(init?.headers),
          body: init?.body,
          signal: init?.signal,
          tls: init?.tls,
        });
        return (input instanceof Request ? input.url : input.toString()).endsWith("/me/images")
          ? Response.json(draft, { status: 201 })
          : Response.json({ data: [], count: 0 });
      },
      { preconnect: fetch.preconnect },
    );
    const accounts = createBackendAccounts({ url: "https://backend.invalid/", fetcher, tls });
    const notificationSignal = deadline();
    expect(await accounts.notifications(TOKEN, notificationSignal, 5)).toEqual({
      ok: true,
      list: { entries: [], count: 0, next: null, heldBack: false },
    });
    const bytes = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], { type: "image/jpeg" });
    const uploadSignal = deadline();
    expect(await accounts.uploadImage(TOKEN, bytes, {}, uploadSignal)).toEqual({ ok: true, draft });
    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatchObject({
      url: "https://backend.invalid/me/notifications?limit=5",
      method: "GET",
    });
    expect(seen[0]?.body).toBeUndefined();
    expect(seen[0]?.signal).toBe(notificationSignal);
    expect(seen[1]).toMatchObject({ url: "https://backend.invalid/me/images", method: "POST" });
    expect(seen[1]?.signal).toBe(uploadSignal);
    expect(seen[1]?.body).toBe(bytes);
    expect(seen[1]?.headers.get("content-type")).toBe("application/octet-stream");
    for (const request of seen) {
      expect(request.tls).toEqual(tls);
      expect(request.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
      expect(request.headers.has("cookie")).toBe(false);
    }
  });

  test("a_picture_goes_as_its_bytes_with_the_bearer_and_comes_back_as_a_draft", async () => {
    const draft = { id: "0b9c4f9e-3a52-4d8e-9a7f-1c2d3e4f5a6b", width: 2560, height: 1440 };
    const { accounts, seen } = over(201, draft);
    const bytes = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], { type: "image/jpeg" });
    const signal = deadline();
    expect(
      await accounts.uploadImage(TOKEN, bytes, { address: "192.0.2.7", userAgent: "Firefox/150.0" }, signal),
    ).toEqual({ ok: true, draft });
    expect(seen[0]?.headers.get("client-address")).toBe("192.0.2.7");
    expect(seen[0]?.headers.get("user-agent")).toBe("Firefox/150.0");
    expect(seen[0]?.url).toBe("http://backend.internal:3000/me/images");
    expect(seen[0]?.method).toBe("POST");
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.get("content-type")).toBe("application/octet-stream");
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(seen[0]?.body).toBe(bytes);
    expect(seen[0]?.signal).toBe(signal);
  });

  test("each_picture_refusal_is_mapped_and_an_answer_outside_the_contract_is_unavailable", async () => {
    for (const [status, code, mapped] of [
      [401, "no_session", { ok: false, code: "login.session_ended", sessionEnded: true }],
      [401, "session_ended", { ok: false, code: "login.reconnect" }],
      [403, "forbidden", { ok: false, code: "picture.forbidden" }],
      [403, "uploads_off", { ok: false, code: "picture.off" }],
      [413, "too_large", { ok: false, code: "picture.too_large" }],
      [413, "payload_too_large", { ok: false, code: "picture.too_large" }],
      [422, "unsupported", { ok: false, code: "picture.unsupported" }],
      [422, "animated", { ok: false, code: "picture.animated" }],
      [422, "unreadable", { ok: false, code: "picture.unreadable" }],
      [422, "too_detailed", { ok: false, code: "picture.too_detailed" }],
      [422, "refused", { ok: false, code: "picture.refused" }],
      [422, "invalid_request", { ok: false, code: "picture.unsupported" }],
      [429, "too_many", { ok: false, code: "picture.too_many" }],
      [503, "busy", { ok: false, code: "picture.busy" }],
      [503, "unavailable", { ok: false, code: "picture.unavailable" }],
      [503, "authorization_unavailable", { ok: false, code: "picture.unavailable" }],
      [500, "failed", { ok: false, code: "picture.unavailable" }],
    ] as const) {
      expect(
        await over(status, problem(status, code)).accounts.uploadImage(
          TOKEN,
          new Blob([new Uint8Array(1)]),
          {},
          deadline(),
        ),
      ).toEqual(mapped);
    }
    for (const [status, body] of [
      [403, problem(403, "untrusted_origin")],
      [201, { id: "not-a-uuid", width: 1, height: 1 }],
      [201, { id: "0b9c4f9e-3a52-4d8e-9a7f-1c2d3e4f5a6b", width: 9999, height: 1 }],
      [500, "not json"],
    ] as const) {
      await expect(
        over(status, body).accounts.uploadImage(TOKEN, new Blob([new Uint8Array(1)]), {}, deadline()),
      ).rejects.toThrow("service.unavailable");
    }
  });

  test("a_save_from_a_sign_in_without_picture_scopes_asks_to_sign_in_again", async () => {
    const { accounts } = over(403, problem(403, "scope_missing"));
    expect(await accounts.saveDocuments(TOKEN, [], deadline())).toEqual({ ok: false, code: "profile.sign_in_again" });
  });

  test("listed_communities_reads_the_public_list_and_none_while_communities_are_off", async () => {
    const riders = { did: "did:plc:cccccccccccccccccccccccc", handle: "riders.c.unset.test", displayName: "Riders" };
    const found = over(200, { data: [riders] });
    expect(await found.accounts.listedCommunities(deadline())).toEqual({ ok: true, communities: [riders] });
    expect(found.seen.map((request) => [request.url, request.headers.get("authorization")])).toEqual([
      ["http://backend.internal:3000/communities", null],
    ]);
    expect(await over(503, problem(503, "communities_unavailable")).accounts.listedCommunities(deadline())).toEqual({
      ok: true,
      communities: [],
    });
    expect(await over(503, problem(503, "host_unreachable")).accounts.listedCommunities(deadline())).toEqual({
      ok: false,
      code: "community.unreachable",
    });
  });

  test("search_people_sends_the_query_or_none_and_maps_its_refusals", async () => {
    const ada = { did: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb", handle: "ada.test", displayName: "Ada" };
    const found = over(200, { data: [ada] });
    expect(await found.accounts.searchPeople(TOKEN, deadline(), "ada", 1)).toEqual({
      ok: true,
      results: [ada],
      next: null,
    });
    expect(await found.accounts.searchPeople(TOKEN, deadline(), null, 1)).toEqual({
      ok: true,
      results: [ada],
      next: null,
    });
    await found.accounts.searchPeople(TOKEN, deadline(), null, 1, "joined");
    expect(found.seen.map((request) => request.url)).toEqual([
      "http://backend.internal:3000/search/people?q=ada",
      "http://backend.internal:3000/search/people",
      "http://backend.internal:3000/search/people?order=joined",
    ]);
    expect(
      await over(503, problem(503, "search_unavailable")).accounts.searchPeople(TOKEN, deadline(), "x", 1),
    ).toEqual({
      ok: false,
      code: "people.unavailable",
    });
  });

  test("search_web_sends_the_query_and_maps_its_refusals", async () => {
    const result = { title: "Bun", url: "https://bun.sh/", snippet: "A runtime", engines: ["brave"], author: "Ada" };
    const found = over(200, { data: [result], partial: false });
    expect(await found.accounts.searchWeb(TOKEN, deadline(), "a&b c")).toEqual({
      ok: true,
      results: [result],
      partial: false,
    });
    expect([found.seen[0]?.url, found.seen[0]?.headers.get("authorization")]).toEqual([
      "http://backend.internal:3000/search/web?q=a%26b%20c&page=1&category=web",
      `Bearer ${TOKEN}`,
    ]);
    expect(await over(503, problem(503, "search_unavailable")).accounts.searchWeb(TOKEN, deadline(), "x")).toEqual({
      ok: false,
      code: "search.unavailable",
    });
    expect(await over(401, problem(401, "no_session")).accounts.searchWeb(TOKEN, deadline(), "x")).toEqual({
      ok: false,
      code: "login.session_ended",
      sessionEnded: true,
    });
  });
  test("search_web_preserves_page_query_and_partial_provenance", async () => {
    const result = { title: "Garden", url: "https://garden.example/", snippet: "", engines: ["brave", "mojeek"] };
    const found = over(200, { data: [result], partial: true });
    expect(await found.accounts.searchWeb(TOKEN, deadline(), '日本 + "a&b"', 3, "news")).toEqual({
      ok: true,
      results: [result],
      partial: true,
    });
    const url = new URL(found.seen[0]?.url ?? "");
    expect(url.searchParams.get("q")).toBe('日本 + "a&b"');
    expect(url.searchParams.get("page")).toBe("3");
    expect(url.searchParams.get("category")).toBe("news");
    expect(found.seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
  });
  test("search_capabilities_preserves_the_operator_media_gate", async () => {
    const found = over(200, { categories: ["web", "images", "news"], media: false });
    expect(await found.accounts.searchCapabilities(TOKEN, deadline())).toEqual({
      ok: true,
      categories: ["web", "images", "news"],
      media: false,
    });
    expect(found.seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
  });
  test("search_media_reads_binary_only_with_an_image_type_and_session", async () => {
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const path = "/image?url=https://example.com/a&h=" + "a".repeat(64);
    const accounts = createBackendAccounts({
      url: "http://backend.internal:3000",
      fetcher: (async (input, init) => {
        expect(new URL(input instanceof Request ? input.url : input).searchParams.get("path")).toBe(path);
        expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
        return new Response(bytes, {
          headers: { "content-type": "application/octet-stream", "x-image-content-type": "image/png" },
        });
      }) as typeof fetch,
    });
    expect(await accounts.searchMedia(TOKEN, deadline(), path)).toEqual({
      ok: true,
      bytes: bytes.buffer,
      contentType: "image/png",
    });
    expect(await over(503, problem(503, "search_unavailable")).accounts.searchMedia(TOKEN, deadline(), path)).toEqual({
      ok: false,
      code: "search.unavailable",
    });
    await expect(over(200, { fake: true }).accounts.searchMedia(TOKEN, deadline(), path)).rejects.toMatchObject({
      code: "service.unavailable",
    });
  });
  test("search_sources_are_encoded_as_the_native_API_csv_without_changing_query", async () => {
    const found = over(200, { data: [], partial: false });
    const query = "!wikipedia :fr Paris";
    await found.accounts.searchWeb(TOKEN, deadline(), query, 2, "web", { engines: ["brave", "duckduckgo"] });
    const params = new URL(found.seen[0]?.url ?? "").searchParams;
    expect(params.get("q")).toBe(query);
    expect(params.get("engines")).toBe("brave,duckduckgo");
  });
  test("search_filters_are_encoded_without_losing_explicit_zero", async () => {
    const found = over(200, { data: [], partial: false });
    await found.accounts.searchWeb(TOKEN, deadline(), "gardens", 3, "news", {
      language: "fr",
      freshness: "month",
      safeSearch: 0,
    });
    const params = new URL(found.seen[0]?.url ?? "").searchParams;
    expect(Object.fromEntries(params)).toEqual({
      q: "gardens",
      page: "3",
      category: "news",
      language: "fr",
      freshness: "month",
      safeSearch: "0",
    });
  });
});
