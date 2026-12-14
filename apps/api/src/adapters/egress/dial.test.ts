// The Bun dial: the guard connects to the vetted address itself and keeps the name for Host, SNI and the certificate
// check. These pin that the name, not the dialled IP, is what the certificate must cover; idempotent requests try
// vetted addresses in order; the environment's proxy is never used.

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createServer, type Socket } from "node:net";
import type { TLSSocket } from "node:tls";
import { atproto, internalPolicy, plc } from "./policies.ts";
import {
  type FakeServer,
  fakeResolver,
  httpServer,
  httpsServer,
  loopbackDial,
  testCertificate,
} from "./remote.fake.ts";
import { createNetGuardWith, type NetGuardHooks } from "./request.ts";
import { NetGuardError } from "./resolve.ts";
import { ipv6Loopback } from "@unset-sh/server-kit/test-net";

const tls = testCertificate();
const ipv6 = await ipv6Loopback();
const COMMIT = "c".repeat(40);
const PUBLIC = "93.184.215.14";
const PUBLIC_2 = "93.184.215.15";

const sni: (string | false | null)[] = [];
let server: FakeServer;
let proxy: FakeServer;
beforeAll(async () => {
  server = await httpsServer(tls, (req, res) => {
    sni.push((req.socket as TLSSocket).servername);
    res.end("ok");
  });
  proxy = await httpServer((_req, res) => res.end("proxied"));
});
afterAll(async () => {
  await server.close();
  await proxy.close();
});

const guardWith = (hooks: NetGuardHooks) =>
  createNetGuardWith({ internalHosts: [], allowLoopback: false, commit: COMMIT, ca: tls.cert }, hooks);

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof NetGuardError) return error.code;
    throw error;
  }
  return "resolved";
}

