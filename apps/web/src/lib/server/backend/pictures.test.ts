import { describe, expect, test } from "vitest";
import type { Accounts } from "./accounts.ts";
import { deadline, over, problem, respondWith, TOKEN, unreachable } from "./accounts-test-fixtures.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const CID = "bafyreihldkhcwijkde7gx4rpkkuw7pl6lbyu5gieunyc7ihactn5bkd2nm";
const RKEY = "3jzfcijpj2z2i";
const DRAFT = { id: "0b9c4f9e-3a52-4d8e-9a7f-1c2d3e4f5a6b", width: 2560, height: 1440 };
const IMAGE = { did: DID, rkey: RKEY, cid: CID };
const ORIGIN = { address: "192.0.2.7", userAgent: "Firefox/150.0" };
const FILE = new Uint8Array([82, 73, 70, 70, 8, 0, 0, 0, 87, 69, 66, 80]);
const pictures = [
  {
    file: CID,
    width: 640,
    height: 480,
    createdAt: "2026-12-02T01:00:00.000Z",
    records: [{ store: "private", rkey: RKEY, cid: CID }],
    uses: [{ store: "public", card: "3jzfcijpj2z2p", kind: "pictures" }],
  },
];
const authenticated = [
  {
    name: "pictures",
    run: (accounts: Accounts, signal: AbortSignal) => accounts.pictures(TOKEN, signal),
    method: "GET",
    path: "/me/pictures",
    body: undefined,
    status: 200,
    response: { data: pictures },
    expected: { ok: true, pictures },
  },
  {
    name: "add_picture",
    run: (accounts: Accounts, signal: AbortSignal) => accounts.addPicture(TOKEN, DRAFT.id, signal),
    method: "POST",
    path: "/me/pictures",
    body: { draft: DRAFT.id },
    status: 201,
    response: { rkey: RKEY, cid: CID },
    expected: { ok: true },
  },
  {
    name: "delete_picture",
    run: (accounts: Accounts, signal: AbortSignal) => accounts.deletePicture(TOKEN, CID, [RKEY], signal),
    method: "DELETE",
    path: `/me/pictures/${CID}?records=${RKEY}`,
    body: undefined,
    status: 204,
    response: undefined,
    expected: { ok: true },
  },
  {
    name: "library_draft",
    run: (accounts: Accounts, signal: AbortSignal) => accounts.libraryDraft(TOKEN, IMAGE, ORIGIN, signal),
    method: "POST",
    path: "/me/images/from-library",
    body: { rkey: RKEY, cid: CID },
    status: 201,
    response: DRAFT,
    expected: { ok: true, draft: DRAFT },
  },
];

