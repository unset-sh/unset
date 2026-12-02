import { describe, expect, test } from "vitest";
import { parseSearchForm } from "./search-choices.ts";

const form = (entries: [string, string][]) => {
  const data = new FormData();
  for (const [name, value] of entries) data.append(name, value);
  return data;
};

describe("parseSearchForm", () => {
  test("an unticked switch sends nothing and reads as off; texts are passed on as typed", () => {
    expect(
      parseSearchForm(
        form([
          ["aiSearch", "on"],
          ["title", " Ada "],
        ]),
      ),
    ).toEqual({
      searchEngines: false,
      aiSearch: true,
      title: " Ada ",
      description: "",
    });
    expect(parseSearchForm(form([]))).toEqual({ searchEngines: false, aiSearch: false, title: "", description: "" });
  });

  test("a switch with another value, a repeated field or a file is refused", () => {
    expect(parseSearchForm(form([["searchEngines", "true"]]))).toBeNull();
    expect(
      parseSearchForm(
        form([
          ["searchEngines", "on"],
          ["searchEngines", "on"],
        ]),
      ),
    ).toBeNull();
    expect(
      parseSearchForm(
        form([
          ["title", "a"],
          ["title", "b"],
        ]),
      ),
    ).toBeNull();
    const withFile = new FormData();
    withFile.append("description", new Blob(["x"]), "x.txt");
    expect(parseSearchForm(withFile)).toBeNull();
  });
});
