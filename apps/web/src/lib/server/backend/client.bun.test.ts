// A write whose answer is lost has an unknown outcome, so it is sent once. Bun's fetch sends a PUT or DELETE again by
// itself when a reused connection closes (docs/runtime/networking/fetch.mdx, 1.5.0); only its real fetch shows that.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { createServer } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { type Accounts, createBackendAccounts } from "./accounts.ts";

const TOKEN = "t".repeat(32);
const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const deadline = () => AbortSignal.timeout(5000);

/** Every call the API got, and the connection it came on. */
const calls: { call: string; socket: Socket }[] = [];
/** Whether a read's answer is lost too. */
let lost = false;
const api = createServer((req, res) => {
  calls.push({ call: `${req.method} ${req.url}`, socket: req.socket });
  req.resume().once("end", () => {
    // The work is done by now; the answer to a write never leaves.
    if (lost || req.method !== "GET") return res.destroy();
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ members: [DID] }));
  });
});
let web: Accounts;
beforeAll(async () => {
  await new Promise<void>((done) => api.listen(0, "127.0.0.1", done));
  web = createBackendAccounts({ url: `http://127.0.0.1:${(api.address() as AddressInfo).port}` });
});
afterAll(() => {
  api.closeAllConnections();
  api.close();
});
beforeEach(() => {
  calls.length = 0;
  lost = false;
});

test.each<[string, string, () => Promise<unknown>]>([
  ["a block", `PUT /users/${DID}/block`, () => web.setSafety(TOKEN, DID, "block", true, deadline())],
  ["an unblock", `DELETE /users/${DID}/block`, () => web.setSafety(TOKEN, DID, "block", false, deadline())],
  [
    "a cancelled deletion",
    "DELETE /me/account/deletion-request?id=r1",
    () => web.cancelDeletion(TOKEN, "r1", deadline()),
  ],
  ["an ended session", "DELETE /me/sessions/s1", () => web.endDevice(TOKEN, "s1", deadline())],
])("%s whose answer is lost is sent once, and nobody can tell whether it was done", async (_what, call, write) => {
  await web.chosen(TOKEN, deadline());
  await expect(write()).rejects.toThrow("http.outcome_unknown");
  expect(calls.map((each) => decodeURIComponent(each.call))).toEqual(["GET /me/chosen", call]);
});

test("a write that never reached the API is unavailable, and so is a read whose answer is lost", async () => {
  const nobody = createBackendAccounts({ url: "http://127.0.0.1:1" });
  await expect(nobody.setSafety(TOKEN, DID, "block", true, deadline())).rejects.toThrow("service.unavailable");
  lost = true;
  await expect(web.chosen(TOKEN, deadline())).rejects.toThrow("service.unavailable");
});

test("reads share one connection", async () => {
  for (let read = 0; read < 3; read += 1) await web.chosen(TOKEN, deadline());
  expect(calls).toHaveLength(3);
  expect(new Set(calls.map(({ socket }) => socket)).size).toBe(1);
});
