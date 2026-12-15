import { describe, expect, test } from "vitest";
import { orderedLabels, SENSITIVE_DEFAULT, verdictOf } from "./sensitive.ts";

describe("verdictOf", () => {
  test("a picture without labels shows, whatever the viewer chose", () => {
    expect(verdictOf(undefined, SENSITIVE_DEFAULT)).toEqual({ show: "show" });
    expect(verdictOf([], { ...SENSITIVE_DEFAULT, nudity: "hide" })).toEqual({ show: "show" });
  });

  test("by default every label blurs, naming each", () => {
    expect(verdictOf(["graphic-media", "nudity"], SENSITIVE_DEFAULT)).toEqual({
      show: "blur",
      names: ["Nudity", "Graphic violence or gore"],
    });
  });

  test("the strictest choice wins, and only the labels that chose it are named", () => {
    const choices = { nudity: "show", sexual: "blur", porn: "hide", graphicMedia: "blur" } as const;
    expect(verdictOf(["nudity", "sexual"], choices)).toEqual({ show: "blur", names: ["Sexual content"] });
    expect(verdictOf(["sexual", "porn"], choices)).toEqual({ show: "hide", names: ["Porn"] });
    expect(verdictOf(["nudity"], choices)).toEqual({ show: "show" });
  });

  test("across several labels that blur and hide, hide wins and names every label that hides", () => {
    const choices = { nudity: "blur", sexual: "hide", porn: "hide", graphicMedia: "blur" } as const;
    expect(verdictOf(["nudity", "sexual", "porn", "graphic-media"], choices)).toEqual({
      show: "hide",
      names: ["Sexual content", "Porn"],
    });
  });
});

describe("orderedLabels", () => {
  test("keeps known labels once, in their order, and none as undefined", () => {
    expect(orderedLabels(["porn", "nudity", "porn", "spoiler"])).toEqual(["nudity", "porn"]);
    expect(orderedLabels([])).toBeUndefined();
  });
});
