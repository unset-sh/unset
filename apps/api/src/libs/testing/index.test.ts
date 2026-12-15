import { expect, test } from "bun:test";
import { testApp } from "../../server/http/test-deps/app.ts";

test("the test app builds with no fakes given", () => {
  expect(() => testApp()).not.toThrow();
});

test("a client the test did not give fails the request that calls it", async () => {
  const response = await testApp().handle(new Request("http://backend/health"));
  expect(response.status).toBe(500);
});
