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
