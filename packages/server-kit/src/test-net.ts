// Whether this machine can listen on IPv6 loopback, for tests that need ::1. REQUIRE_IPV6=1 turns a missing ::1 into an error.
import { createServer } from "node:net";

function listenOnIpv6Loopback(): Promise<unknown> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", resolve);
    server.listen({ host: "::1", port: 0, ipv6Only: true }, () => server.close(() => resolve(undefined)));
  });
}

export async function ipv6Loopback(env: Record<string, string | undefined> = process.env): Promise<boolean> {
  const failure = await listenOnIpv6Loopback();
  if (failure === undefined) return true;
  if (env.REQUIRE_IPV6 === "1")
    throw new Error("REQUIRE_IPV6=1 but this machine cannot listen on ::1", { cause: failure });
  return false;
}
