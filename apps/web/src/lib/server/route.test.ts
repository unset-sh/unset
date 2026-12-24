import { redirect } from "@sveltejs/kit";
import { expect, test } from "vitest";
import { AppError } from "#lib/errors/index.ts";
import { asRefusal } from "./route.ts";

const thrownBy = (run: () => unknown): unknown => {
  try {
    run();
  } catch (cause) {
    return cause;
  }
  throw new Error("nothing was thrown");
};

test("a failure with a catalog code is a refusal that says the code and nothing else", async () => {
  const failed = Promise.reject(new AppError("service.unavailable", { cause: new Error("private") }));
  expect(await failed.catch(asRefusal)).toStrictEqual({ ok: false, code: "service.unavailable" });
});

test.each([
  ["a redirect", thrownBy(() => redirect(303, "/login"))],
  ["an unknown error", new TypeError("broken")],
  ["something that only looks like a failure", { name: "AppError", code: "service.unavailable" }],
])("%s is thrown on as it is", (_what, cause) => {
  expect(thrownBy(() => asRefusal(cause))).toBe(cause);
});
