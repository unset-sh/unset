import { describe, expect, test } from "bun:test";
import {
  chatIdFor,
  isFriend,
  claimSetup,
  type Fetch,
  publicNames,
  redeem,
  releaseOnHide,
  releaseSetup,
  retiredPasskeys,
  saveSpaceCopy,
  shownName,
  signInPasskeys,
  webPasskeySalt,
  spaceCopyStatus,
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

  test("a lost hop's erase-key ticket goes along, and the door's envelope around it comes back", async () => {
    let sent: unknown;
    const out = await redeem(
      (_url, init) => (
        (sent = JSON.parse(init.body as string)),
        answer(200, { ...signedIn, forceResetEnvelope: "f" })("", init)
      ),
      "t",
      false,
      undefined,
      null,
      "x",
    );
    expect(sent).toEqual({ ticket: "t", forceReset: "x" });
    expect(out.kind === "signed_in" && out.forceResetEnvelope).toBe("f");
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

test("a take-over, a saved release and the pagehide release send what the door reads", async () => {
  const sent: unknown[] = [];
  const recording: Fetch = (_url, init) => (sent.push(JSON.parse(init.body as string)), answer(200, {})("", init));
  await claimSetup(recording, "D", true);
  await releaseSetup(recording, "D", true);
  await releaseSetup(recording, "D", false);
  expect(sent).toEqual([{ deviceId: "D", takeOver: true }, { deviceId: "D", saved: true }, { deviceId: "D" }]);
  // On pagehide: the page's own same-origin JSON POST, kept alive past the page, so Origin goes with it.
  let hidden: { url: string; init: RequestInit } | undefined;
  releaseOnHide((url, init) => ((hidden = { url, init }), answer(200, {})(url, init)), "D");
  expect(hidden?.url).toBe("/setup/release");
  expect(hidden?.init).toMatchObject({
    method: "POST",
    keepalive: true,
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
  });
  expect(JSON.parse(hidden?.init.body as string)).toEqual({ deviceId: "D" });
  // A failure never throws into pagehide.
  expect(() => releaseOnHide(() => Promise.reject(new TypeError("gone")), "D")).not.toThrow();
});

test("a chat id is taken only in its own shape", async () => {
  expect(await chatIdFor(answer(200, { chatId: `@${LOCAL}:unset.cc` }), "D", "did:plc:a")).toBe(`@${LOCAL}:unset.cc`);
  expect(await chatIdFor(answer(200, { chatId: "@admin:unset.cc" }), "D", "did:plc:a")).toBeNull();
  expect(isFriend(`@${LOCAL}:unset.cc`)).toBe(false);
  await chatIdFor(answer(200, { chatId: `@${LOCAL}:unset.cc`, friend: true }), "D", "did:plc:a");
  expect(isFriend(`@${LOCAL}:unset.cc`)).toBe(true);
  expect(await chatIdFor(answer(404, { code: "not_found" }), "D", "did:plc:a")).toBeNull();
  expect(await chatIdFor(answer(429, { code: "rate_limited" }), "D", "did:plc:a")).toBe("rate_limited");
  expect(await chatIdFor(answer(403, { code: "new_member_limit" }), "D", "did:plc:a")).toBe("new_member_limit");
  expect(await chatIdFor(answer(403, { code: "forbidden" }), "D", "did:plc:a")).toBeNull();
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
  expect(await names("@a:unset.cc")).toEqual({ name: "Ada", official: false });
  expect(await names("@a:unset.cc")).toEqual({ name: "Ada", official: false });
  expect(calls).toBe(2);
});

test("a partner's handle is kept only in a handle's shape, and the badge only when the door says official", async () => {
  const named = (body: unknown) =>
    publicNames(() => Promise.resolve(new Response(JSON.stringify(body), { status: 200 })), "D")("@a:unset.cc");
  expect(await named({ name: "Ada", handle: "Ada.Example.com", official: true })).toEqual({
    name: "Ada",
    handle: "ada.example.com",
    official: true,
  });
  expect(await named({ name: "Ada", official: false, newMember: true })).toEqual({
    name: "Ada",
    official: false,
    newMember: true,
  });
  expect(await named({ name: "Ada", handle: "ada\u202eexample.com", official: "yes" })).toEqual({
    name: "Ada",
    official: false,
  });
});

test("a partner's key reset is kept as its time only when it is a time that has passed", async () => {
  const named = (keyResetAt: unknown) =>
    publicNames(
      () =>
        Promise.resolve(new Response(JSON.stringify({ name: "Ada", official: false, keyResetAt }), { status: 200 })),
      "D",
    )("@a:unset.cc");
  expect(await named("2026-12-10T08:00:00.000Z")).toEqual({
    name: "Ada",
    official: false,
    keyResetAt: Date.parse("2026-12-10T08:00:00.000Z"),
  });
  for (const odd of ["yesterday", new Date(Date.now() + 86_400_000).toISOString(), 1765353600000])
    expect(await named(odd)).toEqual({ name: "Ada", official: false });
});

test("a shown name has no bidi or control characters and at most 64 graphemes", () => {
  expect(shownName("  Ada‮  Love\u0007lace ")).toBe("Ada Lovelace");
  expect(shownName("‏")).toBeNull();
  expect(shownName(42)).toBeNull();
  expect([...new Intl.Segmenter().segment(shownName("👍".repeat(80)) ?? "")]).toHaveLength(64);
});

test("a key copy's status takes a PDS's future time as now, and a save names its device in the query", async () => {
  const future = new Date(Date.now() + 86_400_000).toISOString();
  const status = await spaceCopyStatus(
    answer(200, { available: true, writable: true, savedAt: future, keyCount: 4 }),
    "D",
  );
  expect(status?.savedAt).toBeLessThanOrEqual(Date.now());
  expect(status).toMatchObject({ writable: true, keyCount: 4 });
  expect(await spaceCopyStatus(answer(200, { available: false }), "D")).toBeNull();
  const sent: { url: string; body: unknown }[] = [];
  const fetchFn: Fetch = (url, init) => {
    sent.push({ url, body: JSON.parse(init.body as string) });
    return Promise.resolve(Response.json({ saved: true }));
  };
  expect(await saveSpaceCopy(fetchFn, "ABCDEFGHIJKLMNOP", new Uint8Array([1, 2]), 2)).toBe(true);
  expect(sent).toEqual([{ url: "/space-copy?deviceId=ABCDEFGHIJKLMNOP", body: { file: "AQI", keyCount: 2 } }]);
});

test("the member's passkeys for a sign-in: the door's own, and their unset.sh ones only with a 32-byte salt", async () => {
  const SALT = Buffer.alloc(32, 4).toString("base64url");
  expect(
    await signInPasskeys(answer(200, { credentials: ["d1"], web: { credentials: ["w1"], salt: SALT } }), "t"),
  ).toEqual({ credentials: ["d1"], web: { credentials: ["w1"], salt: new Uint8Array(32).fill(4) } });
  expect(
    await signInPasskeys(answer(200, { credentials: ["d1"], web: { credentials: ["w1"], salt: "AA" } }), "t"),
  ).toEqual({ credentials: ["d1"], web: null });
  expect(await signInPasskeys(answer(200, { credentials: ["d1"], web: null }), "t")).toEqual({
    credentials: ["d1"],
    web: null,
  });
  expect(await signInPasskeys(answer(503, {}), "t")).toEqual({ credentials: [], web: null });
  expect(await webPasskeySalt(answer(200, { salt: SALT }), "D")).toEqual(new Uint8Array(32).fill(4));
  expect(await webPasskeySalt(answer(403, { code: "sign_in_again" }), "D")).toBeNull();
});

test("retired passkeys come with a 32-byte challenge; their unset.sh ones only with a 32-byte salt", async () => {
  const CHALLENGE = Buffer.alloc(32, 2).toString("base64url");
  const SALT = Buffer.alloc(32, 4).toString("base64url");
  const credentials = [
    { id: "d1", rp: "door" },
    { id: "w1", rp: "web" },
    { id: 7, rp: "door" },
  ];
  expect(await retiredPasskeys(answer(200, { challenge: CHALLENGE, credentials, salt: SALT }), "D")).toEqual({
    challenge: new Uint8Array(32).fill(2),
    door: ["d1"],
    web: { credentials: ["w1"], salt: new Uint8Array(32).fill(4) },
  });
  expect(await retiredPasskeys(answer(200, { challenge: CHALLENGE, credentials, salt: null }), "D")).toMatchObject({
    web: null,
  });
  expect(await retiredPasskeys(answer(200, { challenge: "AA", credentials, salt: SALT }), "D")).toBeNull();
  expect(await retiredPasskeys(answer(404, { code: "not_found" }), "D")).toBeNull();
});
