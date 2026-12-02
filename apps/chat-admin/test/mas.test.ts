// Against a running MAS (root compose.yaml, profile `chat`): create an account, mint a session on it and revoke it,
// through the real adapter and commands. Needs MAS_ADMIN_URL, MAS_TOKEN_URL, MAS_CLIENT_ID and MAS_CLIENT_SECRET, the
// admin client the profile's MAS lists; it fails, not skips, without them. Not part of `bun run check`.
import { expect, test } from "bun:test";
import { run } from "../src/commands.ts";
import { createMas } from "../src/mas.ts";

const env = (key: string) => {
  const value = process.env[key];
  if (value === undefined || value === "") throw new Error(`${key} is required: start the root compose chat profile`);
  return value;
};
const mas = createMas({
  adminUrl: env("MAS_ADMIN_URL"),
  tokenUrl: env("MAS_TOKEN_URL"),
  clientId: env("MAS_CLIENT_ID"),
  clientSecret: env("MAS_CLIENT_SECRET"),
});
const newUser = () =>
  Array.from(
    crypto.getRandomValues(new Uint8Array(24)),
    (byte) => "abcdefghijklmnopqrstuvwxyz0123456789"[byte % 36],
  ).join("");
const user = newUser();
const other = newUser();

test("create, create again, mint on a device, refuse another member's revoke, then revoke twice", async () => {
  expect(await run(mas, { cmd: "create_account", user }, 300, Date.now)).toEqual({
    kind: "ok",
    body: { created: true },
  });
  expect(await run(mas, { cmd: "create_account", user }, 300, Date.now)).toEqual({
    kind: "ok",
    body: { created: false },
  });
  const minted = await run(mas, { cmd: "mint_session", user, deviceId: "CHATADMIN1" }, 300, Date.now);
  if (minted.kind !== "ok") throw new Error(`mint: ${minted.kind}`);
  const sessionId = String(minted.body.sessionId);
  expect(typeof minted.body.token).toBe("string");
  expect(await run(mas, { cmd: "create_account", user: other }, 300, Date.now)).toMatchObject({ kind: "ok" });
  expect(await run(mas, { cmd: "revoke_session", user: other, sessionId }, 300, Date.now)).toEqual({
    kind: "conflict",
    code: "not_owner",
  });
  for (let i = 0; i < 2; i++) {
    expect(await run(mas, { cmd: "revoke_session", user, sessionId }, 300, Date.now)).toEqual({ kind: "ok", body: {} });
  }
});
