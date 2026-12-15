// body-cap.ts: adapter-node's cap is the largest maxBody in the route table, so a route whose limit sits above the cap,
// or a cap above every route, fails here.
import { expect, test } from "vitest";
import { BODY_CAP } from "./body-cap.ts";
import { ROUTES } from "./routes.ts";

test("the_cap_is_the_largest_route_body", () => {
  const largest = Math.max(1, ...Object.values(ROUTES).map((policy) => policy.maxBody ?? 0));
  expect(BODY_CAP).toBe(largest);
});
