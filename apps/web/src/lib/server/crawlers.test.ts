// robots.txt and the sitemap from members' choices: directives, caps, unsafe paths, and the site switch off.
import { describe, expect, test } from "vitest";
import {
  AI_SEARCH_CRAWLERS,
  listedPath,
  MAX_AI_SEARCH_LINES,
  MAX_SITEMAP_URLS,
  robots,
  sitemap,
  TRAINING_CRAWLERS,
} from "./crawlers.ts";

const off = { PUBLIC_ORIGIN: "https://unset.test", SEARCH_LISTING: "off" } as const;
const on = { ...off, SEARCH_LISTING: "on" } as const;

describe("robots.txt and the sitemap from members' choices", () => {
  const ANN = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", handle: "ann.example.com" };
  const NO_HANDLE = { did: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" };

  test("training_is_refused_everywhere_and_ai_search_only_where_a_member_allowed_it", () => {
    const text = robots(on, [ANN, NO_HANDLE]);
    expect(text).toContain([...TRAINING_CRAWLERS.map((token) => `User-agent: ${token}`), "Disallow: /\n"].join("\n"));
    expect(text).toContain(
      [
        ...AI_SEARCH_CRAWLERS.map((token) => `User-agent: ${token}`),
        "Disallow: /@",
        "Allow: /@ann.example.com$",
        "Allow: /@did:plc:bbbbbbbbbbbbbbbbbbbbbbbb$\n",
      ].join("\n"),
    );
    expect(text).toContain("User-agent: *\nAllow: /\n");
    expect(text).toContain("Sitemap: https://unset.test/sitemap.xml");
    // Every group comes before the member lines, so a crawler that stops early has read every denial.
    expect(text.indexOf("User-agent: *")).toBeLessThan(text.indexOf("User-agent: OAI-SearchBot"));
    expect(robots(on, [])).not.toContain("Allow: /@");
  });

  test("the_site_switch_off_refuses_everything_and_names_nobody", () => {
    expect(robots(off, [ANN])).toBe("User-agent: *\nDisallow: /\n");
    expect(sitemap(off, [ANN])).not.toContain("<url>");
  });

  test("a_handle_or_did_that_could_change_a_rule_is_left_out", () => {
    const hostile = [
      { did: "did:plc:x", handle: "a*" },
      { did: "did:plc:x", handle: "a\nUser-agent: *" },
      { did: "did:plc:x", handle: "a$" },
      { did: "did:plc:x", handle: "a/b" },
      { did: "did:plc:x", handle: "a<b>" },
      { did: "did:web:x%2Fy" },
    ];
    for (const member of hostile) expect(listedPath(member), JSON.stringify(member)).toBeNull();
    const text = robots(on, [...hostile, ANN]);
    expect(text.match(/^Allow: \/@.*$/gm)).toEqual(["Allow: /@ann.example.com$"]);
    const xml = sitemap(on, [...hostile, ANN]);
    expect([...xml.matchAll(/<loc>([^<]*)<\/loc>/g)].map((match) => match[1])).toEqual([
      "https://unset.test/",
      "https://unset.test/@ann.example.com",
    ]);
    // handle.invalid is not an address: the DID is.
    expect(listedPath({ did: ANN.did, handle: "handle.invalid" })).toBe(`/@${ANN.did}`);
  });

  test("robots_is_capped_by_line_count_and_stays_under_500_kib", () => {
    const many = Array.from({ length: MAX_AI_SEARCH_LINES + 5 }, (_, i) => ({
      did: `did:plc:m${i}`,
      handle: `m${i}.x`,
    }));
    const capped = robots(on, many);
    expect(capped.match(/^Allow: \/@/gm)).toHaveLength(MAX_AI_SEARCH_LINES);
    // Long handles reach the byte budget first: RFC 9309 section 2.5 lets a crawler stop at 500 KiB.
    const long = Array.from({ length: MAX_AI_SEARCH_LINES }, (_, i) => ({
      did: `did:plc:l${i}`,
      handle: `${"h".repeat(240)}${i}.example`,
    }));
    const text = robots(on, long);
    expect(Buffer.byteLength(text)).toBeLessThan(450 * 1024 + 1);
    expect(text.match(/^Allow: \/@/gm)?.length).toBeLessThan(MAX_AI_SEARCH_LINES);
    expect(text.indexOf("Disallow: /@\n")).toBeLessThan(text.indexOf("Allow: /@"));
  });

  test("the_sitemap_lists_the_home_page_then_members_up_to_50000_urls", () => {
    const many = Array.from({ length: MAX_SITEMAP_URLS + 3 }, (_, i) => ({ did: `did:plc:s${i}` }));
    const xml = sitemap(on, many);
    expect(xml.match(/<url>/g)).toHaveLength(MAX_SITEMAP_URLS);
    expect(xml).toContain("<loc>https://unset.test/</loc>");
    expect(xml).toContain("<loc>https://unset.test/@did:plc:s0</loc>");
  });
});
