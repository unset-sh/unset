import { describe, expect, test } from "bun:test";
import { createWebSearch, resultsOf } from "./index.ts";

const answer =
  (body: unknown, status = 200) =>
  async () =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("SearXNG web search", () => {
  test("keeps http(s) results only, cut to the schema's lengths, at most 10", () => {
    const results = resultsOf({
      results: [
        { title: "Bun", url: "https://bun.sh/", content: "A runtime" },
        { title: "Script", url: "javascript:alert(1)", content: "x" },
        { title: "Data", url: "data:text/html,hi" },
        { title: "Relative", url: "/path" },
        { title: "", url: "https://untitled.example/" },
        { title: "T".repeat(300), url: "http://long.example/", content: "C".repeat(900) },
        ...Array.from({ length: 20 }, (_, i) => ({ title: `R${i}`, url: `https://r${i}.example/` })),
      ],
    });
    expect(results?.length).toBe(10);
    expect(results?.[0]).toEqual({ title: "Bun", url: "https://bun.sh/", snippet: "A runtime" });
    expect(results?.[1]).toEqual({ title: "T".repeat(200), url: "http://long.example/", snippet: "C".repeat(500) });
    expect(results?.[2]).toEqual({ title: "R0", url: "https://r0.example/", snippet: "" });
  });

  test("drops unwrapped engine redirects and repeats of a page, and shows markup as plain text", () => {
    const results = resultsOf({
      results: [
        { title: "A - Wikipedia", url: "http://go/v1/Ac456q87GCElaxERGAHK", content: "short" },
        { title: "A - Wikipedia", url: "https://en.wikipedia.org/wiki/A", content: "The letter" },
        { title: "A again", url: "https://www.en.wikipedia.org/wiki/A/#history" },
        { title: "Local", url: "http://localhost:3000/" },
        {
          title: "A &amp; B",
          url: "https://www.merriam-webster.com/dictionary/a",
          content: "Starting With <span class='mwtparahw'>a</span>\n &lt;b&gt;",
        },
      ],
    });
    expect(results).toEqual([
      { title: "A - Wikipedia", url: "https://en.wikipedia.org/wiki/A", snippet: "The letter" },
      { title: "A & B", url: "https://www.merriam-webster.com/dictionary/a", snippet: "Starting With a <b>" },
    ]);
  });

  test("an answer with no results list is out of contract", () => {
    expect(resultsOf({})).toBeNull();
    expect(resultsOf(null)).toBeNull();
  });

  test("asks SearXNG's JSON API with the query encoded", async () => {
    const asked: string[] = [];
    const search = createWebSearch({
      origin: "http://searxng:8080",
      fetch: async (input) => {
        asked.push(String(input));
        return answer({ results: [] })();
      },
    });
    expect(await search("a&b c")).toEqual({ ok: true, results: [] });
    expect(asked).toEqual(["http://searxng:8080/search?q=a%26b+c&format=json"]);
  });

  test("a failure, a refusal or a bad body is unavailable", async () => {
    const origin = "http://searxng:8080";
    const unavailable = { ok: false, reason: "unavailable" } as const;
    expect(await createWebSearch({ origin, fetch: answer({ results: [] }, 502) })("x")).toEqual(unavailable);
    expect(await createWebSearch({ origin, fetch: answer({ nope: 1 }) })("x")).toEqual(unavailable);
    const throws = async (): Promise<Response> => {
      throw new Error("egress.timeout");
    };
    expect(await createWebSearch({ origin, fetch: throws })("x")).toEqual(unavailable);
    const notJson = async () => new Response("<html>", { status: 200 });
    expect(await createWebSearch({ origin, fetch: notJson })("x")).toEqual(unavailable);
  });
});
