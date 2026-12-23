// Test support for community-rights.check.ts: the group host unset runs, in Docker, with a stand-in for the PLC
// directory that also serves unset's did:web document. The API's own adapters talk to it at the public address it is
// told it has. A member's PDS is not run: its one part here, service auth signed with the member's key, is done in
// place.
import { randomBytes } from "node:crypto";
import { Secret } from "@unset-sh/server-kit";
import { createActAsGroup } from "../libs/atproto/group-host/as-group.ts";
import { createHostedGroups } from "../libs/atproto/group-host/hosted.ts";
import { identityOver, TEST_PLC } from "../libs/atproto/identity.fake.ts";
import { MEMBER_METHODS, membersSpace, metaSpace } from "../libs/atproto/group-host/membership.ts";
import { testApp, testClient, testMembers } from "../libs/atproto/group-host/test-members.ts";
import type { PdsCall } from "../libs/atproto/pds/repo-record.ts";
import { loadServiceIdentity } from "../libs/atproto/service-identity.ts";
import type { Fetch } from "../libs/egress/index.ts";
import { loopbackFetch } from "../libs/egress/test-loopback.ts";
import type { Did } from "../shared/identity/index.ts";
import type { Logger } from "../shared/log/index.ts";
import { docker, freePort, imageOf, serveContainers, startDirectory } from "./test-real-pds.ts";

const HOST = { url: new URL("https://groups.unset.test"), did: "did:web:groups.unset.test" };
/** A name the API resolves, which it never does for one under `.test`; only this file's stand-ins are asked. */
const HANDLE_DOMAIN = ".c.checks.unset.name";
const UNSET = "did:web:unset.test";
const silent: Logger = { info: () => {}, warn: () => {}, error: () => {}, logError: () => {} };

/** Called before each request the API sends the host; an answer from it is given in the host's place. */
type Between = (method: string, url: URL) => Promise<Response | undefined> | Response | undefined;

