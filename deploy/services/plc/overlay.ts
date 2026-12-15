// Staging's `plc`: the one PLC address the API, graph worker and group host use. Reads ask staging's own directory
// (plc-directory, which holds community DIDs) first and fall through to the public one on a 404, so members' and older
// DIDs still resolve. Writes (POST /<did>) go to staging's directory only and never reach the public one.
// Run by the pinned Bun image (deploy/environments/staging/compose.yaml); nothing here is imported by the apps.
const MAX_BYTES = 1_048_576;
const TIMEOUT_MS = 5000;

type Upstream = { origin: string; fetch: typeof fetch };

async function ask(up: Upstream, request: Request, path: string): Promise<Response> {
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const body = hasBody ? await request.arrayBuffer() : undefined;
  if (body && body.byteLength > MAX_BYTES) return new Response("too large", { status: 413 });
  const headers = new Headers();
  const type = request.headers.get("content-type");
  if (type) headers.set("content-type", type);
  const answer = await up.fetch(up.origin + path, {
    method: request.method,
    headers,
    body: body ?? null,
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const bytes = await answer.arrayBuffer();
  if (bytes.byteLength > MAX_BYTES) return new Response("upstream too large", { status: 502 });
  const out = new Headers();
  const answerType = answer.headers.get("content-type");
  if (answerType) out.set("content-type", answerType);
  return new Response(bytes, { status: answer.status, headers: out });
}

export function overlay(own: Upstream, pub: Upstream): (request: Request) => Promise<Response> {
  return async (request) => {
    const url = new URL(request.url);
    const path = url.pathname + url.search;
    try {
      if (request.method === "GET" && url.pathname === "/_health") {
        const health = await own.fetch(`${own.origin}/_health`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
        await health.body?.cancel();
        return new Response(health.ok ? "ok" : "unavailable", { status: health.ok ? 200 : 503 });
      }
      const first = await ask(own, request, path);
      if (request.method !== "GET" || first.status !== 404) return first;
      return await ask(pub, request, path);
    } catch {
      return new Response("upstream unavailable", { status: 502 });
    }
  };
}

if (import.meta.main) {
  Bun.serve({
    port: 2582,
    maxRequestBodySize: MAX_BYTES,
    fetch: overlay({ origin: "http://plc-directory:2582", fetch }, { origin: "https://plc.directory", fetch }),
  });
}
