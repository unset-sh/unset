// The API's key copy adapter (apps/api space-repo.ts createChatKeyCopies) against this stack's real PDS, @atproto/pds
// 0.6.0 with spaces: a new account's private space takes the copy as a blob its record names, gives it back byte for
// byte, takes the next one in its place, up to 5 MiB, and lets it go. The account signs in with its password, a
// full-access session, through the one agent call the adapter makes; the OAuth grant's own scopes are the browser
// test's (apps/web/e2e/chat.spec.ts). It runs in the API image on network `pds`, as pds-setup does, once up.sh is done:
//   UNSET_COMMIT="$(git rev-parse HEAD)" docker compose run --rm -T --entrypoint bun \
//     -v "$PWD/space-copy.check.ts:/app/deploy/environments/chatbrowser/space-copy.check.ts:ro" \
//     -w /app pds-setup test ./deploy/environments/chatbrowser/space-copy.check.ts
// `check:pds` explicitly runs this environment check; ordinary `bun test` discovery does not provision its PDS.
// It fails, not skips, without the PDS. Rebuild the API image with up.sh after changing this checkout's runner.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createChatKeyCopies } from "../../../apps/api/src/adapters/atproto/pds/space-repo.ts";
import type { PdsCall } from "../../../apps/api/src/adapters/atproto/pds/repo-record.ts";
import type { Did } from "../../../apps/api/src/domains/identity/index.ts";
import { SCOPE } from "../../../apps/api/src/adapters/atproto/oauth/scopes.ts";

const PDS = "https://pds.local.unset.sh";
const admin = `Basic ${btoa(`admin:${readFileSync("/run/secrets/pds_admin_password", "utf8").trim()}`)}`;

async function post(method: string, body: unknown, authorization: string): Promise<Record<string, unknown>> {
  const response = await fetch(`${PDS}/xrpc/${method}`, {
    method: "POST",
    headers: { ...(authorization === "" ? {} : { authorization }), "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${method} answered ${response.status}`);
  return (await response.json()) as Record<string, unknown>;
}

/**
 * A new account and the calls the adapter makes on an agent: `fetchHandler`, with its password session, and the
 * grant's scope as an OAuth session reports it, here one that holds the copy's blob scope.
 */
async function newAccount() {
  const { code } = await post("com.atproto.server.createInviteCode", { useCount: 1 }, admin);
  const handle = `copy-${crypto.randomUUID().slice(0, 8)}.pds.local.unset.sh`;
  const email = `${handle.split(".")[0]}@example.invalid`;
  const made = await post(
    "com.atproto.server.createAccount",
    { handle, email, password: crypto.randomUUID(), inviteCode: code },
    "",
  );
  const bearer = `Bearer ${String(made.accessJwt)}`;
  const fetchHandler = (path: string, init: RequestInit) =>
    fetch(`${PDS}${path}`, {
      ...init,
      headers: { ...Object.fromEntries(new Headers(init.headers)), authorization: bearer },
    });
  const sessionManager = { getTokenInfo: () => Promise.resolve({ scope: SCOPE }) };
  return { did: String(made.did) as Did, agent: { fetchHandler, sessionManager } };
}

/** A file like the page's: JSON around ciphertext, `kib` KiB of it. */
const fileOf = (kib: number) =>
  new TextEncoder().encode(
    JSON.stringify({
      v: 1,
      roomKeys: { ciphertext: Buffer.from(crypto.getRandomValues(new Uint8Array(kib * 768))).toString("base64") },
    }),
  );

test("a key copy goes into the member's private space, comes back whole, is replaced, and goes", async () => {
  const { did, agent } = await newAccount();
  const pdsCall = (async (_ctx, _did, op) => {
    try {
      return { kind: "ok", value: await op(agent as never) };
    } catch {
      return { kind: "rejected", xrpcError: "rejected", status: 400 };
    }
  }) as PdsCall;
  const copies = createChatKeyCopies(pdsCall);

  expect(await copies.status(did)).toEqual({ available: true, writable: true, savedAt: null, keyCount: null });
  expect(await copies.read(did)).toBeNull();

  const first = fileOf(2048);
  const at = new Date();
  expect(await copies.save(did, first, 40, at)).toBe(true);
  expect(await copies.status(did)).toEqual({
    available: true,
    writable: true,
    savedAt: at.toISOString(),
    keyCount: 40,
  });
  expect(await copies.read(did)).toEqual(first);

  // Up to a stock PDS's 5 MiB upload limit, the lexicon's maxSize.
  const largest = fileOf(5 * 1024 - 1);
  expect(largest.byteLength).toBeLessThanOrEqual(5 * 1024 * 1024);
  expect(await copies.save(did, largest, 41, new Date())).toBe(true);
  expect(await copies.read(did)).toEqual(largest);

  expect(await copies.remove(did)).toBe(true);
  expect(await copies.read(did)).toBeNull();
  expect((await copies.status(did)) as { savedAt: string | null }).toMatchObject({ savedAt: null });
  expect(await copies.remove(did)).toBe(true);
}, 120_000);
