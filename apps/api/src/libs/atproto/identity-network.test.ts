import { describe, expect, test } from "bun:test";
import { createDidResolver, parseDid, parseHandle, resolveHandle } from "../../domains/identity/index.ts";
import { ConfigError } from "@unset-sh/server-kit";
import type { NetGuardCode, Policy, TxtResolver } from "../egress/index.ts";
import { localPlc, NetGuardError } from "../egress/index.ts";
import { createIdentityNetwork } from "./identity-network.ts";

type Seen = { policy: string; url: string; headers: unknown; timeoutMs: unknown; maxBytes: unknown };

/** A stub guard (the remote hosts are unmanaged dependencies, TE-1) recording each request. */
function guardAnswering(answer: () => Promise<{ status: number; body: Uint8Array<ArrayBuffer> }>) {
  const seen: Seen[] = [];
  const guard = {
    request: async (policy: Policy, req: { url: string; headers?: unknown; timeoutMs?: number; maxBytes?: number }) => {
      seen.push({
        policy: policy.name,
        url: req.url,
        headers: req.headers,
        timeoutMs: req.timeoutMs,
        maxBytes: req.maxBytes,
      });
      const { status, body } = await answer();
      return { status, headers: new Headers(), body };
    },
  };
  return { guard, seen };
}

const resolverAnswering = (answer: () => Promise<string[][]>) => (): TxtResolver => ({
  resolveTxt: answer,
  cancel: () => undefined,
});

const network = (guard: ReturnType<typeof guardAnswering>["guard"], txt?: () => Promise<string[][]>) =>
  createIdentityNetwork({
    guard,
    plcUrl: new URL("https://plc.directory"),
    httpTimeoutMs: 3000,
    dnsTimeoutMs: 2000,
    ...(txt ? { createResolver: resolverAnswering(txt) } : {}),
  });

