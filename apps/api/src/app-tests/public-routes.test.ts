import { expect, test } from "bun:test";
import { routeAuthz } from "../shared/http/route-guards.ts";
import { internalApi } from "../app.ts";
import { testDeps } from "./test-deps/index.ts";
import { PUBLIC_ROUTES } from "./test-deps/public-routes.ts";

test("every_public_route_is_on_the_reviewed_list", () => {
  const declared = Object.entries(routeAuthz(internalApi(testDeps())))
    .filter(([, access]) => access === "public")
    .map(([route]) => route)
    .sort();
  expect(declared).toEqual([...PUBLIC_ROUTES]);
});
