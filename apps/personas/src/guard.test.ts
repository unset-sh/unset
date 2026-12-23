import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { chromium } from "@playwright/test";
import { isAllowed, onlyHosts, stagingProblem } from "./guard.ts";

setDefaultTimeout(20_000);
const allowed = ["staging.unset.sh", "staging.unset.cc", "staging.unset.ac", ".staging.unset.ac"];

describe("isAllowed", () => {
  test("takes exact hosts and dotted suffixes only", () => {
    expect(isAllowed("staging.unset.sh", allowed)).toBe(true);
    expect(isAllowed("maya.staging.unset.ac", allowed)).toBe(true);
    expect(isAllowed("unset.sh", allowed)).toBe(false);
    expect(isAllowed("evilstaging.unset.sh", allowed)).toBe(false);
    expect(isAllowed("staging.unset.sh.example.com", allowed)).toBe(false);
  });
});

describe("stagingProblem", () => {
  const web = new URL("https://staging.unset.sh");
  test("passes a staging setup", () => {
    expect(stagingProblem([web, new URL("https://staging.unset.ac")], allowed)).toBeNull();
  });
  test("refuses production in the allowed list or as an origin", () => {
    expect(stagingProblem([web], [...allowed, "unset.sh"])).toContain("unset.sh is not a staging host");
    expect(stagingProblem([new URL("https://unset.sh")], allowed)).toContain("not an allowed https origin");
  });
  test("refuses plain http and an empty list", () => {
    expect(stagingProblem([new URL("http://staging.unset.sh")], allowed)).not.toBeNull();
    expect(stagingProblem([web], [])).toBe("no allowed hosts");
  });
});

describe("onlyHosts", () => {
  test("leaves a page, a worker and a service worker a WebSocket to the allowed hosts only", async () => {
    const reached = new Set<string>();
    const ALL = ["page", "worker", "service-worker"];
    const HOSTS = ["localhost", "maya.staging.localhost", "staging.localhost", "elsewhere.localhost", "127.0.0.1"];
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(request, self) {
        const url = new URL(request.url);
        if (request.headers.get("upgrade") !== null) {
          reached.add(`${url.hostname}${url.pathname}`);
          return self.upgrade(request) ? undefined : new Response(null, { status: 400 });
        }
        if (url.pathname === "/") return new Response("<p>Hi", { headers: { "content-type": "text/html" } });
        const from = url.pathname.slice(1, -".js".length);
        const open = HOSTS.map((host) => `new WebSocket("ws://${host}:${url.port}/${from}");`).join("\n");
        return new Response(open, { headers: { "content-type": "text/javascript" } });
      },
      websocket: { message: () => undefined },
    });
    const executablePath = process.env["CHROMIUM_PATH"];
    const browser = await chromium.launch({
      ...(executablePath === undefined ? {} : { executablePath }),
      args: [onlyHosts(["localhost", ".staging.localhost"])],
    });
    try {
      const page = await browser.newPage();
      await page.goto(`http://localhost:${server.port}/`);
      await page.addScriptTag({ url: "/page.js" });
      await page.evaluate(async () => {
        new Worker("/worker.js");
        await navigator.serviceWorker.register("/service-worker.js");
        await navigator.serviceWorker.ready;
      });
      const expected = ALL.flatMap((from) => [`localhost/${from}`, `maya.staging.localhost/${from}`]).sort();
      for (let tries = 0; tries < 100 && reached.size < expected.length; tries += 1) await Bun.sleep(50);
      // A refused one would have come by now as well: each script asks for all of its hosts at once.
      await Bun.sleep(300);
      expect([...reached].sort()).toEqual(expected);
    } finally {
      await browser.close();
      await server.stop(true);
    }
  });
});
