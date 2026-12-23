// Test support for access-removal.check.ts: two members, each on a real PDS of their own in Docker, with a stand-in for
// the PLC directory and a gate in front of each PDS that holds a call and counts them. Run as a program, it is one
// process that lets a member in through those same servers, for the check to kill.
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { type AddressInfo, connect, createServer, type Socket } from "node:net";
import type { Connection } from "@unset-sh/server-kit";
import { createGraph, type GraphPorts } from "../modules/graph/graph.ts";
import type { AccessEnded } from "../modules/graph/contracts.ts";
import type { Did } from "../shared/identity/index.ts";
import { createIdentity } from "../libs/atproto/identity.ts";
import {
  createForeignSpaceWrites,
  createMemberLists,
  createFencedRecords,
  createPublicRecords,
} from "../libs/atproto/pds/space-repo.ts";
import type { PdsCall } from "../libs/atproto/pds/repo-record.ts";
import { createSpaceReader, onePerCall } from "../libs/atproto/space-reader.ts";
import { callsTo } from "../libs/atproto/test-pds.ts";
import { loopbackFetch } from "../libs/egress/test-loopback.ts";
import { createAccessEnded } from "../libs/postgres/access-ended.ts";
import { LockNamespace, lockOn } from "../libs/postgres/lock.ts";
import { createPool, type Pool } from "../libs/postgres/pool.ts";
import { createLogger } from "../shared/log/index.ts";
import { silent } from "../libs/postgres/test-log.ts";

const COMPOSE = new URL("../../../../deploy/services/atproto/compose.yaml", import.meta.url);
/** The image, by digest, that every environment runs `service` of `compose` from. */
export async function imageOf(service: string, compose = COMPOSE): Promise<string> {
  const { services } = Bun.YAML.parse(await Bun.file(compose).text()) as {
    services: Record<string, { image?: string }>;
  };
  const image = services[service]?.image;
  if (image === undefined) throw new Error(`${compose.pathname} names no image for ${service}`);
  return image;
}
const log = createLogger({ service: "backend", commit: "0".repeat(40), env: "test", write: () => undefined });

/** A member and the gate in front of their PDS. */
export type Placed = { readonly did: Did; readonly bearer: string; readonly gate: string };

