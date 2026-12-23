// Test support: the egress guard's own fetch, let through to this machine, for test files that are not tests themselves
// (a stand-in server, an app started as a process). They may not call the global fetch either (egress-home.test.ts).
import { guardedFetch } from "./library-fetch.ts";
import { atproto } from "./policies.ts";
import { createNetGuard } from "./request.ts";

/** Waits as long as the guard lets anything wait: longer than any test holds an answer back. */
export const loopbackFetch = guardedFetch(
  createNetGuard({ internalHosts: [], allowLoopback: true, commit: "a".repeat(40) }),
  atproto,
  { timeoutMs: 30_000, maxBytes: 1024 * 1024 },
);

/**
 * For a check that sends thousands of requests: it keeps its connections and uses them again. The guard's own fetch makes
 * one for each request, enough of them to use up every port macOS has. Unzipped, as a gate hands an answer on as it came.
 */
export const keptLoopbackFetch = ((input: string | URL | Request, init?: RequestInit) => {
  const request = input instanceof Request ? new Request(input, init) : new Request(String(input), init);
  request.headers.set("accept-encoding", "identity");
  return fetch(request);
}) as typeof loopbackFetch;
