import { describe, expect, test } from "bun:test";
import type { ProxyAnswer } from "../../domains/picture-proxy/proxy.ts";
import { createLogger } from "../../shared/log/index.ts";
import { pictureProxyHandler } from "./picture-proxy.ts";

const log = createLogger({ service: "picture-proxy", commit: "test", env: "test", write: () => undefined });
const webp = new Uint8Array([1, 2, 3]);
const handler = (answer: ProxyAnswer, asked: string[] = []) =>
  pictureProxyHandler((path) => {
    asked.push(path);
    return Promise.resolve(answer);
  }, log);
const get = (path: string, method = "GET") => new Request(`http://proxy${path}`, { method });

describe("picture proxy handler", () => {
  test("a_picture_is_an_inert_webp_cached_by_how_long_its_link_lives", async () => {
    const kept = await handler({ ok: true, webp, kept: true })(get("/_picture/a/b"));
    expect(kept.status).toBe(200);
    expect(kept.headers.get("content-type")).toBe("image/webp");
    expect(kept.headers.get("cache-control")).toContain("public");
    expect(kept.headers.get("x-content-type-options")).toBe("nosniff");
    expect(kept.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(new Uint8Array(await kept.arrayBuffer())).toEqual(webp);
    const once = await handler({ ok: true, webp, kept: false })(get("/_picture/a/b"));
    expect(once.headers.get("cache-control")).toBe("private, max-age=3600");
  });

  test("a_refusal_is_a_bare_status_that_is_never_cached", async () => {
    const cases: [ProxyAnswer, number][] = [
      [{ ok: false, code: "not_found" }, 404],
      [{ ok: false, code: "refused" }, 422],
      [{ ok: false, code: "busy" }, 503],
      [{ ok: false, code: "unavailable" }, 502],
    ];
    for (const [answer, status] of cases) {
      const response = await handler(answer)(get("/_picture/a/b"));
      expect(response.status).toBe(status);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.text()).toBe("");
    }
  });

  test("only_a_get_on_a_link_path_without_a_query_reaches_the_proxy", async () => {
    const asked: string[] = [];
    const serve = handler({ ok: true, webp, kept: true }, asked);
    expect((await serve(get("/_picture/a/b", "POST"))).status).toBe(405);
    expect((await serve(get("/elsewhere"))).status).toBe(404);
    expect((await serve(get("/_picture/a/b?x=1"))).status).toBe(404);
    expect((await serve(get("/_picture/a/b", "HEAD"))).status).toBe(200);
    expect(asked).toEqual(["/_picture/a/b"]);
  });

  test("a_proxy_that_throws_is_unavailable", async () => {
    const serve = pictureProxyHandler(() => Promise.reject(new Error("boom")), log);
    expect((await serve(get("/_picture/a/b"))).status).toBe(502);
  });
});