describe("dial", () => {
  test("certificate_checked_against_the_name_not_the_address", async () => {
    // The certificate names plc.directory, never 127.0.0.1 or the vetted address: success means the name was checked.
    const ok = guardWith({
      lookup: fakeResolver({ "plc.directory": [PUBLIC] }).lookup,
      ...loopbackDial(server.port).hooks,
    });
    expect((await ok.request(plc, { url: "https://plc.directory/" })).status).toBe(200);
    expect(sni.at(-1)).toBe("plc.directory");
    // A trusted CA, the same server, a name the certificate does not cover: refused.
    const other = guardWith({
      lookup: fakeResolver({ "other.example": [PUBLIC] }).lookup,
      ...loopbackDial(server.port).hooks,
    });
    expect(await codeOf(other.request(atproto, { url: "https://other.example/" }))).toBe("egress.tls");
  });

  test("each_vetted_address_tried_in_order", async () => {
    const dialled: string[] = [];
    // The TLS server listens only on IPv4; standard IPv6 loopback refuses the first connection without extra aliases.
    const hooks: NetGuardHooks = {
      lookup: fakeResolver({ "plc.directory": [PUBLIC, PUBLIC_2] }).lookup,
      port: server.port,
      dial: (address) => {
        dialled.push(address);
        return address === PUBLIC ? "::1" : "127.0.0.1";
      },
    };
    expect((await guardWith(hooks).request(plc, { url: "https://plc.directory/" })).status).toBe(200);
    expect(dialled).toEqual([PUBLIC, PUBLIC_2]);
  });

  test.skipIf(!ipv6)(
    "silent_address_gives_way_to_the_next (needs IPv6 loopback)",
    async () => {
      // A listener that accepts and never answers: without a per-address limit the deadline would end the request.
      const sockets = new Set<Socket>();
      const silent = createServer((socket) => {
        sockets.add(socket);
        socket.once("close", () => sockets.delete(socket));
      });
      await new Promise<void>((resolve, reject) => {
        silent.once("error", reject);
        silent.listen({ port: server.port, host: "::1", ipv6Only: true }, resolve);
      });
      try {
        const dialled: string[] = [];
        const hooks: NetGuardHooks = {
          lookup: fakeResolver({ "plc.directory": [PUBLIC, PUBLIC_2] }).lookup,
          port: server.port,
          dial: (address) => {
            dialled.push(address);
            return address === PUBLIC ? "::1" : "127.0.0.1";
          },
        };
        const response = await guardWith(hooks).request(plc, { url: "https://plc.directory/", timeoutMs: 15_000 });
        expect(response.status).toBe(200);
        expect(dialled).toEqual([PUBLIC, PUBLIC_2]);
      } finally {
        for (const socket of sockets) socket.destroy();
        await new Promise<void>((resolve, reject) => silent.close((error) => (error ? reject(error) : resolve())));
      }
    },
    12_000,
  );

  test("accepted_post_waits_for_headers_without_replay", async () => {
    const received: string[] = [];
    let answer: ReturnType<typeof setTimeout> | undefined;
    const remote = await httpsServer(tls, (req, res) => {
      let body = "";
      req.setEncoding("utf8");
      req.on("data", (chunk: string) => {
        body += chunk;
      });
      req.on("end", () => {
        received.push(body);
        // The server has accepted the operation, but its headers arrive after the address-fallback timer.
        if (received.length === 1) answer = setTimeout(() => res.end("committed"), 5_500);
        else res.end("replayed");
      });
    });
    try {
      const guard = guardWith({
        lookup: fakeResolver({ "pds.example": [PUBLIC, PUBLIC_2] }).lookup,
        ...loopbackDial(remote.port).hooks,
      });
      const response = await guard.request(atproto, {
        url: "https://pds.example/write",
        method: "POST",
        body: new TextEncoder().encode("one write"),
        timeoutMs: 8_000,
      });
      expect(received).toEqual(["one write"]);
      expect(new TextDecoder().decode(response.body)).toBe("committed");
    } finally {
      clearTimeout(answer);
      await remote.close();
    }
  }, 10_000);

  test("accepted_post_still_obeys_the_overall_deadline", async () => {
    const remote = await httpsServer(tls, (req) => {
      req.resume();
    });
    try {
      const guard = guardWith({
        lookup: fakeResolver({ "pds.example": [PUBLIC, PUBLIC_2] }).lookup,
        ...loopbackDial(remote.port).hooks,
      });
      expect(
        await codeOf(
          guard.request(atproto, {
            url: "https://pds.example/write",
            method: "POST",
            body: new TextEncoder().encode("one write"),
            timeoutMs: 200,
          }),
        ),
      ).toBe("egress.timeout");
      expect(remote.requests).toHaveLength(1);
    } finally {
      await remote.close();
    }
  }, 2_000);

  test.each([
    { method: "POST", outcome: "egress.connect", submissions: 1 },
    { method: "GET", outcome: "resolved", submissions: 2 },
    { method: "PUT", outcome: "resolved", submissions: 2 },
  ] as const)("$method retries_connection_loss_only_when_idempotent", async ({ method, outcome, submissions }) => {
    const received: string[] = [];
    const remote = await httpServer((req, res) => {
      let body = "";
      req.setEncoding("utf8");
      req.on("data", (chunk: string) => {
        body += chunk;
      });
      req.on("end", () => {
        received.push(body);
        if (received.length === 1) res.destroy();
        else res.end("ok");
      });
    });
    try {
      const guard = guardWith({
        lookup: fakeResolver({ service: ["10.0.0.1", "10.0.0.2"] }).lookup,
        ...loopbackDial(remote.port).hooks,
      });
      expect(
        await codeOf(
          guard.request(internalPolicy("service", ["http://service"]), {
            url: "http://service/write",
            method,
            ...(method === "GET" ? {} : { body: new TextEncoder().encode("one write") }),
            timeoutMs: 2_000,
          }),
        ),
      ).toBe(outcome);
      expect(received).toHaveLength(submissions);
      if (method === "POST") expect(received).toEqual(["one write"]);
    } finally {
      await remote.close();
    }
  });

  test("tls_failure_does_not_try_the_next_address", async () => {
    const dialled: string[] = [];
    const hooks: NetGuardHooks = {
      lookup: fakeResolver({ "other.example": [PUBLIC, PUBLIC_2] }).lookup,
      port: server.port,
      dial: (address) => {
        dialled.push(address);
        return "127.0.0.1";
      },
    };
    expect(await codeOf(guardWith(hooks).request(atproto, { url: "https://other.example/" }))).toBe("egress.tls");
    expect(dialled).toEqual([PUBLIC]);
  });

  describe("environment proxy", () => {
    const KEYS = ["HTTPS_PROXY", "https_proxy", "NO_PROXY", "no_proxy"] as const;
    const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
    afterEach(() => {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });

    test("proxy_variables_ignored", async () => {
      process.env.HTTPS_PROXY = `http://127.0.0.1:${proxy.port}`;
      process.env.https_proxy = `http://127.0.0.1:${proxy.port}`;
      // A NO_PROXY that names loopback (as on a developer machine behind a proxy) would hide the proxy from Bun.
      process.env.NO_PROXY = "";
      process.env.no_proxy = "";
      const guard = guardWith({
        lookup: fakeResolver({ "plc.directory": [PUBLIC] }).lookup,
        ...loopbackDial(server.port).hooks,
      });
      const response = await guard.request(plc, { url: "https://plc.directory/" });
      expect(new TextDecoder().decode(response.body)).toBe("ok");
      expect(proxy.requests).toHaveLength(0);
    });
  });
});
