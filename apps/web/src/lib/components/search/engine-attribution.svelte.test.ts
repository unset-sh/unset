import { describe, expect, test } from "vitest";
import { render, screen } from "@testing-library/svelte";
import EngineAttribution from "./engine-attribution.svelte";

describe("search engine attribution", () => {
  test("unknown object-property names remain text rather than an icon lookup", () => {
    const { container } = render(EngineAttribution, { props: { engines: ["constructor", "__proto__", "toString"] } });
    expect(screen.getByText("Constructor")).toBeInTheDocument();
    expect(screen.getByText("Proto")).toBeInTheDocument();
    expect(screen.getByText("ToString")).toBeInTheDocument();
    expect(container.querySelector("svg")).toBeNull();
  });
  test("no provenance omits the entire attribution row", () => {
    render(EngineAttribution, { props: { engines: [] } });
    expect(screen.queryByText("Found via")).not.toBeInTheDocument();
  });
});
