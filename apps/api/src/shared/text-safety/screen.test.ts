import { describe, expect, test } from "bun:test";
import type { Did } from "../identity/index.ts";
import { createLogger } from "../log/index.ts";
import { listsFrom, type SafetyLists } from "./lists.ts";
import { REASON_TYPES, type ServiceReport } from "../reports/report.ts";
import { createTextSafety, saveScreened, type TextClassifier, type Written } from "./screen.ts";

const AUTHOR = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const lists = listsFrom({
  source: "test",
  urls: ["blocked.example/known-abuse"],
  terms: ["unset test abuse term"],
}) as SafetyLists;
const card = (text: string): Written => ({
  collection: "sh.unset.card",
  rkey: "3jzfcijpj2z2a",
  record: { $type: "sh.unset.card", content: { $type: "sh.unset.card.text", text } },
});
const policy = { threshold: 0.8, flag: new Set(["HR", "H", "V", "S"]), childSafety: new Set(["S3"]) };

function setup(classify?: TextClassifier, answer: "filed" | "unavailable" = "filed") {
  const reports: ServiceReport[] = [];
  const lines: string[] = [];
  const log = createLogger({ service: "backend", commit: "a".repeat(40), env: "test", write: (l) => lines.push(l) });
  const screens = createTextSafety({
    lists: () => lists,
    ...(classify === undefined ? {} : { classifier: { classify, policy } }),
    review: (report) => {
      reports.push(report);
      return Promise.resolve(answer);
    },
    log,
  });
  return { screens, reports, lines };
}

describe("refuses", () => {
  test("refuses a record with an address on the list, and files it against the author", async () => {
    const { screens, reports } = setup();
    const screen = screens({ author: AUTHOR, repo: AUTHOR });
    expect(screen.refuses(card("look https://Blocked.example/known-abuse#x"))).toBe(true);
    await screen.settled();
    expect(reports).toEqual([
      {
        subject: { kind: "account", did: AUTHOR },
        reasonType: REASON_TYPES.childSafetyCsam,
        comment: expect.stringContaining("known-abuse list") as string,
        automated: true,
      },
    ]);
    expect(reports[0]?.comment).not.toContain("blocked.example");
  });

  test("refuses a listed address wherever it stands and however its slashes are written", async () => {
    const { screens } = setup();
    const screen = screens({ author: AUTHOR, repo: AUTHOR });
    for (const text of [
      "https://ok.example/ see https://blocked.example/known-abuse",
      "at:// see https://blocked.example/known-abuse",
      "[a](https:blocked.example/known-abuse)",
      "https:/blocked.example/known-abuse",
    ])
      expect([text, screen.refuses(card(text))]).toEqual([text, true]);
    await screen.settled();
  });

  test("refuses a listed address written without a scheme", async () => {
    const { screens } = setup();
    const screen = screens({ author: AUTHOR, repo: AUTHOR });
    expect(screen.refuses(card("blocked.example/known-abuse"))).toBe(true);
    expect(screen.refuses(card("see www.Blocked.example/known-abuse."))).toBe(true);
    await screen.settled();
  });

  test("finds a listed address as deep as a record may nest, and refuses a deeper one without a report", async () => {
    const { screens, reports } = setup();
    const screen = screens({ author: AUTHOR, repo: AUTHOR });
    // The record is the first level, and each list one more.
    const nested = (levels: number, text: string): Written => ({
      ...card(""),
      record: {
        $type: "sh.unset.card",
        deep: JSON.parse("[".repeat(levels - 1) + `"${text}"` + "]".repeat(levels - 1)),
      },
    });
    expect(screen.refuses(nested(100, "blocked.example/known-abuse"))).toBe(true);
    await screen.settled();
    expect(reports).toHaveLength(1);
    expect(screen.refuses(nested(100, "hello"))).toBe(false);
    expect(screen.refuses(nested(101, "hello"))).toBe(true);
    await screen.settled();
    expect(reports).toHaveLength(1);
  });

  test("lets other records through without a report", async () => {
    const { screens, reports } = setup();
    const screen = screens({ author: AUTHOR, repo: AUTHOR });
    expect(screen.refuses(card("https://blocked.example/known-abuse/other and unset test abuse term"))).toBe(false);
    await screen.settled();
    expect(reports).toEqual([]);
  });
});

