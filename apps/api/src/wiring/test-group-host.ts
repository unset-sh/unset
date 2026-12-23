// Test support for community-rights.check.ts: the group host unset runs, in Docker, with a stand-in for the PLC
// directory that also serves unset's did:web document. The API's own adapters talk to it at the public address it is
// told it has. A member's PDS is not run: its one part here, service auth signed with the member's key, is done in
// place.
import { randomBytes } from "node:crypto";
import { Secret } from "@unset-sh/server-kit";
import { createActAsGroup } from "../libs/atproto/group-host/as-group.ts";
import { MEMBER_METHODS, membersSpace } from "../libs/atproto/group-host/membership.ts";
import { testClient, testMembers } from "../libs/atproto/group-host/test-members.ts";
import type { PdsCall } from "../libs/atproto/pds/repo-record.ts";
import { loadServiceIdentity } from "../libs/atproto/service-identity.ts";
import type { Fetch } from "../libs/egress/index.ts";
import { loopbackFetch } from "../libs/egress/test-loopback.ts";
import type { Did } from "../shared/identity/index.ts";
import type { Logger } from "../shared/log/index.ts";
import { docker, freePort, startDirectory } from "./test-real-pds.ts";

/** As deploy/services/atproto/compose.yaml pins it: group-host 0.13.0. */
const IMAGE =
  "ghcr.io/bluesky-social/group-host@sha256:9d16c0e1245e305000f61be137b8e4901bf24ce0079f7ecf930491494f2b5e5b";
const HOST = { url: new URL("https://groups.unset.test"), did: "did:web:groups.unset.test" };
const silent: Logger = { info: () => {}, warn: () => {}, error: () => {}, logError: () => {} };

/** Called before each request the API sends the host; an answer from it is given in the host's place. */
type Between = (method: string, url: URL) => Promise<Response | undefined> | Response | undefined;

