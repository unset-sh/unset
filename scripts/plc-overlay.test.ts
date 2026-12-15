// Staging's PLC overlay (deploy/environments/staging/plc/overlay.ts): reads fall through to the public directory on a 404,
// writes never reach it, and health follows staging's own directory.
import { expect, test } from "bun:test";
import { overlay } from "../deploy/environments/staging/plc/overlay.ts";

function upstream(origin: string, answer: (url: string, init?: RequestInit) => Response) {
  const calls: { url: string; method: string }[] = [];
  const stub = ((input: string, init?: RequestInit) => {
    calls.push({ url: input, method: init?.method ?? "GET" });
    return Promise.resolve(answer(input, init));
  }) as unknown as typeof fetch;
  return { up: { origin, fetch: stub }, calls };
}

const own = (answer: (url: string) => Response) => upstream("http://own", answer);
const pub = (answer: (url: string) => Response) => upstream("https://pub", answer);

test("answers from its own directory when it knows the DID", async () => {
  const a = own(() => Response.json({ id: "did:plc:aaa" }));
  const b = pub(() => new Response("never", { status: 500 }));
  const res = await overlay(a.up, b.up)(new Request("http://plc/did:plc:aaa"));
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ id: "did:plc:aaa" });
  expect(b.calls).toHaveLength(0);
});

test("falls through to the public directory on a 404, with its status and body", async () => {
  const a = own(() => new Response("unknown", { status: 404 }));
  const b = pub((url) =>
    url.endsWith("/did:plc:old/data") ? Response.json({ did: "x" }) : new Response(null, { status: 410 }),
  );
  const handler = overlay(a.up, b.up);
  const found = await handler(new Request("http://plc/did:plc:old/data"));
  expect(found.status).toBe(200);
  expect(found.headers.get("content-type")).toContain("application/json");
  expect(b.calls[0]?.url).toBe("https://pub/did:plc:old/data");
  expect((await handler(new Request("http://plc/did:plc:gone"))).status).toBe(410);
});

test("never sends a write to the public directory", async () => {
  const a = own(() => new Response("unknown", { status: 404 }));
  const b = pub(() => new Response("never", { status: 200 }));
  const res = await overlay(a.up, b.up)(new Request("http://plc/did:plc:new", { method: "POST", body: "{}" }));
  expect(res.status).toBe(404);
  expect(a.calls[0]?.method).toBe("POST");
  expect(b.calls).toHaveLength(0);
});

test("reports health from its own directory only, and 502 when an upstream fails", async () => {
  const ok = own(() => new Response("ok"));
  const down = own(() => new Response("no", { status: 500 }));
  const b = pub(() => new Response("never"));
  expect((await overlay(ok.up, b.up)(new Request("http://plc/_health"))).status).toBe(200);
  expect((await overlay(down.up, b.up)(new Request("http://plc/_health"))).status).toBe(503);
  const broken = own(() => {
    throw new Error("refused");
  });
  expect((await overlay(broken.up, b.up)(new Request("http://plc/did:plc:x"))).status).toBe(502);
  expect(b.calls).toHaveLength(0);
});
