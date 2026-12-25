import { describe, expect, test } from "vitest";
import { messageOf } from "../../errors/messages.ts";
import { TOKEN, deadline, over, problem, respondWith, unreachable } from "./accounts-test-fixtures.ts";

const DID = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
const REQUEST = "id:3lzy2ji4nxx2k";
const OTHER_DID = "did:plc:cccccccccccccccccccccccc";
const PERSON = { did: DID, handle: "fixture.invalid", displayName: "Fixture" };
const AT = "2026-12-02T01:00:00.000Z";

describe("backend relationships characterization", () => {
  test("relationship reads pending, accepted and false states from the encoded actor path", async () => {
    const body = { follow: "pending", friend: "accepted", blocked: true, muted: false };
    const { accounts, seen } = over(200, body);
    const signal = deadline();
    expect(await accounts.relationship(TOKEN, DID, signal)).toEqual({ ok: true, ...body });
    expect(seen[0]).toMatchObject({
      url: `http://backend.internal:3000/users/${encodeURIComponent(DID)}/relationship`,
      method: "GET",
      body: undefined,
    });
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(seen[0]?.signal).toBe(signal);
  });

  test("relate asks with PUT and withdraws the other relationship kind with DELETE", async () => {
    const signal = deadline();
    const asked = over(200, { state: "pending" });
    expect(await asked.accounts.relate(TOKEN, DID, "follow", true, signal)).toEqual({ ok: true, state: "pending" });
    expect(asked.seen[0]).toMatchObject({
      url: `http://backend.internal:3000/users/${encodeURIComponent(DID)}/follow`,
      method: "PUT",
      body: undefined,
    });
    expect(asked.seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(asked.seen[0]?.headers.has("cookie")).toBe(false);
    expect(asked.seen[0]?.signal).toBe(signal);
    const request = { state: "pending", friendship: "mine:3lzy2ji4nxx2k" };
    expect(await over(200, request).accounts.relate(TOKEN, DID, "friend", true, signal)).toEqual({
      ok: true,
      ...request,
    });
    const withdrawn = over(200, { state: "none" });
    expect(await withdrawn.accounts.relate(TOKEN, DID, "friend", false, signal)).toEqual({ ok: true, state: "none" });
    expect(withdrawn.seen[0]).toMatchObject({
      url: `http://backend.internal:3000/users/${encodeURIComponent(DID)}/friend`,
      method: "DELETE",
      body: undefined,
    });
    const named = over(409, problem(409, "friendship_changed"));
    expect(await named.accounts.relate(TOKEN, DID, "friend", false, signal, "3lzy2ji4nxx2k")).toMatchObject({
      ok: false,
      code: "graph.friendship_changed",
    });
    expect(new URL(named.seen[0]?.url ?? "").search).toBe("?friendship=3lzy2ji4nxx2k");
    expect(withdrawn.seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(withdrawn.seen[0]?.headers.has("cookie")).toBe(false);
    expect(withdrawn.seen[0]?.signal).toBe(signal);
  });

  test("a block a data server is still to be told of says so", async () => {
    const { accounts } = over(200, { on: true, waiting: true });
    expect(await accounts.setSafety(TOKEN, DID, "block", true, deadline())).toEqual({
      ok: true,
      on: true,
      waiting: true,
    });
  });

  test("setSafety puts a block and deletes a mute while retaining false", async () => {
    const signal = deadline();
    const blocked = over(200, { on: true });
    expect(await blocked.accounts.setSafety(TOKEN, DID, "block", true, signal)).toEqual({ ok: true, on: true });
    expect(blocked.seen[0]).toMatchObject({
      url: `http://backend.internal:3000/users/${encodeURIComponent(DID)}/block`,
      method: "PUT",
      body: undefined,
    });
    expect(blocked.seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(blocked.seen[0]?.headers.has("cookie")).toBe(false);
    expect(blocked.seen[0]?.signal).toBe(signal);
    const unmuted = over(200, { on: false });
    expect(await unmuted.accounts.setSafety(TOKEN, DID, "mute", false, signal)).toEqual({ ok: true, on: false });
    expect(unmuted.seen[0]).toMatchObject({
      url: `http://backend.internal:3000/users/${encodeURIComponent(DID)}/mute`,
      method: "DELETE",
      body: undefined,
    });
    expect(unmuted.seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(unmuted.seen[0]?.headers.has("cookie")).toBe(false);
    expect(unmuted.seen[0]?.signal).toBe(signal);
  });

  test("hidden keeps list order and people whose optional names are absent", async () => {
    const body = { blocked: [PERSON, { did: OTHER_DID }], muted: [] };
    const { accounts, seen } = over(200, body);
    const signal = deadline();
    expect(await accounts.hidden(TOKEN, signal)).toEqual({ ok: true, ...body });
    expect(seen[0]).toMatchObject({ url: "http://backend.internal:3000/me/hidden", method: "GET", body: undefined });
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(seen[0]?.signal).toBe(signal);
  });

  test("report posts a subject and preserves present or absent details", async () => {
    for (const details of ["Synthetic example", undefined]) {
      const { accounts, seen } = over(201, { reported: true });
      const signal = deadline();
      expect(await accounts.report(TOKEN, DID, "spam", details, signal)).toEqual({ ok: true });
      expect(seen[0]).toMatchObject({ url: "http://backend.internal:3000/reports", method: "POST" });
      expect(seen[0]?.body).toEqual({ subject: DID, reason: "spam", ...(details === undefined ? {} : { details }) });
      expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
      expect(seen[0]?.headers.has("cookie")).toBe(false);
      expect(seen[0]?.signal).toBe(signal);
    }
  });

  test("inbox retains requests and notices without converting their dates", async () => {
    const inbox = {
      requests: [
        { ...PERSON, kind: "friend", createdAt: AT },
        { did: OTHER_DID, kind: "friend", createdAt: AT },
      ],
      notices: [{ ...PERSON, kind: "follow-ended", createdAt: AT }],
    };
    const { accounts, seen } = over(200, inbox);
    const signal = deadline();
    expect(await accounts.inbox(TOKEN, signal)).toEqual({ ok: true, inbox });
    expect(seen[0]).toMatchObject({ url: "http://backend.internal:3000/me/inbox", method: "GET", body: undefined });
    await accounts.inbox(TOKEN, signal, "3kaaa");
    expect(seen[1]).toMatchObject({ url: "http://backend.internal:3000/me/inbox?cursor=3kaaa", method: "GET" });
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(seen[0]?.signal).toBe(signal);
  });

  test("identity resolves a handle with the viewer's session", async () => {
    const body = { did: DID, handle: "fixture.invalid" };
    const { accounts, seen } = over(200, body);
    const signal = deadline();
    expect(await accounts.identity("fixture.invalid", TOKEN, signal)).toEqual({ ok: true, ...body });
    expect(seen[0]).toMatchObject({
      url: "http://backend.internal:3000/users/fixture.invalid/identity",
      method: "GET",
      body: undefined,
    });
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(seen[0]?.signal).toBe(signal);
  });

  test("chosen reads members in backend order", async () => {
    const members = [DID, OTHER_DID];
    const { accounts, seen } = over(200, { members });
    const signal = deadline();
    expect(await accounts.chosen(TOKEN, signal)).toEqual({ ok: true, members });
    expect(seen[0]).toMatchObject({ url: "http://backend.internal:3000/me/chosen", method: "GET", body: undefined });
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(seen[0]?.signal).toBe(signal);
  });

  test("relate says when the member's data server is still to be told", async () => {
    const { accounts } = over(200, { state: "none", waiting: true });
    const ended = await accounts.relate(TOKEN, DID, "follow", false, deadline());
    expect(ended).toEqual({ ok: true, state: "none", waiting: true });
  });

  test("setChosen says when the member's data server is still to be told", async () => {
    const { accounts } = over(200, { on: false, waiting: true });
    expect(await accounts.setChosen(TOKEN, DID, false, deadline())).toEqual({ ok: true, waiting: true });
  });

  test("setChosen puts or deletes one person", async () => {
    const { accounts, seen } = over(200, { on: true });
    const signal = deadline();
    expect(await accounts.setChosen(TOKEN, DID, true, signal)).toEqual({ ok: true });
    expect(await accounts.setChosen(TOKEN, DID, false, signal)).toEqual({ ok: true });
    const url = `http://backend.internal:3000/me/chosen/${encodeURIComponent(DID)}`;
    expect(seen.map(({ url, method }) => ({ url, method }))).toEqual([
      { url, method: "PUT" },
      { url, method: "DELETE" },
    ]);
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(seen[0]?.signal).toBe(signal);
  });

  test("answer translates approval and denial into the request body", async () => {
    for (const approved of [true, false]) {
      const body = { did: DID, kind: "friend", request: REQUEST, answer: approved ? "approved" : "denied" };
      const { accounts, seen } = over(200, body);
      const signal = deadline();
      expect(await accounts.answer(TOKEN, DID, REQUEST, approved, signal)).toEqual({ ok: true });
      expect(seen[0]).toMatchObject({ url: "http://backend.internal:3000/me/inbox/answers", method: "POST" });
      expect(seen[0]?.body).toEqual(body);
      expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
      expect(seen[0]?.headers.has("cookie")).toBe(false);
      expect(seen[0]?.signal).toBe(signal);
    }
  });

  test("every relationship method identifies an ended session", async () => {
    const { accounts } = over(401, problem(401, "no_session"));
    const expected = { ok: false, code: "login.session_ended", sessionEnded: true };
    expect(await accounts.relationship(TOKEN, DID, deadline())).toEqual(expected);
    expect(await accounts.relate(TOKEN, DID, "follow", true, deadline())).toEqual(expected);
    expect(await accounts.setSafety(TOKEN, DID, "block", true, deadline())).toEqual(expected);
    expect(await accounts.hidden(TOKEN, deadline())).toEqual(expected);
    expect(await accounts.report(TOKEN, DID, "spam", undefined, deadline())).toEqual(expected);
    expect(await accounts.inbox(TOKEN, deadline())).toEqual(expected);
    expect(await accounts.identity("fixture.invalid", TOKEN, deadline())).toEqual(expected);
    expect(await accounts.chosen(TOKEN, deadline())).toEqual(expected);
    expect(await accounts.setChosen(TOKEN, DID, true, deadline())).toEqual(expected);
    expect(await accounts.answer(TOKEN, DID, REQUEST, true, deadline())).toEqual(expected);
  });

  test("every relationship method throws when the backend cannot answer", async () => {
    const { accounts } = respondWith(() => {
      throw unreachable();
    });
    await expect(accounts.relationship(TOKEN, DID, deadline())).rejects.toThrow("service.unavailable");
    await expect(accounts.relate(TOKEN, DID, "follow", true, deadline())).rejects.toThrow("service.unavailable");
    await expect(accounts.setSafety(TOKEN, DID, "block", true, deadline())).rejects.toThrow("service.unavailable");
    await expect(accounts.hidden(TOKEN, deadline())).rejects.toThrow("service.unavailable");
    await expect(accounts.report(TOKEN, DID, "spam", undefined, deadline())).rejects.toThrow("service.unavailable");
    await expect(accounts.inbox(TOKEN, deadline())).rejects.toThrow("service.unavailable");
    await expect(accounts.identity("fixture.invalid", TOKEN, deadline())).rejects.toThrow("service.unavailable");
    await expect(accounts.chosen(TOKEN, deadline())).rejects.toThrow("service.unavailable");
    await expect(accounts.setChosen(TOKEN, DID, true, deadline())).rejects.toThrow("service.unavailable");
    await expect(accounts.answer(TOKEN, DID, REQUEST, true, deadline())).rejects.toThrow("service.unavailable");
  });

  test("an addition that lost to a removal asks the member to try again", async () => {
    const lost = () => over(502, problem(502, "failed")).accounts;
    for (const answer of [
      await lost().relate(TOKEN, DID, "follow", true, deadline()),
      await lost().setChosen(TOKEN, DID, true, deadline()),
      await lost().answer(TOKEN, DID, REQUEST, true, deadline()),
    ])
      expect(answer).toEqual({ ok: false, code: "graph.unavailable" });
    expect(messageOf("graph.unavailable")).toContain("Try again");
  });

  test("relationship refusals keep endpoint-specific meanings", async () => {
    expect(
      await over(409, problem(409, "inbox_missing")).accounts.relate(TOKEN, DID, "follow", true, deadline()),
    ).toEqual({ ok: false, code: "graph.inbox_missing" });
    expect(await over(403, problem(403, "blocked")).accounts.setSafety(TOKEN, DID, "block", true, deadline())).toEqual({
      ok: false,
      code: "graph.blocked",
    });
    expect(
      await over(403, problem(403, "scope_missing")).accounts.setSafety(TOKEN, DID, "block", true, deadline()),
    ).toEqual({ ok: false, code: "graph.sign_in_again" });
    expect(messageOf("graph.sign_in_again")).toContain("Sign in again");
    expect(await over(404, problem(404, "not_found")).accounts.identity("fixture.invalid", TOKEN, deadline())).toEqual({
      ok: false,
      code: "http.not_found",
    });
    expect(
      await over(503, problem(503, "authorization_unavailable")).accounts.relationship(TOKEN, DID, deadline()),
    ).toEqual({ ok: false, code: "graph.unavailable" });
    expect(await over(503, problem(503, "busy")).accounts.setSafety(TOKEN, DID, "block", true, deadline())).toEqual({
      ok: false,
      code: "graph.unavailable",
    });
    expect(
      await over(403, problem(403, "scope_missing")).accounts.report(TOKEN, DID, "spam", undefined, deadline()),
    ).toEqual({ ok: false, code: "report.sign_in_again" });
    expect(
      await over(503, problem(503, "reports_unavailable")).accounts.report(TOKEN, DID, "spam", undefined, deadline()),
    ).toEqual({ ok: false, code: "report.unavailable" });
  });

  test("a refused report says so, and does not ask to try again", async () => {
    const visitors = { subject: DID, reason: "spam" as const };
    const answers = async (status: number, code: string) => [
      await over(status, problem(status, code)).accounts.report(TOKEN, DID, "spam", undefined, deadline()),
      await over(status, problem(status, code)).accounts.visitorReport(visitors, deadline()),
    ];
    const both = (code: string) => [
      { ok: false, code },
      { ok: false, code },
    ];
    expect(await answers(502, "failed")).toEqual(both("report.refused"));
    expect(messageOf("report.refused")).not.toMatch(/again|later/i);
    expect(await answers(503, "reports_unavailable")).toEqual(both("report.unavailable"));
    expect(messageOf("report.unavailable")).toContain("Try again");
  });

  test("GRAPH maps untrusted_origin while rejecting unknown refusal codes", async () => {
    expect(await over(403, problem(403, "untrusted_origin")).accounts.relationship(TOKEN, DID, deadline())).toEqual({
      ok: false,
      code: "profile.forbidden",
    });
    await expect(over(403, problem(403, "made_up")).accounts.relationship(TOKEN, DID, deadline())).rejects.toThrow(
      "service.unavailable",
    );
  });
});
