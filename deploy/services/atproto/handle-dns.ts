// Answers DNS for the PDS's handle domain inside a cluster with no public DNS: `_atproto.<handle>` TXT, the DNS method
// of atproto.com/specs/handle, with the DID the PDS itself gives for that handle. The API asks it through the cluster's
// DNS, as it asks public DNS elsewhere, and still checks that the DID's document names the handle.
// Run by the pinned Bun image (kubernetes.yaml); nothing here is imported by the apps.
import { createSocket } from "node:dgram";

const TXT = 16;
const TTL_S = 30;
const NOERROR = 0;
const SERVFAIL = 2;
const NXDOMAIN = 3;
const DID = /^did:(?:plc:[a-z2-7]{24}|web:[a-z0-9.-]{1,200})$/;

type Lookup = (handle: string) => Promise<string | null>;

/** The question's name in lower case, its type and where it ends; null for anything but one plain question. */
export function question(packet: Uint8Array): { name: string; type: number; end: number } | null {
  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  if (packet.length < 17 || (view.getUint16(2) & 0xf800) !== 0 || view.getUint16(4) !== 1) return null;
  const labels: string[] = [];
  let at = 12;
  for (;;) {
    const length = packet[at];
    if (length === undefined || length > 63 || at + length >= packet.length) return null;
    at += 1;
    if (length === 0) break;
    labels.push(new TextDecoder().decode(packet.subarray(at, at + length)).toLowerCase());
    at += length;
  }
  return at + 4 > packet.length ? null : { name: labels.join("."), type: view.getUint16(at), end: at + 4 };
}

function reply(packet: Uint8Array, end: number, code: number, text?: string): Uint8Array {
  const value = new TextEncoder().encode(text ?? "");
  // A pointer to the question's name, TXT, IN, the TTL, then one character string.
  const record =
    text === undefined ? [] : [0xc0, 12, 0, TXT, 0, 1, 0, 0, 0, TTL_S, 0, value.length + 1, value.length, ...value];
  const out = new Uint8Array([...packet.subarray(0, end), ...record]);
  const view = new DataView(out.buffer);
  // Response, authoritative, the asker's recursion bit kept.
  view.setUint16(2, 0x8400 | (view.getUint16(2) & 0x0100) | code);
  view.setUint16(6, text === undefined ? 0 : 1);
  view.setUint32(8, 0);
  return out;
}

/** The answer to one packet, or null for one that gets none. `domain` starts with a dot. */
export async function answer(packet: Uint8Array, domain: string, lookup: Lookup): Promise<Uint8Array | null> {
  const asked = question(packet);
  if (asked === null) return null;
  const { name, type, end } = asked;
  const handle = name.startsWith("_atproto.") ? name.slice("_atproto.".length) : "";
  const label = handle.endsWith(domain) ? handle.slice(0, -domain.length) : "";
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) return reply(packet, end, NXDOMAIN);
  if (type !== TXT) return reply(packet, end, NOERROR);
  try {
    const did = await lookup(handle);
    if (did === null) return reply(packet, end, NXDOMAIN);
    return DID.test(did) ? reply(packet, end, NOERROR, `did=${did}`) : reply(packet, end, SERVFAIL);
  } catch {
    return reply(packet, end, SERVFAIL);
  }
}

/** The PDS's own answer; null when it knows no such handle, and a throw when it could not say. */
export const pdsLookup =
  (pds: string): Lookup =>
  async (handle) => {
    const url = `${pds}/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(handle)}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(1_000), redirect: "error" });
    if (response.status === 400) return null;
    if (!response.ok) throw new Error("pds unavailable");
    return String(((await response.json()) as { did?: unknown }).did);
  };

if (import.meta.main) {
  const { HANDLE_DOMAIN: domain = "", PDS_URL: pds = "" } = process.env;
  if (!/^(\.[a-z0-9-]+)+$/.test(domain) || !URL.canParse(pds)) process.exit(78);
  const lookup = pdsLookup(pds);
  const socket = createSocket("udp4");
  socket.on("message", (packet, from) => {
    void answer(packet, domain, lookup).then((bytes) => bytes && socket.send(bytes, from.port, from.address));
  });
  socket.bind(5353, "0.0.0.0");
  Bun.serve({ port: 8080, fetch: () => new Response("ok") });
}
