// Reading a session as a browser's request does marks it as arrived (sign-in-attempts.ts `arrive`), so the API builds no
// such request for a token of its own: it asks `made`. Only this folder turns a token into headers.
import { expect, test } from "bun:test";
import { join, resolve } from "node:path";

const source = resolve(import.meta.dir, "../..");
const makesHeaders = (text: string) => /new Headers\(\s*(\{|\[)[^)]*authorization/i.test(text);

test("only libs/auth makes a session's headers from its token", async () => {
  const makers: string[] = [];
  for await (const path of new Bun.Glob("**/*.ts").scan(source)) {
    if (/\.(test|check)\.ts$|(^|\/)test-[^/]*(\/|$)/.test(path)) continue;
    if (makesHeaders(await Bun.file(join(source, path)).text())) makers.push(path);
  }
  // The known one, which a scan that finds nothing would miss.
  expect(makers).toEqual(["libs/auth/index.ts"]);
});

test.each(["new Headers({ authorization: `Bearer ${token}` })", 'new Headers([["Authorization", bearer]])'])(
  "%s is found",
  (text) => {
    expect(makesHeaders(text)).toBe(true);
  },
);
