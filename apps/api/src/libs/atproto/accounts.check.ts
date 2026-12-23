// Accounts on a real PDS for the .check.ts files (spaces.check.ts, pds-contract.check.ts), each signed in with its
// password: a full-access session standing in for an OAuth grant. The PDS and PLC default to the chatbrowser stack's.
import { readFileSync } from "node:fs";
import { Agent } from "@atproto/api";
import type { PdsCall } from "./pds/repo-record.ts";
import { createIdentity } from "./identity.ts";
import type { Did } from "../../shared/identity/index.ts";
import { memberClient } from "./pds/repo-client.ts";

export const PDS = process.env.SPACES_PDS ?? "https://pds.local.unset.sh";
export const PLC = new URL(process.env.SPACES_PLC ?? "https://plc.local.unset.sh");
const directory = createIdentity({
  network: { fetch: (input, init) => fetch(input, init), txt: () => Promise.resolve(null) },
  plcUrl: PLC,
  internalHosts: [new URL(PDS).hostname],
  ttlMs: 300_000,
  absentTtlMs: 60_000,
  max: 100,
  isMember: () => Promise.resolve(false),
});
/** Documents from the real directory. Every account here is on PDS, which a local run may reach over plain http. */
export const identity = { documentOf: directory.documentOf, pdsOf: () => Promise.resolve(new URL(PDS)) };
const HANDLE_DOMAIN = process.env.SPACES_HANDLE_DOMAIN ?? ".pds.local.unset.sh";
/** A local PDS that asks for no invitation needs no admin password here. */
const OPEN_SIGN_UP = process.env.SPACES_OPEN_SIGN_UP === "true";
const ADMIN_PASSWORD_FILE = "/run/secrets/pds_admin_password";

function admin(): string {
  let password = process.env.SPACES_ADMIN_PASSWORD;
  if (password === undefined) {
    try {
      password = readFileSync(ADMIN_PASSWORD_FILE, "utf8").trim();
    } catch (cause) {
      throw new Error(`Set SPACES_ADMIN_PASSWORD or mount the PDS admin password at ${ADMIN_PASSWORD_FILE}`, { cause });
    }
  }
  return `Basic ${btoa(`admin:${password}`)}`;
}

async function post(method: string, body: unknown, authorization: string): Promise<Record<string, unknown>> {
  const response = await fetch(`${PDS}/xrpc/${method}`, {
    method: "POST",
    headers: { ...(authorization === "" ? {} : { authorization }), "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${method} answered ${response.status}`);
  return (await response.json()) as Record<string, unknown>;
}

export type TestAccount = {
  readonly did: Did;
  readonly handle: string;
  readonly bearer: string;
  readonly password: string;
};

const agents = new Map<string, Agent>();

export async function newAccount(): Promise<TestAccount> {
  const invite = OPEN_SIGN_UP
    ? {}
    : { inviteCode: (await post("com.atproto.server.createInviteCode", { useCount: 1 }, admin())).code };
  const name = `sp-${crypto.randomUUID().slice(0, 8)}`;
  const handle = `${name}${HANDLE_DOMAIN}`;
  const password = crypto.randomUUID();
  const made = await post(
    "com.atproto.server.createAccount",
    { handle, email: `${name}@example.invalid`, password, ...invite },
    "",
  );
  const did = String(made.did) as Did;
  const bearer = `Bearer ${String(made.accessJwt)}`;
  agents.set(
    did,
    new Agent({
      did,
      fetchHandler: (path: string, init: RequestInit) =>
        fetch(`${PDS}${path}`, {
          ...init,
          headers: { ...Object.fromEntries(new Headers(init.headers)), authorization: bearer },
        }),
    }),
  );
  return { did, handle, bearer, password };
}

export function agentOf(did: string): Agent {
  const agent = agents.get(did);
  if (agent === undefined) throw new Error("no such test account");
  return agent;
}

export const pdsCall = (async (_ctx, did, op) => {
  const agent = agentOf(did);
  try {
    return { kind: "ok", value: await op(agent, memberClient(agent, did)) };
  } catch (error) {
    const status = (error as { status?: number }).status ?? 400;
    const name = (error as { error?: string }).error ?? "rejected";
    return { kind: "rejected", xrpcError: name, status };
  }
}) as PdsCall;

/** Calls of `did` that `fetchHandler` sends, as the API makes them: a server error or no answer leaves it open. */
export function callsThrough(
  did: Did,
  fetchHandler: (path: `/${string}`, init: RequestInit) => Promise<Response>,
): PdsCall {
  const agent = new Agent({ did, fetchHandler });
  return async (_context, _did, op) => {
    try {
      return { kind: "ok", value: await op(agent, memberClient(agent, did)) };
    } catch (error) {
      const { status = 0, error: xrpcError = "" } = error as { status?: number; error?: string };
      return status >= 400 && status < 500
        ? { kind: "rejected", xrpcError, status }
        : { kind: "transient", code: "pds_unavailable" };
    }
  };
}
