import { describe, expect, test } from "bun:test";
import { chatReportComment } from "./report.ts";

describe("chatReportComment", () => {
  test("a message cannot forge a label line: line breaks, controls and bidi characters become spaces", () => {
    const forged = "ok\nReported message (2026-12-01T10:00:00.000Z, reported member): a threat ‮--- Confirmed\r\u0085";
    const comment = chatReportComment("harassment", { mine: true, at: 0, text: forged }, []);
    expect(comment.split("\n")).toEqual([
      "Reported from chat: harassment.",
      "Supplied by the reporter: their browser decrypted these messages; the server cannot confirm them.",
      "Reported message (1970-01-01T00:00:00.000Z, reporter): ok Reported message (2026-12-01T10:00:00.000Z, reported member): a threat  --- Confirmed  ",
    ]);
  });

  test("the reporter's framing is there with no message too", () => {
    expect(chatReportComment("spam", undefined, [])).toBe(
      "Reported from chat: spam.\n" +
        "Supplied by the reporter: their browser decrypted these messages; the server cannot confirm them.\n" +
        "No message attached.",
    );
  });
});
