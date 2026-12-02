// accounts.ts `mutualTlsFetch`: web reaches backend over mutual TLS with its client certificate, and refuses a backend
// whose certificate its CA did not sign. The fixture server requires client certificates. These test certificates
// are made with OpenSSL in a temporary folder and deleted afterwards; they do not provision a deployment.
// Current deployment ownership and the external legacy TLS helper are documented in apps/web/docs/site/running.md.
// The operator supplies real environment secrets separately.
import { testPki } from "@unset-sh/server-kit/test-pki";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createBackendAccounts } from "./accounts.ts";

const { pem, ca, leaf, remove } = testPki("web-tls-");
const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const EXPIRES = new Date(Date.now() + 3 * 86_400_000).toISOString();

let backend: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  for (const name of ["server-ca", "client-ca", "other-ca"]) ca(name);
  leaf("backend", "server-ca", "extendedKeyUsage=serverAuth\nsubjectAltName=DNS:localhost\n");
  leaf("web", "client-ca", "extendedKeyUsage=clientAuth\n");
  backend = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    tls: { cert: pem("backend.crt"), key: pem("backend.key"), ca: pem("client-ca.crt"), requestCert: true },
    fetch: () => Response.json({ did: DID, expiresAt: EXPIRES, email: "confirmed" }),
  });
});

afterAll(async () => {
  await backend.stop(true);
  remove();
});

const accounts = (tls?: { cert: string; key: string; ca: string }) =>
  createBackendAccounts({ url: `https://localhost:${backend.port}`, ...(tls ? { tls } : {}) });
const deadline = () => AbortSignal.timeout(5000);

describe("mutual TLS with backend", () => {
  test("web's_certificate_reaches_backend", async () => {
    const web = accounts({ cert: pem("web.crt"), key: pem("web.key"), ca: pem("server-ca.crt") });
    expect(await web.memberOf("t".repeat(32), deadline())).toEqual({
      did: DID,
      expiresAt: EXPIRES,
      email: "confirmed",
    });
  });

  test("without_web's_certificate_backend_is_unavailable", async () => {
    await expect(accounts().memberOf("t".repeat(32), deadline())).rejects.toThrow("service.unavailable");
  });

  test("a_backend_certificate_another_ca_signed_is_refused", async () => {
    const wrongCa = accounts({ cert: pem("web.crt"), key: pem("web.key"), ca: pem("other-ca.crt") });
    await expect(wrongCa.memberOf("t".repeat(32), deadline())).rejects.toThrow("service.unavailable");
  });
});
