// The address policy: which host names and addresses an outbound request may dial. ipaddr.js reads addresses; which of
// them are allowed is decided here. Whatever is not understood is refused.
// Sources: the IANA IPv4 and IPv6 Special-Purpose Address Registries and the IPv6 Global Unicast assignments.
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";

/**
 * `private` is the address space our own internal services live on (Docker networks, unique-local IPv6), the only
 * space an internal request accepts besides `loopback`. `reserved` is dialled by no request: link-local (cloud
 * metadata), CGNAT (also metadata and VPN overlays) and every other special range.
 */
export type AddressClass = "public" | "private" | "loopback" | "reserved";

const RANGES: readonly (readonly [cidr: string, AddressClass])[] = [
  ["0.0.0.0/8", "reserved"], // "this network"
  ["10.0.0.0/8", "private"],
  ["100.64.0.0/10", "reserved"], // shared address space (CGNAT)
  ["127.0.0.0/8", "loopback"],
  ["169.254.0.0/16", "reserved"], // link-local, cloud metadata
  ["172.16.0.0/12", "private"],
  ["192.0.0.0/24", "reserved"], // IETF protocol assignments
  ["192.0.2.0/24", "reserved"], // TEST-NET-1
  ["192.88.99.0/24", "reserved"], // 6to4 relay anycast
  ["192.168.0.0/16", "private"],
  ["198.18.0.0/15", "reserved"], // benchmarking
  ["198.51.100.0/24", "reserved"], // TEST-NET-2
  ["203.0.113.0/24", "reserved"], // TEST-NET-3
  ["224.0.0.0/3", "reserved"], // multicast, future use and limited broadcast
  ["::1/128", "loopback"],
  ["fc00::/7", "private"], // unique local
  ["2001::/23", "reserved"], // IETF protocol assignments: Teredo, benchmarking, ORCHID
  ["2001:db8::/32", "reserved"], // documentation
  ["2002::/16", "reserved"], // 6to4: a relay, not the address, decides where it goes
  ["3fff::/20", "reserved"], // documentation (RFC 9637)
];
const PARSED_RANGES = RANGES.map(([cidr, cls]) => [ipaddr.parseCIDR(cidr), cls] as const);

/** The only IPv6 space assigned for global unicast; outside it, an address no range above names is reserved. */
const GLOBAL_UNICAST = ipaddr.parseCIDR("2000::/3");
/** The well-known NAT64 prefix (RFC 6052), how an IPv6-only network reaches a public IPv4 address. */
const NAT64 = ipaddr.parseCIDR("64:ff9b::/96");

type Address = ipaddr.IPv4 | ipaddr.IPv6;

const within = (address: Address, range: [Address, number]): boolean =>
  address.kind() === range[0].kind() && address.match(range);

function classOf(address: Address): AddressClass {
  if (address instanceof ipaddr.IPv6) {
    if (address.isIPv4MappedAddress()) return classOf(address.toIPv4Address());
    // Only a gateway delivers it, so an internal address inside is never "private" to us.
    if (within(address, NAT64)) {
      return classOf(new ipaddr.IPv4(address.toByteArray().slice(12))) === "public" ? "public" : "reserved";
    }
  }
  const special = PARSED_RANGES.find(([range]) => within(address, range))?.[1];
  if (special !== undefined) return special;
  return address.kind() === "ipv4" || within(address, GLOBAL_UNICAST) ? "public" : "reserved";
}

/**
 * The class of a plain IP literal, or null for any other text. `isIP` decides what a literal is, since ipaddr.js also
 * takes octal, hexadecimal and short IPv4 forms. A zone id is refused. IPv6 is read as the URL parser writes it, since
 * that is what a request dials: ipaddr.js 2.5.0 takes the dotted `::10.0.0.1` for `::ffff:10.0.0.1`, and an address
 * the parser cannot read would leave the name in the URL, to be resolved again.
 */
export function classifyAddress(text: string): AddressClass | null {
  const version = isIP(text);
  if (version === 4) return classOf(ipaddr.IPv4.parse(text));
  if (version !== 6 || text.includes("%")) return null;
  const url = URL.parse(`http://[${text}]/`);
  return url === null ? null : classOf(ipaddr.IPv6.parse(url.hostname.slice(1, -1)));
}

/** Whether a request may dial an address of this class: a public one or an internal one, never both. */
export const mayDial = (cls: AddressClass, allow: "public" | "private"): boolean =>
  allow === "public" ? cls === "public" : cls === "private" || cls === "loopback";

/** A host in one spelling: lowercase, without URL brackets or the root dot. `address` is null for a DNS name. */
export type Host = { readonly name: string; readonly address: AddressClass | null };

/** Not printable ASCII, or a code point the URL standard forbids in a domain. */
const FORBIDDEN = /[^\x21-\x7e]|[#%/:<>?@[\\\]^|]/;
/** A last label the URL standard reads as an IPv4 number, so the name is a malformed address and not a DNS name. */
const NUMERIC = /^(?:\d+|0x[\da-f]*)$/;
const MAX_NAME = 253;
const MAX_LABEL = 63;

/**
 * A URL's `hostname`, or a bare host, or null when it is malformed: an empty label (so more than one trailing dot), a
 * name or label longer than DNS allows, a zone id, a stray bracket, an address in a form other than the plain one.
 */
export function parseHost(raw: string): Host | null {
  const literal = /^\[([^\]]*:[^\]]*)\]$/.exec(raw)?.[1] ?? raw;
  const address = classifyAddress(literal);
  if (address !== null) return { name: literal.toLowerCase(), address };
  if (raw.length > MAX_NAME + 1 || FORBIDDEN.test(raw)) return null;
  const name = raw.toLowerCase().replace(/\.$/, "");
  const labels = name.split(".");
  if (name.length > MAX_NAME || labels.some((label) => label === "" || label.length > MAX_LABEL)) return null;
  if (NUMERIC.test(labels.at(-1) ?? "")) return null;
  return { name, address: null };
}

/** Special-use and private-use zones (RFC 6761, 6762, 7686, 8375, 9476): none holds a public service we call. */
const INTERNAL_ZONES = ["internal", "local", "localhost", "home.arpa", "onion", "alt", "invalid", "lan"];

/** A DNS name that only means something inside a private network: a single label or a name in an internal zone. */
export const isInternalName = (name: string): boolean =>
  !name.includes(".") || INTERNAL_ZONES.some((zone) => name === zone || name.endsWith(`.${zone}`));

/** Whether a URL's `hostname` can name a public host. No answer is looked up, so whoever dials it still vets those. */
export function isPublicHost(hostname: string): boolean {
  const host = parseHost(hostname);
  if (host === null) return false;
  return host.address === null ? !isInternalName(host.name) : mayDial(host.address, "public");
}