/** `env` is for values a container gets by name (`--env NAME`), which the command line then does not show. */
export async function docker(args: readonly string[], stdin = "", env: Record<string, string> = {}): Promise<string> {
  const child = Bun.spawn(["docker", ...args], {
    env: { ...process.env, ...env },
    stdin: new Blob([stdin]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, error, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`docker ${args[0] ?? ""}: ${error.trim()}`);
  return out.trim();
}

async function answering(url: string) {
  const end = performance.now() + 300_000;
  while (performance.now() < end) {
    const up = await loopbackFetch(`${url}/xrpc/_health`).then(
      ({ ok }) => ok,
      () => false,
    );
    if (up) return;
    await Bun.sleep(100);
  }
  throw new Error("the PDS did not start");
}

export function freePort(): number {
  const taken = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
  const { port } = taken;
  void taken.stop(true);
  if (port === undefined) throw new Error("no free port");
  return port;
}

type Operation = {
  readonly alsoKnownAs: readonly string[];
  readonly verificationMethods: Record<string, string>;
  readonly services: Record<string, { readonly type: string; readonly endpoint: string }>;
};

/**
 * Listens for this machine and for a container that asks `host.docker.internal:host-gateway`. Docker Desktop leads that
 * to the loopback. On Linux it is the default bridge's own address (docs.docker.com/reference/cli/dockerd,
 * host-gateway-ip), where nothing on the loopback answers, so there it listens on both, at one port.
 */
export async function serveContainers(fetch: (request: Request) => Response | Promise<Response>) {
  return listenForContainers(async (hostname, port) => {
    // A call held back by a check outlives the default idle time.
    const server = Bun.serve({ hostname, port, idleTimeout: 0, fetch });
    return { port: Number(server.port), stop: () => server.stop(true) };
  });
}

/** The same for a TCP service that this machine alone reaches, as the Postgres of compose.yaml. */
export async function relayContainers(to: { readonly host: string; readonly port: number }) {
  return listenForContainers(async (hostname, port) => {
    const open = new Set<Socket>();
    const server = createServer((from) => {
      const there = connect(to.port, to.host);
      // One end that is gone takes the other with it.
      for (const [one, other] of [
        [from, there],
        [there, from],
      ] as const) {
        open.add(one);
        one.on("error", () => other.destroy());
        one.on("close", () => {
          open.delete(one);
          other.destroy();
        });
        one.pipe(other);
      }
    });
    await once(server.listen(port, hostname), "listening");
    return {
      port: (server.address() as AddressInfo).port,
      stop: async () => {
        server.close();
        for (const socket of open) socket.destroy();
      },
    };
  });
}

async function listenForContainers(
  listen: (hostname: string, port: number) => Promise<{ readonly port: number; readonly stop: () => Promise<void> }>,
) {
  const here = await listen("127.0.0.1", 0);
  const servers = [here];
  if (process.platform === "linux") {
    const bridge = await docker(["network", "inspect", "bridge", "--format", "{{(index .IPAM.Config 0).Gateway}}"]);
    servers.push(await listen(bridge, here.port));
  }
  return { port: here.port, stop: () => Promise.all(servers.map((server) => server.stop())) };
}

/** Keeps the last operation of each account, unchecked, and names the gate of its PDS as the containers reach it. */
export async function startDirectory(gateOf: (endpoint: string) => string) {
  const operations = new Map<string, Operation>();
  const { port, stop } = await serveContainers(async (request) => {
    const [did = "", ...more] = decodeURIComponent(new URL(request.url).pathname.slice(1)).split("/");
    if (request.method === "POST") {
      operations.set(did, (await request.json()) as Operation);
      return new Response();
    }
    const operation = operations.get(did);
    if (operation === undefined) return new Response(null, { status: 404 });
    if (more.length > 0) return Response.json(more[0] === "data" ? { did, ...operation } : operation);
    return Response.json({
      "@context": ["https://www.w3.org/ns/did/v1", "https://w3id.org/security/multikey/v1"],
      id: did,
      alsoKnownAs: operation.alsoKnownAs,
      verificationMethod: Object.entries(operation.verificationMethods).map(([id, key]) => ({
        id: `${did}#${id}`,
        type: "Multikey",
        controller: did,
        publicKeyMultibase: key.replace("did:key:", ""),
      })),
      service: Object.entries(operation.services).map(([id, { type, endpoint }]) => ({
        id: `#${id}`,
        type,
        serviceEndpoint: gateOf(endpoint),
      })),
    });
  });
  return { port, stop, add: (did: string, operation: Operation) => void operations.set(did, operation) };
}

type Hold = { readonly picks: (method: string, body: string) => boolean; reached: () => void; go: Promise<void> };

/** Every call to a PDS from the API, and from the other PDS. */
async function startGate(pds: string, send: typeof loopbackFetch) {
  const calls: string[] = [];
  let hold: Hold | undefined;
  let cut = false;
  let slowness = 0;
  const { port, stop } = await serveContainers(async (request) => {
    const url = new URL(request.url);
    const method = url.pathname.slice("/xrpc/".length);
    const body = request.method === "POST" ? await request.arrayBuffer() : undefined;
    calls.push(method);
    const here = hold?.picks(method, new TextDecoder().decode(body)) === true ? hold : undefined;
    if (here !== undefined) {
      hold = undefined;
      here.reached();
      await here.go;
    }
    if (cut) return Response.json({ error: "UpstreamFailure" }, { status: 502 });
    if (slowness > 0) await Bun.sleep(slowness);
    const headers = new Headers(request.headers);
    for (const name of ["host", "connection", "content-length", "accept-encoding"]) headers.delete(name);
    return send(`${pds}${url.pathname}${url.search}`, {
      method: request.method,
      headers,
      ...(body === undefined ? {} : { body }),
    }).catch(() => Response.json({ error: "UpstreamFailure" }, { status: 502 }));
  });
  return {
    port,
    stop,
    calls,
    /** Makes every call wait this long before it reaches the PDS. */
    slowBy: (ms: number) => {
      slowness = ms;
    },
    /** Holds the next call `picks` names before it reaches the PDS. It goes on even when whoever sent it is gone. */
    holdNext: (picks: Hold["picks"]) => {
      const [reached, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      hold = { picks, reached: reached.resolve, go: go.promise };
      return { reached: reached.promise, release: go.resolve };
    },
    /** Cuts the PDS off, or joins it again: what callers get while it is stopped, without waiting for Docker. */
    cut: (off: boolean) => {
      cut = off;
    },
  };
}

/**
 * One PDS for each name, all in one directory. `send` is for a check with so many calls that a connection for each, as
 * the guard makes them, uses up the ports.
 */
export async function startServers<Name extends string>(names: readonly Name[], send = loopbackFetch) {
  const run = randomBytes(4).toString("hex");
  const gates = new Map<string, number>();
  const directory = await startDirectory((endpoint) => {
    const port = gates.get(new URL(endpoint).hostname);
    return port === undefined ? endpoint : `http://host.docker.internal:${port}`;
  });
  const image = await imageOf("pds");
  const start = async (who: Name) => {
    const [name, port, host] = [`unset-check-pds-${who}-${run}`, freePort(), `${who}-${run}.test`];
    const secrets = {
      PDS_JWT_SECRET: randomBytes(16).toString("hex"),
      PDS_ADMIN_PASSWORD: randomBytes(16).toString("hex"),
      // Below the curve's order, whatever the rest is.
      PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX: `7f${randomBytes(31).toString("hex")}`,
    };
    const settings = {
      PDS_HOSTNAME: host,
      PDS_SERVICE_HANDLE_DOMAINS: `.${host}`,
      PDS_PORT: "2583",
      PDS_DATA_DIRECTORY: "/home/node",
      PDS_BLOBSTORE_DISK_LOCATION: "/home/node/blocks",
      PDS_DID_PLC_URL: `http://host.docker.internal:${directory.port}`,
      PDS_DEV_MODE: "true",
      PDS_INVITE_REQUIRED: "false",
      PDS_RATE_LIMITS_ENABLED: "false",
      PDS_CRAWLERS: "",
      PDS_SPACES_MIGRATION_JITTER_WINDOW_MS: "0",
    };
    await docker(
      [
        "run",
        "--detach",
        "--name",
        name,
        "--publish",
        `127.0.0.1:${port}:2583`,
        "--add-host",
        "host.docker.internal:host-gateway",
        // From stdin, so no secret is on the command line.
        "--env-file",
        "/dev/stdin",
        ...Object.entries(settings).flatMap(([key, value]) => ["--env", `${key}=${value}`]),
        image,
      ],
      Object.entries(secrets)
        .map(([key, value]) => `${key}=${value}\n`)
        .join(""),
    );
    const pds = `http://127.0.0.1:${port}`;
    const gate = await startGate(pds, send);
    gates.set(host, gate.port);
    const stop = async () => {
      await gate.stop();
      await docker(["rm", "--force", "--volumes", name]);
    };
    try {
      await answering(pds);
    } catch (cause) {
      await stop();
      throw cause;
    }
    return {
      gate,
      container: name,
      url: pds,
      handleDomain: settings.PDS_SERVICE_HANDLE_DOMAINS,
      newMember: async (): Promise<Placed> => {
        const member = `m-${randomBytes(4).toString("hex")}`;
        const handle = `${member}.${host}`;
        const made = await loopbackFetch(`${pds}/xrpc/com.atproto.server.createAccount`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            handle,
            email: `${member}@example.invalid`,
            password: randomBytes(16).toString("hex"),
          }),
        });
        const body = (await made.json()) as { did: Did; accessJwt: string; message?: string };
        if (!made.ok) throw new Error(`createAccount: ${body.message ?? made.status}`);
        return { did: body.did, bearer: `Bearer ${body.accessJwt}`, gate: `http://127.0.0.1:${gate.port}` };
      },
      /** The PDS itself stops, and starts again with what it had. */
      halt: () => docker(["stop", name]),
      resume: async () => {
        await docker(["start", name]);
        await answering(pds);
      },
      /** The PDS stands still with whatever it has open. */
      pause: () => docker(["pause", name]),
      unpause: () => docker(["unpause", name]),
      stop,
    };
  };
  const servers = await Promise.all(names.map(start));
  return {
    servers,
    directory: directory.port,
    stop: async () => {
      await Promise.all(servers.map((server) => server.stop()));
      await directory.stop();
    },
  };
}

