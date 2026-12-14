import { expect, test } from "bun:test";
import { ipv6Loopback } from "./test-net.ts";

const present = await ipv6Loopback({});

test("required_ipv6_throws_only_when_absent", async () => {
  const required = await ipv6Loopback({ REQUIRE_IPV6: "1" }).catch((error: Error) => error.message);
  expect(required).toBe(present ? true : "REQUIRE_IPV6=1 but this machine cannot listen on ::1");
});

test("unrequired_ipv6_reports_without_throwing", async () => {
  expect(await ipv6Loopback({ REQUIRE_IPV6: "0" })).toBe(present);
});
