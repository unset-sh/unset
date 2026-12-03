import { describe, expect, test } from "bun:test";
import {
  chatIdFor,
  claimSetup,
  type Fetch,
  publicNames,
  redeem,
  releaseOnHide,
  releaseSetup,
  shownName,
} from "./door.ts";

const LOCAL = "abcdefghijklmnopqrstuvwx";
const answer =
  (status: number, body: unknown): Fetch =>
  () =>
    Promise.resolve(new Response(JSON.stringify(body), { status }));
const signedIn = {
  token: "token-1",
  deviceId: "ABCDEFGHIJKLMNOP",
  userId: `@${LOCAL}:unset.cc`,
  lockKey: btoa(String.fromCharCode(...new Uint8Array(32).fill(7)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, ""),
  expiresAt: "2026-12-02T12:00:00.000Z",
  newDevice: true,
  returnTo: "/dm/did:plc:aaaa",
  passkeyChallenge: "A".repeat(43),
  wrappedKey: null,
};

describe("redeem", () => {
  test("the door's answer becomes the session, newDevice and the way back", async () => {
    const out = await redeem(answer(200, signedIn), "t", false);
    expect(out.kind).toBe("signed_in");
    if (out.kind !== "signed_in") return;
    expect(out.session.storageKey).toEqual(new Uint8Array(32).fill(7));
    expect(out.session.newDevice).toBe(true);
    expect(out.session.expiresAtMs).toBe(Date.parse(signedIn.expiresAt));
    expect(out.returnTo).toBe("/dm/did:plc:aaaa");
    expect(out.passkey).toEqual({ challenge: new Uint8Array(32), wrappedKey: null });
    expect(out.resetEnvelope).toBeNull();
  });

  test("a reset hop's second ticket goes along, and its envelope comes back", async () => {
    let sent: unknown;
    const out = await redeem(
      (_url, init) => (
        (sent = JSON.parse(init.body as string)),
        answer(200, { ...signedIn, resetEnvelope: "e" })("", init)
      ),
      "t",
      false,
      undefined,
      "r",
    );
    expect(sent).toEqual({ ticket: "t", reset: "r" });
    expect(out.kind === "signed_in" && out.resetEnvelope).toBe("e");
  });

  test("the box redeems at ?dock", async () => {
    let path = "";
    await redeem((url) => ((path = url), Promise.resolve(new Response("{}"))), "t", true);
    expect(path).toBe("/sign-in/redeem?dock");
  });

  test("refusals are fixed codes, and a malformed answer is unavailable", async () => {
    expect(await redeem(answer(401, { code: "ticket_refused" }), "t", false)).toEqual({
      kind: "refused",
      code: "ticket_refused",
    });
    expect(await redeem(answer(409, {}), "t", false)).toEqual({ kind: "refused", code: "busy" });
    expect(await redeem(answer(429, { code: "rate_limited" }), "t", false)).toEqual({
      kind: "refused",
      code: "rate_limited",
    });
    expect(await redeem(answer(401, { code: "passkey_refused" }), "t", false)).toEqual({
      kind: "refused",
      code: "passkey_refused",
    });
    for (const bad of [
      { lockKey: "short" },
      { newDevice: "yes" },
      { returnTo: "//evil.example" },
      { deviceId: "x" },
      { passkeyChallenge: "short" },
      { wrappedKey: 7 },
    ]) {
      expect(await redeem(answer(200, { ...signedIn, ...bad }), "t", false)).toEqual({
        kind: "refused",
        code: "unavailable",
      });
    }
    expect(await redeem(() => Promise.reject(new Error("offline")), "t", false)).toEqual({
      kind: "refused",
      code: "unavailable",
    });
  });
});

test("the setup claim is claimed, elsewhere or unavailable", async () => {
  expect(await claimSetup(answer(200, { claimed: true }), "D")).toBe("claimed");
  expect(await claimSetup(answer(409, { code: "setup_elsewhere" }), "D")).toBe("elsewhere");
  expect(await claimSetup(answer(503, {}), "D")).toBe("unavailable");
});

test("a take-over, a saved release and the pagehide beacon send what the door reads", async () => {
  const sent: unknown[] = [];
  const recording: Fetch = (_url, init) => (sent.push(JSON.parse(init.body as string)), answer(200, {})("", init));
  await claimSetup(recording, "D", true);
  await releaseSetup(recording, "D", true);
  await releaseSetup(recording, "D", false);
  expect(sent).toEqual([{ deviceId: "D", takeOver: true }, { deviceId: "D", saved: true }, { deviceId: "D" }]);
  let beacon: { url: string; type: string; body: unknown } | undefined;
  releaseOnHide((url, data) => ((beacon = { url, type: data.type, body: data }), true), "D");
  expect(beacon?.url).toBe("/setup/release");
  // Not a CORS-safelisted type, so the beacon is a CORS-mode request (Bun adds a charset; browsers keep the type).
  expect(beacon?.type).toStartWith("application/json");
  expect(await (beacon?.body as Blob).json()).toEqual({ deviceId: "D" });
});

test("a chat id is taken only in its own shape", async () => {
  expect(await chatIdFor(answer(200, { chatId: `@${LOCAL}:unset.cc` }), "D", "did:plc:a")).toBe(`@${LOCAL}:unset.cc`);
  expect(await chatIdFor(answer(200, { chatId: "@admin:unset.cc" }), "D", "did:plc:a")).toBeNull();
  expect(await chatIdFor(answer(404, { code: "not_found" }), "D", "did:plc:a")).toBeNull();
  expect(await chatIdFor(answer(429, { code: "rate_limited" }), "D", "did:plc:a")).toBe("rate_limited");
});

test("a public name is asked once, but a 429 is asked again", async () => {
  const statuses = [429, 200, 200];
  let calls = 0;
  const names = publicNames(() => {
    const status = statuses[calls++] ?? 500;
    return Promise.resolve(
      new Response(JSON.stringify(status === 200 ? { name: "Ada" } : { code: "rate_limited" }), { status }),
    );
  }, "D");
  expect(await names("@a:unset.cc")).toBeNull();
  expect(await names("@a:unset.cc")).toBe("Ada");
  expect(await names("@a:unset.cc")).toBe("Ada");
  expect(calls).toBe(2);
});

test("a shown name has no bidi or control characters and at most 64 graphemes", () => {
  expect(shownName("  Ada‮  Love\u0007lace ")).toBe("Ada Lovelace");
  expect(shownName("‏")).toBeNull();
  expect(shownName(42)).toBeNull();
  expect([...new Intl.Segmenter().segment(shownName("👍".repeat(80)) ?? "")]).toHaveLength(64);
});