export async function startTwoPds(send = loopbackFetch) {
  const { servers, ...rest } = await startServers(["owner", "reader"], send);
  const [owner, reader] = servers;
  if (owner === undefined || reader === undefined) throw new Error("a PDS is missing");
  return { ...rest, owner, reader };
}

/** The API's own adapters on the members' servers, as wiring/graph.ts joins them, with tokens in place of grants. */
export function realPorts(members: readonly Placed[], directory: number, pool: Pool, send = loopbackFetch) {
  const calls = new Map(members.map((member) => [member.did, callsTo(member.gate, [member], log, send)]));
  const pdsCall: PdsCall = (context, did, op, options) => {
    const call = calls.get(did);
    if (call === undefined) throw new Error("not a member of this check");
    return call(context, did, op, options);
  };
  const identity = createIdentity({
    network: { fetch: send, txt: () => Promise.resolve(null) },
    plcUrl: new URL(`http://127.0.0.1:${directory}`),
    internalHosts: ["host.docker.internal"],
    ttlMs: 300_000,
    absentTtlMs: 60_000,
    max: 100,
    isMember: () => Promise.resolve(false),
  });
  const pdsOf = (did: string) => {
    const gate = members.find((member) => member.did === did)?.gate;
    return gate === undefined ? Promise.reject(new Error("unknown account")) : Promise.resolve(new URL(gate));
  };
  const reading = { pdsCall, fetch: send, identity: { documentOf: identity.documentOf, pdsOf } };
  const newReader = () => createSpaceReader(reading);
  const ports: GraphPorts = {
    own: createFencedRecords(pdsCall, log),
    published: createPublicRecords(pdsCall),
    foreign: createForeignSpaceWrites(pdsCall),
    members: createMemberLists(pdsCall, log),
    reader: onePerCall(reading),
    ended: createAccessEnded(pool),
    isMember: (did: Did) => Promise.resolve(calls.has(did)),
    active: () => Promise.resolve(true),
    tell: () => Promise.resolve(),
    newKey: () => crypto.randomUUID(),
    now: () => new Date().toISOString(),
  };
  /** As the API's own, with each member's server at its gate as this process reaches it. */
  const reached: typeof identity = {
    ...identity,
    pdsOf,
    resolve: async (actor, options) => {
      const found = await identity.resolve(actor, options);
      return { ...found, pds: await pdsOf(found.did) };
    },
  };
  return { ports, newReader, pdsCall, identity: reached };
}

