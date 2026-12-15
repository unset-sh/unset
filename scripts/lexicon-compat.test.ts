import { describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { breakingChanges, loadBaseline, readLexicons, run, unaccepted } from "./lexicon-compat.ts";

const root = join(import.meta.dir, "..");
const quiet = () => true;

const record = (properties: Record<string, unknown>, required: string[] = []) => ({
  "sh.test.thing": {
    lexicon: 1,
    id: "sh.test.thing",
    defs: { main: { type: "record", key: "tid", record: { type: "object", required, properties } } },
  },
});

const kinds = (before: Record<string, never> | object, after: Record<string, never> | object) =>
  breakingChanges(before as never, after as never).map((b) => `${b.kind} ${b.path}`);

describe("breaking changes", () => {
  const title = { type: "string", maxLength: 100 };

  test("an unchanged lexicon, a new optional field, a new def and a new lexicon pass", () => {
    const before = record({ title });
    const after = {
      ...record({ title, note: { type: "string" } }),
      "sh.test.other": { lexicon: 1, id: "sh.test.other", defs: { main: { type: "token" } } },
    };
    (after["sh.test.thing"].defs as Record<string, unknown>).extra = { type: "token" };
    expect(kinds(before, before)).toEqual([]);
    expect(kinds(before, after)).toEqual([]);
  });

  test("a removed lexicon, def or field fails", () => {
    expect(kinds(record({ title }), {})).toEqual(["removed-lexicon sh.test.thing"]);
    expect(kinds(record({ title }), { "sh.test.thing": { id: "sh.test.thing", defs: {} } })).toEqual([
      "removed-def sh.test.thing#main",
    ]);
    expect(kinds(record({ title, note: { type: "string" } }), record({ title }))).toEqual([
      "removed-field sh.test.thing#main.record.note",
    ]);
  });

  test("a field made required, or a new required field, fails", () => {
    expect(kinds(record({ title }), record({ title }, ["title"]))).toEqual([
      "made-required sh.test.thing#main.record.title",
    ]);
    expect(kinds(record({ title }), record({ title, new: { type: "string" } }, ["new"]))).toEqual([
      "made-required sh.test.thing#main.record.new",
    ]);
  });

  test("a changed type, ref or format fails", () => {
    expect(kinds(record({ title }), record({ title: { type: "integer" } }))).toEqual([
      "changed-type sh.test.thing#main.record.title",
    ]);
    expect(kinds(record({ r: { type: "ref", ref: "#a" } }), record({ r: { type: "ref", ref: "#b" } }))).toEqual([
      "changed-type sh.test.thing#main.record.r",
    ]);
    expect(kinds(record({ at: { type: "string" } }), record({ at: { type: "string", format: "datetime" } }))).toEqual([
      "changed-type sh.test.thing#main.record.at",
    ]);
  });

  test("any change to a size or length limit fails, tighter or looser", () => {
    expect(kinds(record({ title }), record({ title: { type: "string", maxLength: 50 } }))).toEqual([
      "changed-limit sh.test.thing#main.record.title",
    ]);
    expect(kinds(record({ title }), record({ title: { type: "string", maxLength: 200 } }))).toEqual([
      "changed-limit sh.test.thing#main.record.title",
    ]);
    expect(kinds(record({ title }), record({ title: { type: "string", maxLength: 100, minLength: 1 } }))).toEqual([
      "changed-limit sh.test.thing#main.record.title",
    ]);
    const list = (maxItems: number) => record({ tags: { type: "array", maxItems, items: title } });
    expect(kinds(list(10), list(5))).toEqual(["changed-limit sh.test.thing#main.record.tags"]);
  });

  test("limits inside array items are compared too", () => {
    const list = (maxLength: number) => record({ tags: { type: "array", items: { type: "string", maxLength } } });
    expect(kinds(list(10), list(5))).toEqual(["changed-limit sh.test.thing#main.record.tags.items"]);
  });

  test("a changed enum or closed union fails; knownValues and open unions may grow", () => {
    const e = (values: string[]) => record({ size: { type: "string", enum: values } });
    expect(kinds(e(["s", "m"]), e(["s"]))).toEqual(["changed-values sh.test.thing#main.record.size"]);
    expect(kinds(e(["s"]), e(["s", "m"]))).toEqual(["changed-values sh.test.thing#main.record.size"]);
    expect(kinds(e(["s", "m"]), e(["m", "s"]))).toEqual([]);
    const known = (values: string[]) => record({ size: { type: "string", knownValues: values } });
    expect(kinds(known(["s", "m"]), known(["s"]))).toEqual([]);
    const union = (refs: string[], closed?: boolean) => record({ c: { type: "union", refs, closed } });
    expect(kinds(union(["#a"]), union(["#a", "#b"]))).toEqual([]);
    expect(kinds(union(["#a"], true), union(["#a", "#b"], true))).toEqual([
      "changed-values sh.test.thing#main.record.c",
    ]);
    expect(kinds(union(["#a"]), union(["#a"], true))).toEqual(["changed-values sh.test.thing#main.record.c"]);
  });

  test("query parameters and output schemas are compared", () => {
    const query = (limit: number, field: string) => ({
      "sh.test.get": {
        id: "sh.test.get",
        defs: {
          main: {
            type: "query",
            parameters: { type: "params", properties: { limit: { type: "integer", maximum: limit } } },
            output: {
              encoding: "application/json",
              schema: { type: "object", properties: { [field]: { type: "string" } } },
            },
          },
        },
      },
    });
    expect(kinds(query(50, "items"), query(50, "items"))).toEqual([]);
    expect(kinds(query(50, "items"), query(100, "rows"))).toEqual([
      "changed-limit sh.test.get#main.parameters.limit",
      "removed-field sh.test.get#main.output.schema.items",
    ]);
  });
});

describe("accepted changes", () => {
  test("a break the baseline accepts with a reason no longer counts", () => {
    const breaks = breakingChanges(record({ a: { type: "string" } }), record({}));
    expect(
      unaccepted(
        breaks,
        breaks.map((b) => ({ ...b, reason: "never published" })),
      ),
    ).toEqual([]);
    expect(unaccepted(breaks, [])).toEqual(breaks);
  });

  test("a baseline entry without a reason is refused", () => {
    expect(() =>
      loadBaseline(
        JSON.stringify({ accepted: [{ nsid: "a", path: "a", kind: "removed-lexicon", detail: "" }], lexicons: {} }),
      ),
    ).toThrow("reason");
    expect(() => loadBaseline("{}")).toThrow();
  });
});

describe("the repository", () => {
  test("every lexicon file is read by its id, the plugin manifest included", () => {
    const lexicons = readLexicons(join(root, "packages", "lexicons", "lexicons"));
    expect(lexicons["sh.unset.card"]?.id).toBe("sh.unset.card");
    expect(lexicons["sh.unset.plugin.manifest"]).toBeDefined();
  });

  test("the lexicons match the baseline", () => {
    expect(run(root, false, quiet)).toBe(0);
  });

  test("deleting a field from a copy of sh.unset.card fails the check", () => {
    const copy = mkdtempSync(join(tmpdir(), "lexicon-compat-"));
    try {
      cpSync(join(root, "packages", "lexicons", "lexicons"), join(copy, "packages", "lexicons", "lexicons"), {
        recursive: true,
      });
      cpSync(
        join(root, "scripts", "lexicon-compat.baseline.json"),
        join(copy, "scripts", "lexicon-compat.baseline.json"),
      );
      const card = join(copy, "packages", "lexicons", "lexicons", "sh", "unset", "card.json");
      const doc = JSON.parse(readFileSync(card, "utf8")) as {
        defs: { main: { record: { properties: Record<string, unknown> } } };
      };
      delete doc.defs.main.record.properties.surface;
      writeFileSync(card, JSON.stringify(doc));
      expect(run(copy, false, quiet)).toBe(1);
      expect(run(copy, true, quiet)).toBe(1);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });
});
