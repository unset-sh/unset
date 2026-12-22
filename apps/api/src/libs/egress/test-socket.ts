// Does `fetch` connect to exactly the address the policy accepted? Seen from the server's socket, with no test hook:
// the guard is the production one and asks the system's DNS server, which is this file. It needs a machine whose
// loopback holds the public addresses below, so apps/api/scripts/egress-socket-check.sh runs it in a container without
// a network.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { createServer } from "node:https";
import { dnsServer, type Reply } from "./dns.fake.ts";
import { atproto } from "./policies.ts";
import { testCertificate } from "./remote.fake.ts";
import { createNetGuard } from "./request.ts";

/** What DNS answers, and the local address of the connection it should lead to. */
const ACCEPTED = [
  ["IPv4", "93.184.215.14", "93.184.215.14"],
  ["IPv6", "2606:2800:21f:cb07:6820:80da:af6b:8b2c", "2606:2800:21f:cb07:6820:80da:af6b:8b2c"],
  ["IPv4-mapped", "::ffff:93.184.215.14", "93.184.215.14"], // the kernel makes this an IPv4 connection
  ["NAT64", "64:ff9b::5db8:d70e", "64:ff9b::5db8:d70e"], // up to the gateway, which is not ours
] as const;
/** Where a second question for the same name would lead. */
const ELSEWHERE = ["93.184.215.15", "2606:2800:21f:cb07:6820:80da:af6b:8b2d"];

const tls = testCertificate();
const guard = createNetGuard({ internalHosts: [], allowLoopback: false, commit: "c".repeat(40), ca: tls.cert });
/** The address each TCP connection arrived at. */
const connections: string[] = [];
const server = createServer(tls, (_req, res) => res.end("ok"));
let dns: Awaited<ReturnType<typeof dnsServer>>;
let answer: Reply = [];

beforeAll(async () => {
  server.on("connection", (socket) => connections.push(String(socket.localAddress).replace(/^::ffff:(?=\d+\.)/, "")));
  await new Promise<void>((resolve) => server.listen(443, "::", resolve));
  dns = await dnsServer((_query, before) => (before === 0 ? answer : ELSEWHERE), 53);
});
afterAll(async () => {
  server.close();
  await dns.close();
});
beforeEach(() => {
  connections.length = 0;
  dns.queries.length = 0;
});

test.each(ACCEPTED)("%s: DNS answers %s, the socket is at %s", async (_what, address, socket) => {
  answer = [address];
  const { status } = await guard.request(atproto, { url: "https://files.example/" });
  expect({ status, connections }).toEqual({ status: 200, connections: [socket] });
  expect(dns.queries.map((q) => q.family).sort()).toEqual(["A", "AAAA"]);
});

test("the control: a plain fetch by name asks again and lands elsewhere", async () => {
  answer = [ACCEPTED[0][1]];
  await guard.request(atproto, { url: "https://files.example/" });
  await fetch("https://files.example/", { tls: { ca: tls.cert }, keepalive: false });
  expect(connections[0]).toBe(ACCEPTED[0][2]);
  expect(ELSEWHERE).toContain(String(connections[1]));
});