export async function startGroupHost() {
  const identity = await loadServiceIdentity("https://unset.test", new Secret(`7f${randomBytes(31).toString("hex")}`));
  if (identity === undefined) throw new Error("no identity");
  const directory = await startDirectory((endpoint) => endpoint);
  const document = await serveContainers(() => Response.json(identity.document()));
  const [name, port] = [`unset-check-group-host-${randomBytes(4).toString("hex")}`, freePort()];
  const settings = {
    PORT: "2600",
    PUBLIC_URL: HOST.url.origin,
    HANDLE_DOMAIN,
    DATA_DIR: "/data",
    PLC_URL: `http://host.docker.internal:${directory.port}`,
    DID_WEB_SCHEME: "http",
    DID_WEB_HOSTS: `unset.test=host.docker.internal:${document.port}`,
    // As staging has it: only a member unset vouches for founds, and unset ends that itself.
    INVITE_REQUIRED: "true",
    FOUNDER_ISSUERS: UNSET,
    HOST_ADMINS: UNSET,
    PROVISIONING_CLIENTS: "*",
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
    await imageOf("group-host"),
    "group-host",
  ]);
  const at = `http://127.0.0.1:${port}`;
  const stop = async () => {
    await docker(["rm", "--force", "--volumes", name]);
    await Promise.all([directory.stop(), document.stop()]);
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
  /** What unset itself may do at the host as its operator. */
  const asOperator = async (method: string, body: Record<string, unknown>) => {
    const token = await identity.signServiceJwt({ aud: HOST.did, lxm: method, ttlS: 60 });
    const response = await through()(new URL(`/xrpc/${method}`, HOST.url), {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`${method}: ${String(response.status)}`);
  };
  /** The API's own resolver, over the stand-in PLC directory and the host's answer for its handles (as handle-dns.ts). */
  const resolver = identityOver(
    {
      fetch: async (input) => {
        const url = new URL(input instanceof Request ? input.url : input);
        if (url.origin !== TEST_PLC.origin) return new Response(null, { status: 404 });
        return loopbackFetch(`http://127.0.0.1:${directory.port}${url.pathname}`);
      },
      txt: async (record) => {
        const handle = record.slice("_atproto.".length);
        if (!handle.endsWith(HANDLE_DOMAIN)) return null;
        const answer = await loopbackFetch(`${at}/xrpc/com.atproto.identity.resolveHandle?handle=${handle}`);
        return answer.ok ? [`did=${((await answer.json()) as { did: string }).did}`] : null;
      },
    },
    { internalHosts: [HOST.url.hostname, "pds.unset.test"], max: 1_000 },
  );
  /** What the host says the policy of `space` is now. */
  const policyOf = async (admin: Did, group: Did, space: string) =>
    (await askAsGroup(admin, group, space, "com.atproto.space.getSpace")).policy;
  const newPerson = async (): Promise<Did> => {
    const { did, publicKey } = await members.make();
    directory.add(did, {
      alsoKnownAs: [`at://${did.slice(8, 18)}.unset.test`],
      verificationMethods: { atproto: publicKey },
      services: { atproto_pds: { type: "AtprotoPersonalDataServer", endpoint: "https://pds.unset.test" } },
    });
    return did;
  };

  return {
    ...HOST,
    identity,
    hosted: createHostedGroups({ url: HOST.url, identity: resolver }),
    client,
    pdsCall,
    serviceAuth,
    through,
    asGroup,
    ask,
    askAsGroup,
    policyOf,
    newPerson,
    /** A community `founder` is the admin of. */
    found: async (founder: Did, joinPolicy: "open" | "approval") => {
      const label = `g${randomBytes(6).toString("hex")}`;
      await asOperator("org.atgrp.internal.addFounder", { did: founder });
      const { did } = await ask(founder, "org.atgrp.internal.createGroup", {
        handle: `${label}${HANDLE_DOMAIN}`,
        displayName: "Riders",
        joinPolicy,
      });
      await asOperator("org.atgrp.internal.removeFounder", { did: founder });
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
    /** Lets only the group's members read `space`. */
    closes: async (admin: Did, group: Did, space: string) => {
      const policy = (await policyOf(admin, group, space)) as Record<string, unknown>;
      await askAsGroup(admin, group, space, "com.atproto.space.updateSpace", {
        space,
        policy: { ...policy, publicRead: false },
      });
    },
    /** An app's grant on a new community of `founder`'s, with unset's scope, got as unset gets its own. */
    grantTo: async (founder: Did) => {
      const app = await testApp(HOST.url, through());
      await asOperator("org.atgrp.internal.addFounder", { did: founder });
      const method = "org.atgrp.internal.provisionGroup";
      const made = await app.send(`/xrpc/${method}`, {
        method: "POST",
        headers: { authorization: `Bearer ${await serviceAuth(founder, method)}`, "content-type": "application/json" },
        body: JSON.stringify({
          handle: `g${randomBytes(6).toString("hex")}${HANDLE_DOMAIN}`,
          displayName: "Riders",
          joinPolicy: "open",
          scope: "atproto",
          clientId: app.clientId,
        }),
      });
      await asOperator("org.atgrp.internal.removeFounder", { did: founder });
      if (!made.ok) throw new Error(`provisionGroup: ${await made.text()}`);
      const answer = (await made.json()) as { did: Did; session: { access_token: string; refresh_token: string } };
      let { access_token: access, refresh_token: refresh } = answer.session;
      return {
        group: answer.did,
        /** Whether the host still renews it. */
        renews: async () => {
          const renewed = await app.send("/oauth/token", {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
              grant_type: "refresh_token",
              refresh_token: refresh,
              client_id: app.clientId,
            }).toString(),
          });
          if (!renewed.ok) return false;
          ({ access_token: access, refresh_token: refresh } = (await renewed.json()) as typeof answer.session);
          return true;
        },
        /** Whether it may write the group's name in its meta space. */
        writes: async () => {
          const space = metaSpace(answer.did);
          const record = { $type: "org.atgrp.about", displayName: "Changed", createdAt: new Date().toISOString() };
          const written = await app.send(
            "/xrpc/com.atproto.space.putRecord",
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ space, repo: answer.did, collection: "org.atgrp.about", rkey: "self", record }),
            },
            access,
          );
          return written.ok;
        },
      };
    },
    halt: () => docker(["pause", name]),
    resume: () => docker(["unpause", name]),
    stop,
  };
}
