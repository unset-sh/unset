import { describe, expect, test } from "bun:test";
import { checkAnswers, joinFormRecord, joinMessage, readJoinForm } from "./join-form.ts";

describe("a community's join form", () => {
  test("reads a stored form, keeping each rule and question that fits and dropping any that does not", () => {
    expect(readJoinForm(undefined)).toEqual({ rules: [], questions: [] });
    expect(
      readJoinForm({
        $type: "sh.unset.community.joinForm",
        rules: [{ title: "Be kind", text: "No insults." }, { title: "" }],
        questions: ["Why join?"],
      }),
    ).toEqual({ rules: [{ title: "Be kind", text: "No insults." }], questions: ["Why join?"] });
    expect(readJoinForm({ rules: [{ title: "Be kind" }, "x"], questions: ["Why join?", 3, "q".repeat(121)] })).toEqual({
      rules: [{ title: "Be kind" }],
      questions: ["Why join?"],
    });
  });

  test("the record a save writes is trimmed, drops empty entries and refuses what is too long or too many", () => {
    expect(
      joinFormRecord({
        rules: [
          { title: " Be kind ", text: "  " },
          { title: "  ", text: "dropped with no title" },
        ],
        questions: ["  Why join? ", ""],
      }),
    ).toEqual({
      ok: true,
      record: { $type: "sh.unset.community.joinForm", rules: [{ title: "Be kind" }], questions: ["Why join?"] },
    });
    expect(joinFormRecord({ rules: [], questions: ["q".repeat(121)] })).toEqual({ ok: false });
    expect(joinFormRecord({ rules: [{ title: "t".repeat(65) }], questions: [] })).toEqual({ ok: false });
    expect(joinFormRecord({ rules: [{ title: "t", text: "x".repeat(501) }], questions: [] })).toEqual({ ok: false });
    expect(joinFormRecord({ rules: [], questions: Array.from({ length: 6 }, () => "q") })).toEqual({ ok: false });
    expect(joinFormRecord({ rules: Array.from({ length: 11 }, () => ({ title: "t" })), questions: [] })).toEqual({
      ok: false,
    });
  });

  test("every question needs an answer of up to 250 characters a person sees", () => {
    const questions = ["Why join?", "Where do you ride?"];
    expect(checkAnswers(questions, [" Fun ", "Hills"])).toEqual({ ok: true, answers: ["Fun", "Hills"] });
    expect(checkAnswers(questions, ["Fun"])).toEqual({ ok: false });
    expect(checkAnswers(questions, ["Fun", "  "])).toEqual({ ok: false });
    expect(checkAnswers(questions, ["Fun", "h".repeat(251)])).toEqual({ ok: false });
    expect(checkAnswers([], undefined)).toEqual({ ok: true, answers: [] });
  });

  test("the request's message pairs each question with its answer, and is empty with no questions", () => {
    expect(joinMessage(["Why join?", "Where?"], ["Fun", "Hills"])).toBe("Why join?\nFun\n\nWhere?\nHills");
    expect(joinMessage([], [])).toBeUndefined();
  });
});
