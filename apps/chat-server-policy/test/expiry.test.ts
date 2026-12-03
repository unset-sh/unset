// Every chat session ends at session_lifetime, refreshed or not, and the same device signs in again afterwards with its
// keys. Against the 90-second Synapse of test/compose.yaml, with SYNAPSE_EXPIRY_URL; it waits out that lifetime.
import { expect, test } from "bun:test";
import { doorLogin, matrix, signIn } from "./ticket.ts";

const SYNAPSE = process.env.SYNAPSE_EXPIRY_URL ?? "";
if (SYNAPSE === "")
  throw new Error("expiry.test.ts needs SYNAPSE_EXPIRY_URL (apps/chat-server-policy/test/compose.yaml)");
const LIFETIME_MS = 90_000;
const call = (method: string, path: string, body?: unknown, token?: string) =>
  matrix(SYNAPSE, method, path, body, token);

/** Refreshes every 10 s, as a client would, until the server refuses: how long after sign-in that happened. */
async function refreshUntilRefused(refreshToken: string, signedInAt: number): Promise<number> {
  let token = refreshToken;
  for (;;) {
    await Bun.sleep(10_000);
    const answer = await call("POST", "/refresh", { refresh_token: token });
    if (answer.status !== 200) return Date.now() - signedInAt;
    token = String(answer.body.refresh_token);
  }
}

test(
  "a session ends at session_lifetime with or without refreshes; the same device signs in again, keys kept",
  async () => {
    const me = await signIn(SYNAPSE);
    const signedInAt = Date.now();
    // A non-refreshable token lives exactly the session.
    expect(me.expiresInMs).toBeGreaterThan(LIFETIME_MS - 5_000);
    expect(me.expiresInMs).toBeLessThanOrEqual(LIFETIME_MS);
    const ed = Buffer.from(crypto.getRandomValues(new Uint8Array(32)))
      .toString("base64")
      .replace(/=+$/, "");
    const keys = {
      user_id: me.userId,
      device_id: me.deviceId,
      algorithms: ["m.megolm.v1.aes-sha2"],
      keys: { [`ed25519:${me.deviceId}`]: ed },
      signatures: {},
    };
    expect((await call("POST", "/keys/upload", { device_keys: keys }, me.token)).status).toBe(200);

    const refreshed = await call("POST", "/login", {
      ...(await doorLogin(me.localpart, "REFRESHING000001")),
      refresh_token: true,
    });
    expect(refreshed.status).toBe(200);
    const refusedAfter = refreshUntilRefused(String(refreshed.body.refresh_token), Date.now());

    await Bun.sleep(Math.max(0, signedInAt + LIFETIME_MS + 2_000 - Date.now()));
    const expired = await call("GET", "/account/whoami", undefined, me.token);
    expect({ status: expired.status, errcode: expired.body.errcode, soft: expired.body.soft_logout }).toEqual({
      status: 401,
      errcode: "M_UNKNOWN_TOKEN",
      soft: true,
    });
    // A refreshed session ended there too, not later.
    expect(await refusedAfter).toBeLessThanOrEqual(LIFETIME_MS + 10_000);

    // The device and its keys outlived the session: the next sign-in on it finds them.
    const again = await signIn(SYNAPSE, me.localpart, me.deviceId);
    expect(again.deviceId).toBe(me.deviceId);
    const query = await call("POST", "/keys/query", { device_keys: { [me.userId]: [] } }, again.token);
    const mine = (query.body.device_keys as Record<string, Record<string, { keys: object }>>)[me.userId];
    expect(mine?.[me.deviceId]?.keys).toEqual(keys.keys);
  },
  LIFETIME_MS + 60_000,
);
