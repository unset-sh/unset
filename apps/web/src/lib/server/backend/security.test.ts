import { describe, expect, test } from "vitest";
import { deadline, over, problem, respondWith, TOKEN, unreachable } from "./accounts-test-fixtures.ts";

const ID = "00000000-0000-4000-8000-000000000001";
const PASSKEY = {
  id: ID,
  name: "Fixture",
  provider: "Fixture provider",
  synced: true,
  createdAt: "2026-12-02T01:00:00.000Z",
};
const CEREMONY = { options: { challenge: "synthetic-challenge" }, ceremony: "synthetic-ceremony" };
const RESPONSE = { id: "synthetic-response" };
const CHAT_RESET = "s".repeat(43);

describe("backend security", () => {
  test("passkeys_preserves_names_provider_sync_and_dates", async () => {
    const unnamed = { id: "00000000-0000-4000-8000-000000000002", synced: false, createdAt: PASSKEY.createdAt };
    const { accounts, seen } = over(200, { data: [PASSKEY, unnamed] });
    const signal = deadline();
    expect(await accounts.passkeys(TOKEN, signal)).toEqual({ ok: true, passkeys: [PASSKEY, unnamed] });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      url: "http://backend.internal:3000/me/passkeys",
      method: "GET",
      body: undefined,
      signal,
    });
    expect(seen[0]?.signal).toBe(signal);
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(await over(503, problem(503, "authorization_unavailable")).accounts.passkeys(TOKEN, deadline())).toEqual({
      ok: false,
      code: "security.unavailable",
    });
    await expect(over(400, problem(400, "made_up")).accounts.passkeys(TOKEN, deadline())).rejects.toThrow(
      "service.unavailable",
    );
  });

  test("start_passkey_preserves_the_options_and_ceremony", async () => {
    const { accounts, seen } = over(201, CEREMONY);
    const signal = deadline();
    expect(await accounts.startPasskey(TOKEN, signal)).toEqual({ ok: true, registration: CEREMONY });
    expect(seen[0]).toMatchObject({
      url: "http://backend.internal:3000/me/passkey-registrations",
      method: "POST",
      body: undefined,
      signal,
    });
    expect(seen[0]?.signal).toBe(signal);
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(await over(403, problem(403, "sign_in_again")).accounts.startPasskey(TOKEN, deadline())).toEqual({
      ok: false,
      code: "security.sign_in_again",
    });
  });

  test("add_passkey_sends_the_answer_and_preserves_an_omitted_name", async () => {
    for (const answer of [
      { ceremony: CEREMONY.ceremony, response: RESPONSE, name: "Fixture" },
      { ceremony: CEREMONY.ceremony, response: RESPONSE },
    ]) {
      const { accounts, seen } = over(201, PASSKEY);
      const signal = deadline();
      expect(await accounts.addPasskey(TOKEN, answer, signal)).toEqual({ ok: true, passkey: PASSKEY });
      expect(seen[0]).toMatchObject({ url: "http://backend.internal:3000/me/passkeys", method: "POST", signal });
      expect(seen[0]?.body).toEqual(answer);
      expect(seen[0]?.signal).toBe(signal);
      expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
      expect(seen[0]?.headers.has("cookie")).toBe(false);
    }
    for (const [status, code, expected] of [
      [400, "ceremony_expired", "security.expired"],
      [400, "passkey_refused", "security.refused"],
      [422, "invalid_request", "security.invalid"],
    ] as const) {
      expect(
        await over(status, problem(status, code)).accounts.addPasskey(
          TOKEN,
          { ceremony: CEREMONY.ceremony, response: RESPONSE },
          deadline(),
        ),
      ).toEqual({ ok: false, code: expected });
    }
  });

  test("rename_passkey_sends_the_name_to_its_id", async () => {
    const renamed = { ...PASSKEY, name: "Renamed" };
    const { accounts, seen } = over(200, renamed);
    const signal = deadline();
    expect(await accounts.renamePasskey(TOKEN, ID, "Renamed", signal)).toEqual({ ok: true, passkey: renamed });
    expect(seen[0]).toMatchObject({ url: `http://backend.internal:3000/me/passkeys/${ID}`, method: "PATCH", signal });
    expect(seen[0]?.body).toEqual({ name: "Renamed" });
    expect(seen[0]?.signal).toBe(signal);
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(await over(404, problem(404, "not_found")).accounts.renamePasskey(TOKEN, ID, "Renamed", deadline())).toEqual(
      { ok: false, code: "security.not_found" },
    );
  });

  test("remove_passkey_accepts_a_bodyless_success", async () => {
    const { accounts, seen } = over(204);
    const signal = deadline();
    expect(await accounts.removePasskey(TOKEN, ID, signal)).toEqual({ ok: true });
    expect(seen[0]).toMatchObject({
      url: `http://backend.internal:3000/me/passkeys/${ID}`,
      method: "DELETE",
      body: undefined,
      signal,
    });
    expect(seen[0]?.signal).toBe(signal);
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(await over(403, problem(403, "passkey_required")).accounts.removePasskey(TOKEN, ID, deadline())).toEqual({
      ok: false,
      code: "security.passkey_required",
    });
  });

  test("start_passkey_check_preserves_the_assertion_options", async () => {
    const { accounts, seen } = over(201, CEREMONY);
    const signal = deadline();
    expect(await accounts.startPasskeyCheck(TOKEN, signal)).toEqual({ ok: true, check: CEREMONY });
    expect(seen[0]).toMatchObject({
      url: "http://backend.internal:3000/me/passkey-assertions/options",
      method: "POST",
      body: undefined,
      signal,
    });
    expect(seen[0]?.signal).toBe(signal);
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(await over(403, problem(403, "passkey_missing")).accounts.startPasskeyCheck(TOKEN, deadline())).toEqual({
      ok: false,
      code: "security.passkey_missing",
    });
  });

  test("check_passkey_preserves_present_and_absent_chat_reset", async () => {
    for (const answer of [
      { ceremony: CEREMONY.ceremony, response: RESPONSE, chatReset: CHAT_RESET },
      { ceremony: CEREMONY.ceremony, response: RESPONSE },
    ]) {
      const { accounts, seen } = over(204);
      const signal = deadline();
      expect(await accounts.checkPasskey(TOKEN, answer, signal)).toEqual({ ok: true });
      expect(seen[0]).toMatchObject({
        url: "http://backend.internal:3000/me/passkey-assertions",
        method: "POST",
        signal,
      });
      expect(seen[0]?.body).toEqual(answer);
      expect(seen[0]?.signal).toBe(signal);
      expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
      expect(seen[0]?.headers.has("cookie")).toBe(false);
    }
  });

  test("confirmation_methods_preserves_counts_false_and_null_email", async () => {
    for (const methods of [
      { passkeys: 1, authenticator: true, backupCodes: 3, email: "fixture@example.invalid" },
      { passkeys: 0, authenticator: false, backupCodes: 0, email: null },
    ]) {
      const { accounts, seen } = over(200, methods);
      const signal = deadline();
      expect(await accounts.confirmMethods(TOKEN, signal)).toEqual({ ok: true, methods });
      expect(seen[0]).toMatchObject({
        url: "http://backend.internal:3000/me/confirmation-methods",
        method: "GET",
        body: undefined,
        signal,
      });
      expect(seen[0]?.signal).toBe(signal);
      expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
      expect(seen[0]?.headers.has("cookie")).toBe(false);
    }
    expect(
      await over(503, problem(503, "authorization_unavailable")).accounts.confirmMethods(TOKEN, deadline()),
    ).toEqual({ ok: false, code: "security.unavailable" });
    await expect(over(400, problem(400, "made_up")).accounts.confirmMethods(TOKEN, deadline())).rejects.toThrow(
      "service.unavailable",
    );
  });

  test("start_authenticator_returns_the_uri_and_backup_codes", async () => {
    const setup = { uri: "otpauth://totp/synthetic", backupCodes: ["abcde-12345", "fghij-67890"] };
    const { accounts, seen } = over(201, setup);
    const signal = deadline();
    expect(await accounts.startAuthenticator(TOKEN, signal)).toEqual({ ok: true, ...setup });
    expect(seen[0]).toMatchObject({
      url: "http://backend.internal:3000/me/authenticator-registrations",
      method: "POST",
      body: undefined,
      signal,
    });
    expect(seen[0]?.signal).toBe(signal);
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(await over(409, problem(409, "already_set")).accounts.startAuthenticator(TOKEN, deadline())).toEqual({
      ok: false,
      code: "security.already_set",
    });
  });

  test("finish_authenticator_sends_the_code", async () => {
    const { accounts, seen } = over(204);
    const signal = deadline();
    expect(await accounts.finishAuthenticator(TOKEN, "123456", signal)).toEqual({ ok: true });
    expect(seen[0]).toMatchObject({ url: "http://backend.internal:3000/me/authenticator", method: "PUT", signal });
    expect(seen[0]?.body).toEqual({ code: "123456" });
    expect(seen[0]?.signal).toBe(signal);
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(
      await over(400, problem(400, "code_refused")).accounts.finishAuthenticator(TOKEN, "123456", deadline()),
    ).toEqual({ ok: false, code: "security.code_refused" });
  });

  test("remove_authenticator_accepts_a_bodyless_success", async () => {
    const { accounts, seen } = over(204);
    const signal = deadline();
    expect(await accounts.removeAuthenticator(TOKEN, signal)).toEqual({ ok: true });
    expect(seen[0]).toMatchObject({
      url: "http://backend.internal:3000/me/authenticator",
      method: "DELETE",
      body: undefined,
      signal,
    });
    expect(seen[0]?.signal).toBe(signal);
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(await over(404, problem(404, "not_found")).accounts.removeAuthenticator(TOKEN, deadline())).toEqual({
      ok: false,
      code: "security.not_found",
    });
  });

  test("new_backup_codes_preserves_the_codes_in_order", async () => {
    const codes = { backupCodes: ["abcde-12345", "fghij-67890"] };
    const { accounts, seen } = over(201, codes);
    const signal = deadline();
    expect(await accounts.newBackupCodes(TOKEN, signal)).toEqual({ ok: true, ...codes });
    expect(seen[0]).toMatchObject({
      url: "http://backend.internal:3000/me/backup-codes",
      method: "POST",
      body: undefined,
      signal,
    });
    expect(seen[0]?.signal).toBe(signal);
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(await over(403, problem(403, "passkey_required")).accounts.newBackupCodes(TOKEN, deadline())).toEqual({
      ok: false,
      code: "security.passkey_required",
    });
    const strong = problem(403, "strong_confirmation_required");
    const refused = { ok: false, code: "security.strong_confirmation_required" };
    expect(await over(403, strong).accounts.newBackupCodes(TOKEN, deadline())).toEqual(refused);
    expect(await over(403, strong).accounts.removePasskey(TOKEN, ID, deadline())).toEqual(refused);
  });

  test("start_security_email_sends_the_address_and_distinguishes_mail_failures", async () => {
    const { accounts, seen } = over(204);
    const signal = deadline();
    expect(await accounts.startSecurityEmail(TOKEN, "fixture@example.invalid", signal)).toEqual({ ok: true });
    expect(seen[0]).toMatchObject({
      url: "http://backend.internal:3000/me/security-email-registrations",
      method: "POST",
      signal,
    });
    expect(seen[0]?.body).toEqual({ email: "fixture@example.invalid" });
    expect(seen[0]?.signal).toBe(signal);
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    for (const [status, code, expected] of [
      [429, "too_soon", "security.too_soon"],
      [429, "daily_limit", "security.daily_limit"],
      [503, "mail_failed", "security.mail_failed"],
    ] as const) {
      expect(
        await over(status, problem(status, code)).accounts.startSecurityEmail(
          TOKEN,
          "fixture@example.invalid",
          deadline(),
        ),
      ).toEqual({ ok: false, code: expected });
    }
  });

  test("verify_security_email_sends_the_code", async () => {
    const { accounts, seen } = over(204);
    const signal = deadline();
    expect(await accounts.verifySecurityEmail(TOKEN, "123456", signal)).toEqual({ ok: true });
    expect(seen[0]).toMatchObject({ url: "http://backend.internal:3000/me/security-email", method: "PUT", signal });
    expect(seen[0]?.body).toEqual({ code: "123456" });
    expect(seen[0]?.signal).toBe(signal);
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(
      await over(400, problem(400, "code_expired")).accounts.verifySecurityEmail(TOKEN, "123456", deadline()),
    ).toEqual({ ok: false, code: "security.code_expired" });
  });

  test("remove_security_email_accepts_a_bodyless_success", async () => {
    const { accounts, seen } = over(204);
    const signal = deadline();
    expect(await accounts.removeSecurityEmail(TOKEN, signal)).toEqual({ ok: true });
    expect(seen[0]).toMatchObject({
      url: "http://backend.internal:3000/me/security-email",
      method: "DELETE",
      body: undefined,
      signal,
    });
    expect(seen[0]?.signal).toBe(signal);
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
  });

  test("send_confirmation_code_distinguishes_missing_method_and_unavailable_mail", async () => {
    const { accounts, seen } = over(204);
    const signal = deadline();
    expect(await accounts.sendConfirmCode(TOKEN, signal)).toEqual({ ok: true });
    expect(seen[0]).toMatchObject({
      url: "http://backend.internal:3000/me/confirmation-codes",
      method: "POST",
      body: undefined,
      signal,
    });
    expect(seen[0]?.signal).toBe(signal);
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    for (const [status, code, expected] of [
      [403, "method_missing", "security.method_missing"],
      [503, "mail_unavailable", "security.mail_unavailable"],
    ] as const) {
      expect(await over(status, problem(status, code)).accounts.sendConfirmCode(TOKEN, deadline())).toEqual({
        ok: false,
        code: expected,
      });
    }
  });

  test("check_code_preserves_present_and_absent_chat_reset", async () => {
    for (const answer of [
      { method: "backup", code: "abcde-12345", chatReset: CHAT_RESET },
      { method: "backup", code: "abcde-12345" },
    ] as const) {
      const { accounts, seen } = over(204);
      const signal = deadline();
      expect(await accounts.checkCode(TOKEN, answer, signal)).toEqual({ ok: true });
      expect(seen[0]).toMatchObject({ url: "http://backend.internal:3000/me/confirmations", method: "POST", signal });
      expect(seen[0]?.body).toEqual(answer);
      expect(seen[0]?.signal).toBe(signal);
      expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
      expect(seen[0]?.headers.has("cookie")).toBe(false);
    }
    for (const [status, code, expected] of [
      [429, "locked", "security.locked"],
      [422, "invalid_request", "security.code_refused"],
    ] as const) {
      expect(
        await over(status, problem(status, code)).accounts.checkCode(
          TOKEN,
          { method: "backup", code: "abcde-12345" },
          deadline(),
        ),
      ).toEqual({ ok: false, code: expected });
    }
  });

  test("each_passkey_and_confirmation_operation_marks_an_ended_session", async () => {
    const { accounts } = over(401, problem(401, "no_session"));
    const signal = deadline();
    const answer = { ceremony: CEREMONY.ceremony, response: RESPONSE };
    const results = await Promise.all([
      accounts.passkeys(TOKEN, signal),
      accounts.startPasskey(TOKEN, signal),
      accounts.addPasskey(TOKEN, answer, signal),
      accounts.renamePasskey(TOKEN, ID, "Renamed", signal),
      accounts.removePasskey(TOKEN, ID, signal),
      accounts.startPasskeyCheck(TOKEN, signal),
      accounts.checkPasskey(TOKEN, answer, signal),
      accounts.confirmMethods(TOKEN, signal),
      accounts.startAuthenticator(TOKEN, signal),
      accounts.finishAuthenticator(TOKEN, "123456", signal),
      accounts.removeAuthenticator(TOKEN, signal),
      accounts.newBackupCodes(TOKEN, signal),
      accounts.startSecurityEmail(TOKEN, "fixture@example.invalid", signal),
      accounts.verifySecurityEmail(TOKEN, "123456", signal),
      accounts.removeSecurityEmail(TOKEN, signal),
      accounts.sendConfirmCode(TOKEN, signal),
      accounts.checkCode(TOKEN, { method: "backup", code: "abcde-12345" }, signal),
    ]);
    for (const result of results)
      expect(result).toEqual({ ok: false, code: "login.session_ended", sessionEnded: true });
  });

  test("each_passkey_and_confirmation_operation_throws_when_fetch_fails", async () => {
    const { accounts } = respondWith(() => {
      throw unreachable();
    });
    const signal = deadline();
    const answer = { ceremony: CEREMONY.ceremony, response: RESPONSE };
    await expect(accounts.passkeys(TOKEN, signal)).rejects.toThrow("service.unavailable");
    await expect(accounts.startPasskey(TOKEN, signal)).rejects.toThrow("service.unavailable");
    await expect(accounts.addPasskey(TOKEN, answer, signal)).rejects.toThrow("service.unavailable");
    await expect(accounts.renamePasskey(TOKEN, ID, "Renamed", signal)).rejects.toThrow("service.unavailable");
    await expect(accounts.removePasskey(TOKEN, ID, signal)).rejects.toThrow("service.unavailable");
    await expect(accounts.startPasskeyCheck(TOKEN, signal)).rejects.toThrow("service.unavailable");
    await expect(accounts.checkPasskey(TOKEN, answer, signal)).rejects.toThrow("service.unavailable");
    await expect(accounts.confirmMethods(TOKEN, signal)).rejects.toThrow("service.unavailable");
    await expect(accounts.startAuthenticator(TOKEN, signal)).rejects.toThrow("service.unavailable");
    await expect(accounts.finishAuthenticator(TOKEN, "123456", signal)).rejects.toThrow("service.unavailable");
    await expect(accounts.removeAuthenticator(TOKEN, signal)).rejects.toThrow("service.unavailable");
    await expect(accounts.newBackupCodes(TOKEN, signal)).rejects.toThrow("service.unavailable");
    await expect(accounts.startSecurityEmail(TOKEN, "fixture@example.invalid", signal)).rejects.toThrow(
      "service.unavailable",
    );
    await expect(accounts.verifySecurityEmail(TOKEN, "123456", signal)).rejects.toThrow("service.unavailable");
    await expect(accounts.removeSecurityEmail(TOKEN, signal)).rejects.toThrow("service.unavailable");
    await expect(accounts.sendConfirmCode(TOKEN, signal)).rejects.toThrow("service.unavailable");
    await expect(accounts.checkCode(TOKEN, { method: "backup", code: "abcde-12345" }, signal)).rejects.toThrow(
      "service.unavailable",
    );
  });

  test("device_and_account_requests_keep_the_bearer_deadline_and_no_cookie", async () => {
    const signal = deadline();
    const listed = over(200, { data: [] });
    expect(await listed.accounts.devices(TOKEN, signal)).toEqual({ ok: true, devices: [] });
    expect(listed.seen[0]?.signal).toBe(signal);
    expect(listed.seen[0]).toMatchObject({
      url: "http://backend.internal:3000/me/sessions",
      method: "GET",
      body: undefined,
      signal,
    });
    const ended = over(204);
    expect(await ended.accounts.endDevice(TOKEN, ID, signal)).toEqual({ ok: true });
    expect(ended.seen[0]?.signal).toBe(signal);
    expect(ended.seen[0]).toMatchObject({
      url: `http://backend.internal:3000/me/sessions/${ID}`,
      method: "DELETE",
      body: undefined,
      signal,
    });
    const others = over(204);
    expect(await others.accounts.endOtherDevices(TOKEN, signal)).toEqual({ ok: true });
    expect(others.seen[0]).toMatchObject({
      url: "http://backend.internal:3000/me/sessions",
      method: "DELETE",
      body: undefined,
      signal,
    });
    const confirmFirst = over(403, problem(403, "passkey_required"));
    expect(await confirmFirst.accounts.endOtherDevices(TOKEN, signal)).toEqual({
      ok: false,
      code: "security.passkey_required",
    });
    for (const [query, sent] of [
      [undefined, ""],
      [{ records: "delete" }, "?records=delete"],
      [{ records: "keep", begun: "yes" }, "?records=keep&begun=yes"],
      [{ begun: "no" }, "?begun=no"],
    ] as const) {
      const deleted = over(204);
      expect(await deleted.accounts.deleteAccount(TOKEN, signal, query)).toEqual({
        ok: true,
        finished: true,
        recordsLeft: false,
      });
      expect(deleted.seen[0]).toMatchObject({
        url: `http://backend.internal:3000/me/account${sent}`,
        method: "DELETE",
        body: undefined,
        signal,
      });
      expect(deleted.seen[0]?.signal).toBe(signal);
      expect(deleted.seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
      expect(deleted.seen[0]?.headers.has("cookie")).toBe(false);
    }
    for (const request of [...listed.seen, ...ended.seen, ...others.seen]) {
      expect(request.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
      expect(request.headers.has("cookie")).toBe(false);
    }
    const { accounts } = respondWith(() => {
      throw unreachable();
    });
    await expect(accounts.devices(TOKEN, signal)).rejects.toThrow("service.unavailable");
    await expect(accounts.endDevice(TOKEN, ID, signal)).rejects.toThrow("service.unavailable");
    await expect(accounts.endOtherDevices(TOKEN, signal)).rejects.toThrow("service.unavailable");
    await expect(accounts.deleteAccount(TOKEN, signal)).rejects.toThrow("service.unavailable");
  });
});
