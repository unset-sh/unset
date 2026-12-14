import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { enroll } from "./enroll.ts";
import { maya } from "./personas/maya.ts";
import { loadSecrets } from "./vault.ts";

test("makes the account once with an invite, and keeps the password in the vault", async () => {
  const dir = await mkdtemp(join(tmpdir(), "personas-"));
  const calls: {
    path: string;
    body: Record<string, unknown>;
    auth: string | null;
  }[] = [];
  const send = ((input: URL, init: RequestInit) => {
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    calls.push({
      path: input.pathname,
      body,
      auth: new Headers(init.headers).get("authorization"),
    });
    return Promise.resolve(
      Response.json(input.pathname.endsWith("createInviteCode") ? { code: "inv-1" } : { did: "did:plc:x" }),
    );
  }) as unknown as typeof fetch;
  const options = {
    pds: new URL("http://pds:2583"),
    handleDomain: ".staging.unset.name",
    adminPassword: "admin-pass",
    stateDir: dir,
    send,
  };
  expect(await enroll(maya, options)).toBe("maya-okafor.staging.unset.name");
  expect(await enroll(maya, options)).toBeNull();
  expect(calls.map((call) => call.path)).toEqual([
    "/xrpc/com.atproto.server.createInviteCode",
    "/xrpc/com.atproto.server.createAccount",
  ]);
  expect(calls[0]?.auth).toBe(`Basic ${btoa("admin:admin-pass")}`);
  expect(calls[1]?.body).toMatchObject({
    handle: "maya-okafor.staging.unset.name",
    inviteCode: "inv-1",
  });
  expect(calls[1]?.auth).toBeNull();
  const secrets = await loadSecrets(dir, "maya");
  expect(secrets?.password).toBe(calls[1]?.body["password"] as string);
});