describe("saved", () => {
  test("sends a classifier hit on a public record to review by its strong ref, never removing it", async () => {
    const classify: TextClassifier = () =>
      Promise.resolve([
        { label: "OK", score: 0.05 },
        { label: "HR", score: 0.91 },
        { label: "S", score: 0.4 },
      ]);
    const { screens, reports } = setup(classify);
    await screens({ author: AUTHOR, repo: AUTHOR }).saved(card("harsh words"), "bafyreicid");
    expect(reports).toEqual([
      {
        subject: { kind: "record", uri: `at://${AUTHOR}/sh.unset.card/3jzfcijpj2z2a`, cid: "bafyreicid" },
        reasonType: REASON_TYPES.other,
        comment: expect.stringContaining("HR 0.91") as string,
        automated: true,
      },
    ]);
  });

  test("a child-safety label is a child-safety report", async () => {
    const { screens, reports } = setup(() => Promise.resolve([{ label: "S3", score: 0.85 }]));
    await screens({ author: AUTHOR, repo: AUTHOR }).saved(card("words"), "bafyreicid");
    expect(reports[0]?.reasonType).toBe(REASON_TYPES.childSafety);
  });

  test("a listed term is sent to review", async () => {
    const { screens, reports } = setup();
    await screens({ author: AUTHOR, repo: AUTHOR }).saved(card("An Unset Test Abuse Term."), "bafyreicid");
    expect(reports).toEqual([
      {
        subject: { kind: "record", uri: `at://${AUTHOR}/sh.unset.card/3jzfcijpj2z2a`, cid: "bafyreicid" },
        reasonType: REASON_TYPES.childSafetyCsam,
        comment: expect.stringContaining("1 known-abuse term") as string,
        automated: true,
      },
    ]);
  });

  test("private text is checked the same way, reported by its author and place, without its words", async () => {
    const { screens, reports } = setup(() => Promise.resolve([{ label: "V", score: 0.99 }]));
    await screens({ author: AUTHOR, space: "personal space" }).saved(card("secret words"), "bafyreicid");
    expect(reports).toHaveLength(1);
    expect(reports[0]?.subject).toEqual({ kind: "account", did: AUTHOR });
    expect(reports[0]?.comment).toContain("personal space, sh.unset.card 3jzfcijpj2z2a");
    expect(reports[0]?.comment).not.toContain("secret words");
  });

  test("scores under the threshold or on labels that do not flag file nothing", async () => {
    const { screens, reports } = setup(() =>
      Promise.resolve([
        { label: "OK", score: 0.99 },
        { label: "HR", score: 0.79 },
      ]),
    );
    await screens({ author: AUTHOR, repo: AUTHOR }).saved(card("kind words"), "bafyreicid");
    expect(reports).toEqual([]);
  });

  test("a classifier that does not answer is logged and the save stands", async () => {
    const { screens, reports, lines } = setup(() => Promise.resolve("unavailable"));
    await screens({ author: AUTHOR, repo: AUTHOR }).saved(card("words"), "bafyreicid");
    expect(reports).toEqual([]);
    expect(lines.some((line) => line.includes("text_check.unavailable"))).toBe(true);
  });

  test("a listed term is sent to review also when the classifier does not answer", async () => {
    const silent: TextClassifier[] = [() => Promise.resolve("unavailable"), () => Promise.reject(new Error("down"))];
    for (const classify of silent) {
      const { screens, reports, lines } = setup(classify);
      await screens({ author: AUTHOR, repo: AUTHOR }).saved(card("An Unset Test Abuse Term."), "bafyreicid");
      expect(reports.map(({ reasonType }) => reasonType)).toEqual([REASON_TYPES.childSafetyCsam]);
      expect(lines.some((line) => line.includes("text_check.unavailable"))).toBe(true);
    }
  });

  test("a report that is not filed is logged without who or what", async () => {
    const { screens, lines } = setup(() => Promise.resolve([{ label: "H", score: 0.9 }]), "unavailable");
    await screens({ author: AUTHOR, repo: AUTHOR }).saved(card("words"), "bafyreicid");
    const unfiled = lines.find((line) => line.includes("text_check.unfiled"));
    expect(unfiled).toBeDefined();
    expect(unfiled).not.toContain(AUTHOR);
  });

  test("a record with no words is not classified", async () => {
    let asked = 0;
    const { screens } = setup(() => {
      asked += 1;
      return Promise.resolve([]);
    });
    await screens({ author: AUTHOR, repo: AUTHOR }).saved(
      { collection: "sh.unset.actor.page", rkey: "self", record: { $type: "sh.unset.actor.page", cards: [] } },
      "bafyreicid",
    );
    expect(asked).toBe(0);
  });
});

describe("saveScreened", () => {
  const done = { ok: true, cid: "bafy" } as const;
  const text = (words: string) => card(words);

  test("does not save what is refused", async () => {
    const { screens } = setup();
    const screen = screens({ author: AUTHOR, repo: AUTHOR });
    const save = () => Promise.reject(new Error("saved"));
    expect(await saveScreened(screen, text("blocked.example/known-abuse"), save)).toBe("refused");
    await screen.settled();
  });

  test("checks what was saved by its version, and nothing that was not", async () => {
    const { screens, reports } = setup();
    const screen = screens({ author: AUTHOR, repo: AUTHOR });
    const write = text("an unset test abuse term");
    expect(await saveScreened(screen, write, () => Promise.resolve({ ok: false }))).toEqual({ ok: false });
    await screen.settled();
    expect(reports).toEqual([]);
    expect(
      await saveScreened(
        screen,
        write,
        () => Promise.resolve(done),
        (saved) => saved.cid,
      ),
    ).toEqual(done);
    await screen.settled();
    expect(reports.map((report) => report.subject)).toEqual([
      { kind: "record", uri: `at://${AUTHOR}/sh.unset.card/3jzfcijpj2z2a`, cid: "bafy" },
    ]);
  });
});