describe("backend pictures", () => {
  test.each(authenticated)("$name_keeps_its_request_and_success_result", async (entry) => {
    const { accounts, seen } = over(entry.status, entry.response);
    const signal = deadline();
    expect(await entry.run(accounts, signal)).toStrictEqual(entry.expected);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      url: `http://backend.internal:3000${entry.path}`,
      method: entry.method,
    });
    expect(seen[0]?.body).toStrictEqual(entry.body);
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(seen[0]?.signal).toBe(signal);
  });

  test.each(authenticated)("$name_reports_a_missing_session", async ({ run }) => {
    expect(await run(over(401, problem(401, "no_session")).accounts, deadline())).toEqual({
      ok: false,
      code: "login.session_ended",
      sessionEnded: true,
    });
  });

  test.each([undefined, CID])("avatar_%s_is_binary_and_anonymous_under_the_supplied_deadline", async (cid) => {
    const { accounts, seen } = respondWith(
      () => new Response(FILE, { headers: { "content-type": "application/octet-stream" } }),
    );
    const signal = deadline();
    expect(await accounts.avatarImage(DID, cid, signal)).toStrictEqual({ ok: true, bytes: FILE.buffer });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      url: `http://backend.internal:3000/users/${encodeURIComponent(DID)}/avatar${cid === undefined ? "" : `?cid=${cid}`}`,
      method: "GET",
    });
    expect(seen[0]?.body).toBeUndefined();
    expect(seen[0]?.headers.has("authorization")).toBe(false);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(seen[0]?.signal).toBe(signal);
  });

  test("avatar_preserves_not_found_and_rejects_a_json_success", async () => {
    expect(await over(404, problem(404, "not_found")).accounts.avatarImage(DID, CID, deadline())).toEqual({
      ok: false,
      code: "http.not_found",
    });
    await expect(over(200, { bytes: [] }).accounts.avatarImage(DID, CID, deadline())).rejects.toThrow(
      "service.unavailable",
    );
  });

  test.each([undefined, TOKEN])("library_image_keeps_optional_token_%s_and_the_supplied_deadline", async (token) => {
    const { accounts, seen } = respondWith(
      () => new Response(FILE, { headers: { "content-type": "application/octet-stream" } }),
    );
    const signal = deadline();
    expect(await accounts.libraryImage(IMAGE, signal, token)).toStrictEqual({ ok: true, bytes: FILE.buffer });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      url: `http://backend.internal:3000/users/${encodeURIComponent(DID)}/images/${RKEY}/${CID}`,
      method: "GET",
    });
    expect(seen[0]?.body).toBeUndefined();
    expect(seen[0]?.headers.get("authorization")).toBe(token === undefined ? null : `Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(seen[0]?.signal).toBe(signal);
  });

  test("picture_keeping_preserves_a_missing_draft_refusal", async () => {
    expect(
      await over(404, problem(404, "image_draft_missing")).accounts.addPicture(TOKEN, DRAFT.id, deadline()),
    ).toEqual({ ok: false, code: "picture.unavailable" });
  });

  test.each([[404, "not_found", "pictures.not_found"]] as const)(
    "picture_deletion_preserves_%s_%s",
    async (status, code, expected) => {
      expect(await over(status, problem(status, code)).accounts.deletePicture(TOKEN, CID, [RKEY], deadline())).toEqual({
        ok: false,
        code: expected,
      });
    },
  );

  test("picture_deletion_sends_its_records_and_says_what_is_left", async () => {
    const left = { again: false, reason: "card_kept" } as const;
    const { accounts, seen } = over(202, left);
    expect(await accounts.deletePicture(TOKEN, CID, [RKEY, "other"], deadline())).toEqual({ ok: true, held: left });
    expect(new URL(seen[0]?.url ?? "").searchParams.get("records")).toBe(`${RKEY},other`);
    const kept = respondWith(() => new Response(null, { status: 204 }));
    expect(await kept.accounts.keepPicture(TOKEN, CID, deadline())).toEqual({ ok: true });
    expect(kept.seen[0]?.method).toBe("POST");
    expect(kept.seen[0]?.url).toMatch(/\/me\/pictures\/[^/]+\/keep$/);
  });

  test.each([
    ["202 with no body", 202, undefined],
    ["202 that does not say what is left", 202, {}],
    ["200", 200, {}],
  ])("a_picture_deletion_answered_%s_is_not_called_deleted", async (_what, status, body) => {
    await expect(over(status, body).accounts.deletePicture(TOKEN, CID, [RKEY], deadline())).rejects.toThrow(
      "service.unavailable",
    );
  });

  test("a_picture_provider_refusal_is_returned", async () => {
    expect(await over(503, problem(503, "pds_unreachable")).accounts.pictures(TOKEN, deadline())).toEqual({
      ok: false,
      code: "pictures.unavailable",
    });
  });

  test.each([
    [403, "uploads_off", "picture.off"],
    [404, "not_found", "pictures.not_found"],
    [503, "busy", "picture.busy"],
    [503, "unavailable", "picture.unavailable"],
  ] as const)("library_draft_preserves_%s_%s", async (status, code, expected) => {
    expect(await over(status, problem(status, code)).accounts.libraryDraft(TOKEN, IMAGE, ORIGIN, deadline())).toEqual({
      ok: false,
      code: expected,
    });
  });

  test.each([
    ["library_draft", "pictures.not_found", ["too_large", "payload_too_large"]],
    ["upload", "picture.unsupported", ["not_found"]],
  ] as const)("%s_reads_invalid_request_as_%s_and_knows_no_code_of_the_other", async (name, expected, others) => {
    const ask = ({ accounts }: ReturnType<typeof over>) =>
      name === "upload"
        ? accounts.uploadImage(TOKEN, new Blob([FILE]), ORIGIN, deadline())
        : accounts.libraryDraft(TOKEN, IMAGE, ORIGIN, deadline());
    expect(await ask(over(400, problem(400, "invalid_request")))).toEqual({ ok: false, code: expected });
    for (const code of others) await expect(ask(over(400, problem(400, code)))).rejects.toThrow("service.unavailable");
  });

  test("library_image_rejects_a_json_success", async () => {
    await expect(over(200, { bytes: [] }).accounts.libraryImage(IMAGE, deadline())).rejects.toThrow(
      "service.unavailable",
    );
  });

  test("library_draft_passes_on_the_members_address_and_browser", async () => {
    const { accounts, seen } = over(201, DRAFT);
    await accounts.libraryDraft(TOKEN, IMAGE, ORIGIN, deadline());
    expect(seen[0]?.headers.get("client-address")).toBe("192.0.2.7");
    expect(seen[0]?.headers.get("user-agent")).toBe("Firefox/150.0");
  });

  test("library_draft_currently_forwards_the_response_without_upload_validation", async () => {
    const draft = { id: "not-a-uuid", width: 0, height: 9000 };
    expect(await over(201, draft).accounts.libraryDraft(TOKEN, IMAGE, ORIGIN, deadline())).toEqual({ ok: true, draft });
  });

  test("upload_rejects_a_valid_draft_at_the_wrong_success_status", async () => {
    await expect(over(200, DRAFT).accounts.uploadImage(TOKEN, new Blob([FILE]), ORIGIN, deadline())).rejects.toThrow(
      "service.unavailable",
    );
  });

  test("upload_rejects_an_unreadable_json_response", async () => {
    const { accounts } = respondWith(
      () => new Response("{", { status: 201, headers: { "content-type": "application/json" } }),
    );
    await expect(accounts.uploadImage(TOKEN, new Blob([FILE]), ORIGIN, deadline())).rejects.toThrow(
      "service.unavailable",
    );
  });

  test.each([
    ...authenticated,
    {
      name: "avatar",
      run: (accounts: Accounts, signal: AbortSignal) => accounts.avatarImage(DID, CID, signal),
    },
    {
      name: "library_image",
      run: (accounts: Accounts, signal: AbortSignal) => accounts.libraryImage(IMAGE, signal, TOKEN),
    },
    {
      name: "upload",
      run: (accounts: Accounts, signal: AbortSignal) => accounts.uploadImage(TOKEN, new Blob([FILE]), ORIGIN, signal),
    },
  ])("$name_throws_when_the_transport_fails", async ({ run }) => {
    const { accounts } = respondWith(() => {
      throw unreachable();
    });
    await expect(run(accounts, deadline())).rejects.toThrow("service.unavailable");
  });
});
