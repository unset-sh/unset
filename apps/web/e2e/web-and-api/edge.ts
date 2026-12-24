// Run by Bun inside the stack's first container, whose network all the others share: the one https server behind every
// name there (web, the PDS, Ozone, the PLC directory), a stand-in for that directory, and a port on which a test asks to
// hold a call until it says so.
import { createSocket } from "node:dgram";
import { readFileSync } from "node:fs";
import { createServer as createHttp, type IncomingMessage, request, type ServerResponse } from "node:http";
import { createServer as createHttps } from "node:https";
import type { Hold } from "./stack.ts";

const HOSTS: Record<string, number> = { "unset.e2e": 3100, "ozone.unset.e2e": 3000, "plc.e2e": 2582 };
const PDS = 2583;

type Held = Hold & { readonly reached: PromiseWithResolvers<void>; readonly go: PromiseWithResolvers<void> };
const holds = new Map<string, Held>();
const heldAt = (when: Hold["when"], host: string, req: IncomingMessage) => {
  const call = `${req.method ?? ""} ${host}${req.url ?? ""}`;
  for (const [id, hold] of holds)
    if (hold.when === when && call.startsWith(hold.call)) {
      holds.delete(id);
      waiting.set(id, hold);
      hold.reached.resolve();
      return hold.go.promise;
    }
  return undefined;
};
const waiting = new Map<string, Held>();

let asked = 0;
/** Every request has an address of its own: the limits for one address are not what is tested here. */
function addressed(req: IncomingMessage) {
  asked += 1;
  return { ...req.headers, "x-forwarded-for": `198.18.${(asked >> 8) % 256}.${asked % 256}` };
}

async function pass(req: IncomingMessage, res: ServerResponse) {
  const host = (req.headers.host ?? "").replace(/:\d+$/, "");
  await heldAt("before", host, req);
  const onward = request(
    {
      host: "127.0.0.1",
      port: HOSTS[host] ?? PDS,
      path: req.url,
      method: req.method,
      headers: addressed(req),
      setHost: false,
    },
    (from) => {
      void (async () => {
        await heldAt("answered", host, req);
        res.writeHead(from.statusCode ?? 502, from.rawHeaders);
        from.pipe(res);
      })();
    },
  );
  onward.on("error", () => res.destroy());
  req.pipe(onward);
}
const tls = { key: readFileSync("/stack/key.pem"), cert: readFileSync("/stack/cert.pem") };
createHttps(tls, (req, res) => void pass(req, res)).listen(443, "0.0.0.0");

/** The only DNS server here: no name exists but those in the hosts file (RFC 1035 4.1.1: QR, RD and RA set, RCODE 3). */
const dns = createSocket("udp4");
dns.on("message", (question, { port, address }) => {
  const answer = Buffer.from(question);
  answer.writeUInt16BE(0x8183, 2);
  dns.send(answer, port, address);
});
dns.bind(53, "0.0.0.0");

const bodyOf = async (req: IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req as AsyncIterable<Buffer>) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
};

let accounts = 0;
/**
 * Holds, asked for by a test: `/hold/<id>`, `/reached/<id>`, which answers once it is, and `/release/<id>`. And `/next`,
 * the number of the next unused account.
 */
createHttp((req, res) => {
  void (async () => {
    const [, what, id = ""] = (req.url ?? "").split("/");
    if (what === "next") return void res.end(String(accounts++));
    if (what === "hold") {
      const hold = JSON.parse(await bodyOf(req)) as Hold;
      const held = { ...hold, reached: Promise.withResolvers<void>(), go: Promise.withResolvers<void>() };
      holds.set(id, held);
    } else {
      const held = holds.get(id) ?? waiting.get(id);
      if (held === undefined) return void res.writeHead(404).end();
      if (what === "reached") await held.reached.promise;
      else held.go.resolve();
    }
    res.end();
  })();
}).listen(9000, "0.0.0.0");

type Operation = {
  readonly alsoKnownAs: readonly string[];
  readonly verificationMethods: Record<string, string>;
  readonly services: Record<string, { readonly type: string; readonly endpoint: string }>;
};
const operations = new Map<string, Operation>();
/** The directory keeps the last operation of each account, unchecked (web.plc.directory/spec/v0.1/did-plc). */
createHttp((req, res) => {
  void (async () => {
    const [did = "", more] = decodeURIComponent((req.url ?? "/").slice(1)).split("/");
    if (req.method === "POST") {
      operations.set(did, JSON.parse(await bodyOf(req)) as Operation);
      return void res.end();
    }
    const operation = operations.get(did);
    if (operation === undefined) return void res.writeHead(404).end();
    res.setHeader("content-type", "application/json");
    if (more !== undefined) return void res.end(JSON.stringify(more === "data" ? { did, ...operation } : operation));
    const document = {
      "@context": ["https://www.w3.org/ns/did/v1", "https://w3id.org/security/multikey/v1"],
      id: did,
      alsoKnownAs: operation.alsoKnownAs,
      verificationMethod: Object.entries(operation.verificationMethods).map(([id, key]) => ({
        id: `${did}#${id}`,
        type: "Multikey",
        controller: did,
        publicKeyMultibase: key.replace("did:key:", ""),
      })),
      service: Object.entries(operation.services).map(([id, { type, endpoint }]) => ({
        id: `#${id}`,
        type,
        serviceEndpoint: endpoint,
      })),
    };
    res.end(JSON.stringify(document));
  })();
}).listen(2582, "0.0.0.0");