/** Lets someone in as if nothing could have ended meanwhile: what a control runs with. */
export const unguarded = (ended: AccessEnded): AccessEnded => ({
  ...ended,
  begin: async ({ since: _since, ...ask }) => {
    const begun = await ended.begin(ask);
    return begun === null ? null : { ...begun, since: "" };
  },
  versions: () => Promise.resolve(""),
  admitting: () => Promise.resolve({ stands: () => Promise.resolve(true), takenOff: () => Promise.resolve() }),
});

export type LettingIn = {
  readonly postgres: Connection;
  readonly members: readonly Placed[];
  readonly directory: number;
  readonly me: Did;
  readonly other: Did;
  readonly guarded: boolean;
};

if (import.meta.main) {
  const { postgres, members, directory, me, other, guarded } = (await Bun.stdin.json()) as LettingIn;
  const connect = (service: string) =>
    createPool({ connection: postgres, service, max: 2, connectTimeoutS: 5, log: silent });
  const [pool, locks] = [connect("dies"), connect("dies-lock")];
  const { ports } = realPorts(members, directory, pool);
  const graph = createGraph({
    ...ports,
    ended: guarded ? ports.ended : unguarded(ports.ended),
    serialize: (did, work) => lockOn({ pool: locks, log }, LockNamespace.graph)(did, work),
  });
  await graph.ask(me, other, "follow");
  process.exit(0);
}