export async function startGroupHost() {
  const identity = await loadServiceIdentity("https://unset.test", new Secret(`7f${randomBytes(31).toString("hex")}`));
  if (identity === undefined) throw new Error("no identity");
  const directory = startDirectory((endpoint) => endpoint);
  const document = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => Response.json(identity.document()),
  });
  const [name, port] = [`unset-check-group-host-${randomBytes(4).toString("hex")}`, freePort()];
  const settings = {
    PORT: "2600",
    PUBLIC_URL: HOST.url.origin,
    HANDLE_DOMAIN: ".c.unset.test",
    DATA_DIR: "/data",
    PLC_URL: `http://host.docker.internal:${directory.port}`,
    DID_WEB_SCHEME: "http",
    DID_WEB_HOSTS: `unset.test=host.docker.internal:${document.port}`,
    INVITE_REQUIRED: "false",
    RATE_LIMITS: "off",
    PDS_CRAWLERS: "",
  };
  await docker([
    "run",
    "--detach",
    "--platform",
    "linux/amd64",
    "--name",
    name,
    "--publish",
    `127.0.0.1:${port}:2600`,
    "--add-host",
    "host.docker.internal:host-gateway",
    "--tmpfs",
    "/data:uid=1000,gid=1000",
    ...Object.entries(settings).flatMap(([key, value]) => ["--env", `${key}=${value}`]),
    IMAGE,
    "group-host",
  ]);
  const at = `http://127.0.0.1:${port}`;
  const stop = async () => {
    await docker(["rm", "--force", "--volumes", name]);
    await Promise.all([directory.stop(), document.stop(true)]);
  };
  const end = performance.now() + 60_000;
  while (
    !(await loopbackFetch(`${at}/xrpc/_health`).then(
      ({ ok }) => ok,
      () => false,
    ))
  ) {
    if (performance.now() > end) {
      await stop();
      throw new Error("the group host did not start");
    }
    await Bun.sleep(100);
  }

  /** A fetch to the host at the address it is told it has, with `between` in the way. */
  const through =
    (between: Between = () => undefined): Fetch =>
    async (input, given) => {
      const request = new Request(input as Request, given);
      const url = new URL(request.url);
      const { method, headers } = request;
      const init = { method, headers, ...(method === "GET" ? {} : { body: await request.arrayBuffer() }) };
      if (url.origin !== HOST.url.origin) throw new Error(`asked elsewhere: ${url.origin}`);
      const { signal } = request;
      const cut = new Promise<never>((_, reject) =>
        signal.addEventListener("abort", () => reject(new Error("cut off", { cause: signal.reason }))),
      );
      signal.throwIfAborted();
      const answered = await Promise.race([between(url.pathname.replace("/xrpc/", ""), url), cut]);
      return answered ?? loopbackFetch(`${at}${url.pathname}${url.search}`, { ...init, signal });
    };

  const members = testMembers(HOST.did);
  const { serviceAuth } = members;
  const pdsCall = (async (_context, member, op) => {
    const getServiceAuth = async ({ lxm }: { lxm: string }) => ({ data: { token: await serviceAuth(member, lxm) } });
    return {
      kind: "ok",
      value: await op({ com: { atproto: { server: { getServiceAuth } } } } as never, undefined as never),
    };
  }) as PdsCall;

  const client = await testClient(through(), silent);
  const asGroup = (fetch: Fetch) => createActAsGroup({ ...HOST, client, pdsCall, fetch });

  /** What someone does at the host with another app: `method` as `member`. */
  const ask = async (member: Did, method: string, body: Record<string, unknown>) => {
    const response = await through()(new URL(`/xrpc/${method}`, HOST.url), {
      method: "POST",
      headers: { authorization: `Bearer ${await serviceAuth(member, method)}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const answer = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) throw new Error(`${method}: ${JSON.stringify(answer)}`);
    return answer;
  };
  /** The same as the group, in `space`, for `member`: a procedure with `body`, else a query for the space. */
  const askAsGroup = async (member: Did, group: Did, space: string, method: string, body?: Record<string, unknown>) => {
    const session = await asGroup(through())(member, group, space);
    if (!session.ok) throw new Error(`as the group: ${session.failure}`);
    const response = await (body === undefined
      ? session.value.fetchHandler(`/xrpc/${method}?${new URLSearchParams({ space }).toString()}`, { method: "GET" })
      : session.value.fetchHandler(`/xrpc/${method}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }));
    const answer = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) throw new Error(`${method}: ${JSON.stringify(answer)}`);
    return answer;
  };
  /** What the host says the policy of `space` is now. */
  const policyOf = async (admin: Did, group: Did, space: string) =>
    (await askAsGroup(admin, group, space, "com.atproto.space.getSpace")).policy;
  const newPerson = async (): Promise<Did> => {
    const { did, publicKey } = await members.make();
    await loopbackFetch(`http://127.0.0.1:${directory.port}/${did}`, {
      method: "POST",
      body: JSON.stringify({
        alsoKnownAs: [`at://${did.slice(8, 18)}.unset.test`],
        verificationMethods: { atproto: publicKey },
        services: { atproto_pds: { type: "AtprotoPersonalDataServer", endpoint: "https://pds.unset.test" } },
      }),
    });
    return did;
  };

  return {
    ...HOST,
    identity,
    pdsCall,
    through,
    asGroup,
    ask,
    askAsGroup,
    policyOf,
    newPerson,
    /** A community `founder` is the admin of. */
    found: async (founder: Did, joinPolicy: "open" | "approval") => {
      const label = `g${randomBytes(6).toString("hex")}`;
      const { did } = await ask(founder, "org.atgrp.internal.createGroup", {
        handle: `${label}.c.unset.test`,
        displayName: "Riders",
        joinPolicy,
      });
      return did as Did;
    },
    joins: (member: Did, group: Did) => ask(member, MEMBER_METHODS.join, { group }),
    /** Gives `member` these roles, whatever they held. */
    setRoles: (admin: Did, group: Did, member: Did, roles: readonly string[]) =>
      askAsGroup(admin, group, membersSpace(group), "com.atproto.space.putRecord", {
        space: membersSpace(group),
        repo: group,
        collection: "org.atgrp.membership",
        rkey: member,
        record: { $type: "org.atgrp.membership", roles, createdAt: new Date().toISOString() },
      }),
    putOut: (admin: Did, group: Did, member: Did) =>
      askAsGroup(admin, group, membersSpace(group), "com.atproto.space.deleteRecord", {
        space: membersSpace(group),
        repo: group,
        collection: "org.atgrp.membership",
        rkey: member,
      }),
    halt: () => docker(["pause", name]),
    resume: () => docker(["unpause", name]),
    stop,
  };
}
