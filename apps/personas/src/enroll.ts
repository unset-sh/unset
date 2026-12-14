// Makes a persona's account on staging's invite-only PDS with the admin password, and keeps its password in the vault.
import type { Persona } from "./persona.ts";
import { loadSecrets, saveSecrets } from "./vault.ts";

type Send = typeof fetch;

async function xrpc(send: Send, pds: URL, method: string, body: unknown, authorization?: string) {
  const response = await send(new URL(`/xrpc/${method}`, pds), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(authorization === undefined ? {} : { authorization }),
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${method} answered ${response.status}`);
  return (await response.json()) as Record<string, unknown>;
}

/** The persona's handle, or null when it already had an account. */
export async function enroll(
  persona: Persona,
  options: { pds: URL; handleDomain: string; adminPassword: string; stateDir: string; send?: Send },
): Promise<string | null> {
  if ((await loadSecrets(options.stateDir, persona.id)) !== null) return null;
  const send = options.send ?? fetch;
  const admin = `Basic ${btoa(`admin:${options.adminPassword}`)}`;
  const handle = `${persona.handle}${options.handleDomain}`;
  const { code } = await xrpc(send, options.pds, "com.atproto.server.createInviteCode", { useCount: 1 }, admin);
  const password = `${crypto.randomUUID()}-${crypto.randomUUID()}`;
  const email = `${persona.handle}@example.invalid`;
  await xrpc(send, options.pds, "com.atproto.server.createAccount", {
    handle,
    email,
    password,
    inviteCode: code,
  });
  await saveSecrets(options.stateDir, persona.id, { handle, password });
  return handle;
}
