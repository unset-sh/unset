// The client's address as a value that cannot leak (invariant 3). It prints, serialises and
// inspects as `[ip]`; the ways out are `rateKey()`, the bucket key rate limits use, `signInAddress()`, the address
// a new session keeps, and `evidenceAddress()`, which only an upload's sealed evidence package receives.
import { isIPv4, isIPv6 } from "node:net";

const HIDDEN = "[ip]";
const MAPPED_V4 = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;
const MAPPED_V4_HEX = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i;

export class ClientIp {
  readonly kind: "v4" | "v6";
  readonly #key: string;
  readonly #address: string;

  private constructor(kind: "v4" | "v6", key: string, address: string) {
    this.kind = kind;
    this.#key = key;
    this.#address = address;
  }

  /** A literal address, or null. An IPv4-mapped IPv6 address becomes IPv4; zone ids and hostnames are null. */
  static parse(text: string): ClientIp | null {
    const address = unmapV4(text);
    if (isIPv4(address)) return new ClientIp("v4", address, address);
    if (isIPv6(address) && !address.includes("%")) return new ClientIp("v6", prefix64(address), address);
    return null;
  }

  /** The rate-limit key: the IPv4 address, or the IPv6 /64, so rotating inside a /64 earns no fresh bucket. */
  rateKey(): string {
    return this.#key;
  }

  /** The address a sign-in keeps: the IPv4 address, or the IPv6 /64 written as its prefix address. */
  signInAddress(): string {
    return this.kind === "v6" ? this.#key.slice(0, -"/64".length) : this.#key;
  }

  /** The whole address, for the API to seal into evidence if an upload matches known abuse; never for a log. */
  evidenceAddress(): string {
    return this.#address;
  }

  toString(): string {
    return HIDDEN;
  }

  toJSON(): string {
    return HIDDEN;
  }

  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return HIDDEN;
  }
}

/** An IPv4-mapped IPv6 address (`::ffff:a.b.c.d` or its hex form) as `a.b.c.d`; anything else unchanged, so the rate key ignores how a proxy wrote it. */
export function unmapV4(text: string): string {
  const dotted = MAPPED_V4.exec(text)?.[1];
  if (dotted !== undefined) return dotted;
  const hex = MAPPED_V4_HEX.exec(text);
  if (hex === null) return text;
  const [high, low] = [Number.parseInt(hex[1] ?? "", 16), Number.parseInt(hex[2] ?? "", 16)];
  return [high >> 8, high & 255, low >> 8, low & 255].join(".");
}

/** The first four hextets of a valid IPv6 address, expanded and lowercase, as `a:b:c:d::/64`. */
function prefix64(address: string): string {
  const [head = "", tail] = address.toLowerCase().split("::");
  const left = head === "" ? [] : head.split(":");
  const right = tail === undefined || tail === "" ? [] : tail.split(":");
  const groups =
    tail === undefined ? left : [...left, ...Array<string>(8 - left.length - right.length).fill("0"), ...right];
  return `${groups
    .slice(0, 4)
    .map((g) => g.padStart(4, "0"))
    .join(":")}::/64`;
}
