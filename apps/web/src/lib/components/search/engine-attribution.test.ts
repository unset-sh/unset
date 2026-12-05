import { describe, expect, test } from "vitest";
import { render } from "svelte/server";
import EngineAttribution from "./engine-attribution.svelte";

describe("search engine attribution", () => {
  test("unknown object-property names remain text rather than an icon lookup", () => {
    const { body } = render(EngineAttribution, { props: { engines: ["constructor", "__proto__", "toString"] } });
    expect(body).toContain("constructor");
    expect(body).toContain("__proto__");
    expect(body).toContain("toString");
    expect(body).not.toContain("<svg");
  });
  test("no provenance omits the entire attribution row", () => {
    expect(render(EngineAttribution, { props: { engines: [] } }).body).not.toContain("Found via");
  });
});
