// A DNS server on loopback for the guard's tests: c-ares asks it over UDP as it would a real one, so an answer that
// changes, a failed family or silence arrives the way it does in use. DNS itself is not ours (T5).
import { createSocket } from "node:dgram";
import { Resolver } from "node:dns/promises";
import ipaddr from "ipaddr.js";
import type { ResolveSeams } from "./resolve.ts";

export type Family = "A" | "AAAA" | "TXT";
/** Addresses (of either family; each query gets its own), behind an alias or late if so given, texts, or a failure. */
export type Reply =
  | readonly string[]
  | { cname?: string; afterMs?: number; addresses: readonly string[] }
  | { texts: readonly string[] }
  | keyof typeof RCODES
  | "garbled"
  | "silent";
export type Query = { name: string; family: Family };

const TYPES = { A: 1, CNAME: 5, TXT: 16, AAAA: 28 } as const;
const RCODES = { FORMERR: 1, SERVFAIL: 2, NXDOMAIN: 3, NOTIMP: 4, REFUSED: 5 } as const;

const nameBytes = (name: string): Buffer =>
  Buffer.concat([...name.split(".").map((l) => Buffer.from([l.length, ...Buffer.from(l)])), Buffer.from([0])]);

function record(name: string, type: number, data: Buffer): Buffer {
  const head = Buffer.alloc(10); // type, class IN, TTL 0, length
  head.writeUInt16BE(type, 0);
  head.writeUInt16BE(1, 2);
  head.writeUInt16BE(data.length, 8);
  return Buffer.concat([nameBytes(name), head, data]);
}

function question(packet: Buffer): { query: Query; end: number } {
  const labels: string[] = [];
  let at = 12;
  for (let length = packet[at] ?? 0; length > 0; length = packet[at] ?? 0) {
    labels.push(packet.toString("latin1", at + 1, at + 1 + length));
    at += 1 + length;
  }
  const type = packet.readUInt16BE(at + 1);
  const family = type === TYPES.AAAA ? "AAAA" : type === TYPES.TXT ? "TXT" : "A";
  return { query: { name: labels.join("."), family }, end: at + 5 };
}

function answerTo(packet: Buffer, reply: Exclude<Reply, "silent">): Buffer {
  const { query, end } = question(packet);
  const garbled = reply === "garbled";
  const failed = typeof reply === "string" && !garbled ? RCODES[reply] : 0;
  const cname = typeof reply === "object" && "addresses" in reply ? reply.cname : undefined;
  const texts = typeof reply === "object" && "texts" in reply ? reply.texts : [];
  const addresses = typeof reply === "string" || "texts" in reply ? [] : "addresses" in reply ? reply.addresses : reply;
  const records = addresses
    .filter((address) => address.includes(":") === (query.family === "AAAA"))
    .map((a) => record(cname ?? query.name, TYPES[query.family], Buffer.from(ipaddr.parse(a).toByteArray())));
  if (query.family === "TXT") {
    for (const text of texts)
      records.push(record(query.name, TYPES.TXT, Buffer.concat([Buffer.from([text.length]), Buffer.from(text)])));
  }
  if (cname !== undefined) records.unshift(record(query.name, TYPES.CNAME, nameBytes(cname)));
  const head = Buffer.alloc(12);
  packet.copy(head, 0, 0, 2); // the query's id
  head.writeUInt16BE(0x8180 | failed, 2);
  head.writeUInt16BE(1, 4);
  head.writeUInt16BE(garbled ? 1 : records.length, 6); // garbled: a record is promised and missing
  return Buffer.concat([head, packet.subarray(12, end), ...records]);
}

/**
 * Starts the server; `reply` is asked for every query, with how often this name and family were asked before. A free
 * port unless one is given.
 */
export async function dnsServer(reply: (query: Query, before: number) => Reply, listenPort = 0) {
  const queries: Query[] = [];
  const socket = createSocket("udp4");
  socket.on("message", (packet, from) => {
    const { query } = question(packet);
    const before = queries.filter((q) => q.name === query.name && q.family === query.family).length;
    queries.push(query);
    const answer = reply(query, before);
    if (answer === "silent") return;
    // Linux reports an answer refused by a port that has closed (a question given up on) on the next send, which is then
    // not sent: ask for that one again.
    const send = (): void =>
      socket.send(answerTo(packet, answer), from.port, from.address, (error) => {
        if ((error as NodeJS.ErrnoException | null)?.code === "ECONNREFUSED") send();
      });
    if (typeof answer === "object" && "addresses" in answer && answer.afterMs) setTimeout(send, answer.afterMs);
    else send();
  });
  await new Promise<void>((resolve) => socket.bind(listenPort, "127.0.0.1", resolve));
  const { port } = socket.address();
  const seam = {
    createResolver: (options: ConstructorParameters<typeof Resolver>[0]) => {
      const resolver = new Resolver(options);
      resolver.setServers([`127.0.0.1:${port}`]);
      return resolver;
    },
  } satisfies ResolveSeams;
  return { queries, seam, close: () => new Promise<void>((resolve) => socket.close(() => resolve())) };
}
