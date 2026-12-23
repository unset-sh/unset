import { expect, test } from "bun:test";
import { type EgressEvent, type GuardedRequest, type NetGuard, NetGuardError, type Policy } from "../egress/index.ts";
import { createNetGuardWith } from "../egress/request.ts";
import { createLinkPreview, decodeEntities, MAX_TAG_TEXT, pageTags, previewOf } from "./index.ts";

/** A caller who does not leave. */
const STAYS = new AbortController().signal;

const PAGE = `<!doctype html><html><head><meta charset="utf-8">
<title>Plain &amp; simple</title>
<meta property="og:title" content="Tide &amp; time &#8212; a walk">
<meta name="description" content="  A long
  walk on the coast.  ">
<meta property="article:published_time" content="2026-11-30T08:00:00+01:00">
<meta property="og:image" content="/pictures/tide.jpg">
<meta property="og:image:alt" content="Waves on a beach">
</head><body><svg><title>icon</title></svg></body></html>`;

test("og_tags_win_entities_decode_whitespace_folds_and_a_relative_picture_resolves", async () => {
  const preview = previewOf(await pageTags(PAGE), "https://news.example/2026/tide");
  expect(preview).toEqual({
    title: "Tide & time — a walk",
    description: "A long walk on the coast.",
    publishedAt: "2026-11-30T07:00:00.000Z",
    picture: "https://news.example/pictures/tide.jpg",
    pictureAlt: "Waves on a beach",
  });
});

test("a page of many empty titles is read as fast as any other of its length", async () => {
  const began = performance.now();
  const tags = await pageTags(`${"<title> </title>".repeat(120_000)}<title>Named</title><title>Late</title>`);
  expect(performance.now() - began).toBeLessThan(1000);
  expect(tags.title).toBe("Named");
});

test("a_page_without_og_tags_falls_back_to_its_title_and_names_no_picture_over_http", async () => {
  const tags = await pageTags(
    `<head><title> Only a title </title><meta name="twitter:image" content="http://x.example/a.png"></head>`,
  );
  expect(previewOf(tags, "https://x.example/")).toEqual({
    title: "Only a title",
    description: undefined,
    publishedAt: undefined,
    picture: undefined,
    pictureAlt: undefined,
  });
});

test("of a long text only the beginning is kept, however it is written", async () => {
  const long = "a &amp; ".repeat(200_000);
  const tags = await pageTags(`<title>${long}</title><meta name="description" content="${long}">`);
  for (const text of [tags.title, tags.meta.get("description") ?? ""]) {
    expect(text).toStartWith("a & a & a");
    expect(text.length).toBeLessThanOrEqual(MAX_TAG_TEXT);
  }
});

test("the picture has only the time its page left", async () => {
  const given: (number | undefined)[] = [];
  const guard: NetGuard = {
    request: async (_policy: Policy, { timeoutMs }: GuardedRequest) => {
      given.push(timeoutMs);
      if (given.length > 1) throw new NetGuardError("egress.timeout");
      await Bun.sleep(300);
      return {
        status: 200,
        headers: new Headers({ "content-type": "text/html" }),
        body: new TextEncoder().encode(PAGE),
      };
    },
  };
  const read = createLinkPreview({ guard, timeoutMs: 1_000, pageBytes: 1_000, pictureBytes: 1_000 });
  // Without its picture in time the page's own words are still answered.
  expect(await read("https://news.example/", STAYS)).toMatchObject({
    ok: true,
    preview: { title: "Tide & time — a walk" },
  });
  expect(given[0]).toBe(1_000);
  expect(given[1]).toBeGreaterThan(0);
  expect(given[1]).toBeLessThanOrEqual(710);
});

test("a caller who leaves ends the read of the page and of its picture", async () => {
  const signals: (AbortSignal | undefined)[] = [];
  const guard: NetGuard = {
    request: async (_policy, { signal }) => {
      signals.push(signal);
      return { status: 200, headers: new Headers({ "content-type": "text/html" }), body: Buffer.from(PAGE) };
    },
  };
  const leaving = new AbortController();
  const read = createLinkPreview({ guard, timeoutMs: 1, pageBytes: 1, pictureBytes: 1 });
  await read("https://news.example/a", leaving.signal);
  expect(signals).toEqual([leaving.signal, leaving.signal]);
});

test("numeric_and_unknown_references", () => {
  expect(decodeEntities("&#x41;&#66;&bogus;&#0;")).toBe("AB&bogus;&#0;");
});