describe("identity network on net-guard", () => {
  test("get_uses_the_policy_for_the_target", async () => {
    const body = new TextEncoder().encode("{}");
    const { guard, seen } = guardAnswering(async () => ({ status: 200, body }));
    const net = network(guard);
    const request = { maxBytes: 64, accept: "application/json" };
    expect(await net.get(new URL("https://plc.directory/did:plc:x"), { ...request, target: "plc" })).toEqual({
      kind: "response",
      status: 200,
      body,
    });
    await net.get(new URL("https://example.com/.well-known/did.json"), { ...request, target: "public" });
    expect(seen).toEqual([
      {
        policy: "plc",
        url: "https://plc.directory/did:plc:x",
        headers: { accept: "application/json" },
        timeoutMs: 3000,
        maxBytes: 64,
      },
      {
        policy: "atproto",
        url: "https://example.com/.well-known/did.json",
        headers: { accept: "application/json" },
        timeoutMs: 3000,
        maxBytes: 64,
      },
    ]);
  });

  test("every_net_guard_code_maps_to_a_failure", async () => {
    // Typed over every code, so a new NetGuardCode fails here until its case is added.
    const expected: Record<NetGuardCode, "unavailable" | "no_such_host" | "refused"> = {
      "egress.dns_failed": "unavailable",
      "egress.dns_timeout": "unavailable",
      "egress.connect": "unavailable",
      "egress.tls": "unavailable",
      "egress.timeout": "unavailable",
      "egress.dns_no_record": "no_such_host",
      "egress.private_address": "refused",
      "egress.redirect": "refused",
      "egress.too_large": "refused",
      "egress.internal_name": "refused",
      "egress.host_not_allowed": "refused",
      "egress.scheme": "refused",
      "egress.port": "refused",
      "egress.encoding": "refused",
      "egress.content_type": "refused",
    };
    for (const [code, kind] of Object.entries(expected)) {
      const { guard } = guardAnswering(() => Promise.reject(new NetGuardError(code as NetGuardCode)));
      const outcome = await network(guard).get(new URL("https://example.com/"), {
        target: "public",
        maxBytes: 1,
        accept: "text/plain",
      });
      expect(outcome, code).toEqual({ kind });
    }
  });

  test("plc_bound_to_plc_url", async () => {
    const { guard, seen } = guardAnswering(async () => ({ status: 200, body: new Uint8Array() }));
    const request = { target: "plc", maxBytes: 64, accept: "application/json" } as const;
    for (const url of [
      "https://evil.example.com/did:plc:x",
      "http://plc.directory/did:plc:x",
      "https://plc.directory:8443/x",
    ]) {
      expect(await network(guard).get(new URL(url), request), url).toEqual({ kind: "refused" });
    }
    expect(seen).toEqual([]);
  });

  test("public_is_https_without_userinfo", async () => {
    const { guard, seen } = guardAnswering(async () => ({ status: 200, body: new Uint8Array() }));
    const request = { target: "public", maxBytes: 64, accept: "text/plain" } as const;
    for (const url of [
      "http://example.com/",
      "https://user:pw@example.com/",
      "https://user@example.com/",
      "file:///etc/passwd",
    ]) {
      expect(await network(guard).get(new URL(url), request), url).toEqual({ kind: "refused" });
    }
    expect(seen).toEqual([]);
  });

  test("max_bytes_capped_at_64_kib", async () => {
    const { guard, seen } = guardAnswering(async () => ({ status: 200, body: new Uint8Array() }));
    await network(guard).get(new URL("https://example.com/"), {
      target: "public",
      maxBytes: 10_000_000,
      accept: "x/y",
    });
    expect(seen[0]?.maxBytes).toBe(64 * 1024);
  });

  test("plc_url_must_be_the_plc_policy_host", () => {
    // A configuration mistake, refused as one: the server exits 78 with `config.invalid PLC_URL`.
    const { guard } = guardAnswering(async () => ({ status: 200, body: new Uint8Array() }));
    for (const plcUrl of ["https://plc.example.com", "http://plc.directory"]) {
      let thrown: unknown;
      try {
        createIdentityNetwork({ guard, plcUrl: new URL(plcUrl), httpTimeoutMs: 1, dnsTimeoutMs: 1 });
      } catch (error) {
        thrown = error;
      }
      expect(thrown, plcUrl).toBeInstanceOf(ConfigError);
      expect((thrown as ConfigError).problems).toEqual([{ key: "PLC_URL", reason: "invalid" }]);
    }
  });

  test("a_plc_url_on_an_internal_host_goes_through_the_atproto_policy", async () => {
    const { guard, seen } = guardAnswering(async () => ({ status: 200, body: new Uint8Array() }));
    const plcUrl = new URL("https://plc.local.unset.sh");
    const local = createIdentityNetwork({
      guard,
      plcUrl,
      internalHosts: ["plc.local.unset.sh"],
      httpTimeoutMs: 1,
      dnsTimeoutMs: 1,
    });
    await local.get(new URL("/did:plc:abc", plcUrl), { target: "plc", maxBytes: 1, accept: "x/y" });
    expect(seen.map((s) => s.policy)).toEqual(["atproto"]);
    // Listed or not, plain http stays refused.
    expect(() =>
      createIdentityNetwork({
        guard,
        plcUrl: new URL("http://plc.local.unset.sh"),
        internalHosts: ["plc.local.unset.sh"],
        httpTimeoutMs: 1,
        dnsTimeoutMs: 1,
      }),
    ).toThrow(ConfigError);
  });

  test("the_in_stack_plc_directory_goes_through_the_local_plc_policy", async () => {
    const policies: Policy[] = [];
    const guard = {
      request: async (policy: Policy) => {
        policies.push(policy);
        return { status: 200, headers: new Headers(), body: new Uint8Array() };
      },
    };
    const plcUrl = new URL("http://plc:2582");
    const net = createIdentityNetwork({ guard, plcUrl, httpTimeoutMs: 1, dnsTimeoutMs: 1 });
    await net.get(new URL("/did:plc:abc", plcUrl), { target: "plc", maxBytes: 1, accept: "x/y" });
    expect(policies).toEqual([localPlc]);
    for (const other of ["http://plc:2583", "http://evil:2582"]) {
      expect(() => createIdentityNetwork({ guard, plcUrl: new URL(other), httpTimeoutMs: 1, dnsTimeoutMs: 1 })).toThrow(
        ConfigError,
      );
    }
  });

  test("other_errors_are_thrown", async () => {
    const { guard } = guardAnswering(() => Promise.reject(new TypeError("bad request")));
    await expect(
      network(guard).get(new URL("https://example.com/"), { target: "public", maxBytes: 1, accept: "text/plain" }),
    ).rejects.toThrow(TypeError);
  });

  test("txt_joins_chunks", async () => {
    const { guard } = guardAnswering(async () => ({ status: 200, body: new Uint8Array() }));
    const net = network(guard, async () => [["did=did:plc:", "abc"], ["v=spf1"]]);
    expect(await net.txt("_atproto.alice.example.com")).toEqual({
      kind: "records",
      records: ["did=did:plc:abc", "v=spf1"],
    });
  });

  test("oversized_did_and_handle_bodies_are_refused_before_parse", async () => {
    const did = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa");
    if (did === null) throw new Error("fixture did");
    const parsed: number[] = [];
    const original = JSON.parse;
    JSON.parse = ((text: string, reviver?: (key: string, value: unknown) => unknown) => {
      parsed.push(text.length);
      return original(text, reviver) as unknown;
    }) as typeof JSON.parse;
    try {
      const huge = new Uint8Array(1024 * 1024 + 1);
      const { guard: didGuard } = guardAnswering(async () => ({ status: 200, body: huge }));
      const didNet = network(didGuard);
      expect(
        await didNet.get(new URL(`https://plc.directory/${did}`), {
          target: "plc",
          maxBytes: 64 * 1024,
          accept: "application/did+ld+json, application/json",
        }),
      ).toEqual({ kind: "refused" });
      await expect(
        createDidResolver({
          network: didNet,
          plcUrl: new URL("https://plc.directory"),
          cacheTtlS: 0,
          cacheMax: 1,
        })(did, { consistency: "fresh" }),
      ).rejects.toMatchObject({ name: "IdentityError", kind: "invalid_doc" });

      // Spaces trim away. If this body were decoded, resolution would find the DID.
      const handleBody = new TextEncoder().encode(`${did}${" ".repeat(2048)}`);
      const { guard: handleGuard } = guardAnswering(async () => ({ status: 200, body: handleBody }));
      const handleNet = network(handleGuard, async () => []);
      const handle = parseHandle("alice.example.com");
      if (handle === null) throw new Error("fixture handle");
      expect(await resolveHandle(handleNet, handle)).toEqual({ status: "not_found" });
      expect(parsed.filter((length) => length > 1024)).toEqual([]);
    } finally {
      JSON.parse = original;
    }
  });

  test("txt_failures", async () => {
    const { guard } = guardAnswering(async () => ({ status: 200, body: new Uint8Array() }));
    const failing = (code: string) => () => Promise.reject(Object.assign(new Error(code), { code }));
    expect(await network(guard, failing("ENOTFOUND")).txt("_atproto.a.example.com")).toEqual({ kind: "no_record" });
    expect(await network(guard, failing("ENODATA")).txt("_atproto.a.example.com")).toEqual({ kind: "no_record" });
    expect(await network(guard, failing("ESERVFAIL")).txt("_atproto.a.example.com")).toEqual({ kind: "unavailable" });
    expect(await network(guard, failing("ETIMEOUT")).txt("_atproto.a.example.com")).toEqual({ kind: "unavailable" });
  });
});