function guardAnswering(
  answer: (
    policy: Policy,
    req: GuardedRequest,
  ) => Promise<{
    status: number;
    headers?: Record<string, string>;
    body: Uint8Array<ArrayBuffer>;
  }>,
) {
  const asked: {
    policy: string;
    url: string;
    redirects: number | undefined;
  }[] = [];
  const guard: NetGuard = {
    request: async (policy, req) => {
      asked.push({
        policy: policy.name,
        url: req.url,
        redirects: req.redirects,
      });
      const out = await answer(policy, req);
      return { headers: new Headers(out.headers), status: out.status, body: out.body };
    },
  };
  return {
    read: createLinkPreview({
      guard,
      timeoutMs: 8_000,
      pageBytes: 1_000_000,
      pictureBytes: 1_000_000,
    }),
    asked,
  };
}

test("the_page_goes_under_link_page_and_its_picture_under_picture_source", async () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff]);
  const { read, asked } = guardAnswering(async (policy) =>
    policy.name === "link-page"
      ? {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          body: new TextEncoder().encode(PAGE),
        }
      : { status: 200, headers: { "content-type": "image/jpeg" }, body: jpeg },
  );
  const result = await read("https://news.example/2026/tide", STAYS);
  expect(result).toEqual({
    ok: true,
    preview: {
      title: "Tide & time — a walk",
      description: "A long walk on the coast.",
      publishedAt: "2026-11-30T07:00:00.000Z",
      picture: { type: "image/jpeg", bytes: jpeg, alt: "Waves on a beach" },
    },
  });
  expect(asked).toEqual([
    {
      policy: "link-page",
      url: "https://news.example/2026/tide",
      redirects: 3,
    },
    {
      policy: "picture-source",
      url: "https://news.example/pictures/tide.jpg",
      redirects: 3,
    },
  ]);
});

test("a_picture_that_fails_or_is_not_a_picture_leaves_the_rest", async () => {
  const { read } = guardAnswering(async (policy) => {
    if (policy.name === "picture-source")
      return {
        status: 200,
        headers: { "content-type": "image/svg+xml" },
        body: new Uint8Array([1]),
      };
    return { status: 200, body: new TextEncoder().encode(PAGE) };
  });
  const result = await read("https://news.example/2026/tide", STAYS);
  expect(result.ok && result.preview.picture).toBeUndefined();
  expect(result.ok && result.preview.title).toBe("Tide & time — a walk");
});

test("a_latin1_page_is_read_in_its_own_charset", async () => {
  const bytes = new Uint8Array([
    ...new TextEncoder().encode('<meta property="og:title" content="Caf'),
    0xe9,
    ...new TextEncoder().encode('">'),
  ]);
  const { read } = guardAnswering(async () => ({
    status: 200,
    headers: { "content-type": "text/html; charset=iso-8859-1" },
    body: bytes,
  }));
  const result = await read("https://cafe.example/", STAYS);
  expect(result.ok && result.preview.title).toBe("Café");
});

test("refusals_are_unreadable_and_network_failures_unavailable", async () => {
  for (const code of ["egress.private_address", "egress.too_large", "egress.content_type"] as const) {
    const { read } = guardAnswering(() => Promise.reject(new NetGuardError(code)));
    expect(await read("https://x.example/", STAYS)).toEqual({
      ok: false,
      reason: "unreadable",
    });
  }
  for (const code of ["egress.timeout", "egress.dns_failed"] as const) {
    const { read } = guardAnswering(() => Promise.reject(new NetGuardError(code)));
    expect(await read("https://x.example/", STAYS)).toEqual({
      ok: false,
      reason: "unavailable",
    });
  }
  const missing = guardAnswering(async () => ({
    status: 404,
    body: new Uint8Array(),
  })).read;
  expect(await missing("https://x.example/", STAYS)).toEqual({
    ok: false,
    reason: "unreadable",
  });
  const down = guardAnswering(async () => ({
    status: 503,
    body: new Uint8Array(),
  })).read;
  expect(await down("https://x.example/", STAYS)).toEqual({
    ok: false,
    reason: "unavailable",
  });
});

test("a_preview_without_the_internal_hosts_exception_never_reaches_unset's_own_pds", async () => {
  const events: EgressEvent[] = [];
  const guard = createNetGuardWith(
    { internalHosts: [], allowLoopback: false, commit: "a".repeat(40), onRequest: (event) => events.push(event) },
    { lookup: async () => [{ address: "10.10.0.243", family: 4 }] },
  );
  const read = createLinkPreview({ guard, timeoutMs: 1_000, pageBytes: 1_000, pictureBytes: 1_000 });
  expect(await read("https://staging.unset.ac/", STAYS)).toEqual({ ok: false, reason: "unreadable" });
  expect(await read("https://pds/", STAYS)).toEqual({ ok: false, reason: "unreadable" });
  expect(events.map((event) => "code" in event && event.code)).toEqual([
    "egress.private_address",
    "egress.internal_name",
  ]);
});
