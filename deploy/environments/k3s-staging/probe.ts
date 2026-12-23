// One question to one address, answered in a word (network-test.sh, exposure-test.sh; runs in Bun and in Node).
//   probe.ts <tcp|dns|ping> <host> <port>
// open: it answered. refused: it, or a network rule, turned the connection away. silent: nothing came back in any try.
// Anything else is the error's code, and says nothing about the rules. `dns` asks over UDP and wants an answer.
// `ping` takes an IPv4 address and any port, and works in Bun on Linux alone; refused means the pod gets no ping socket.
import { createSocket } from "node:dgram";
import { connect } from "node:net";

const [kind = "", host = "", port = ""] = process.argv.slice(-3);
// A node answers a refused packet only about once a second, so a single silence proves nothing.
const TRIES = 5;
const WAIT_MS = 1_300;
const wordFor = (error: Error) => {
  const code = (error as NodeJS.ErrnoException).code ?? "error";
  return code === "ECONNREFUSED" ? "refused" : code;
};

const tcp = () =>
  new Promise<string>((resolve) => {
    const socket = connect({ host, port: Number(port) });
    const end = (word: string) => {
      socket.destroy();
      resolve(word);
    };
    socket.on("connect", () => end("open")).on("error", (error) => end(wordFor(error)));
    setTimeout(() => end("silent"), WAIT_MS);
  });

/** Asks for the address of `kubernetes.default.svc.cluster.local`. */
const dns = () =>
  new Promise<string>((resolve) => {
    const name = "kubernetes.default.svc.cluster.local"
      .split(".")
      .flatMap((each) => [each.length, ...Buffer.from(each)]);
    const question = Buffer.from([0x12, 0x34, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, ...name, 0, 0, 1, 0, 1]);
    const socket = createSocket("udp4");
    let ended = false;
    const end = (word: string) => {
      if (ended) return;
      ended = true;
      socket.close();
      resolve(word);
    };
    socket.on("message", () => end("open")).on("error", (error) => end(wordFor(error)));
    socket.connect(Number(port), host, () => {
      socket.send(question);
      // The refusal of one packet is reported when the next is sent.
      setTimeout(() => {
        if (!ended) socket.send(question);
      }, WAIT_MS / 2);
    });
    setTimeout(() => end("silent"), WAIT_MS);
  });

/** One echo request over a ping socket, which needs no right but the group range `net.ipv4.ping_group_range`. */
const ping = async () => {
  const { dlopen, FFIType } = await import("bun:ffi");
  const { i32, i64, ptr, u32, u64 } = FFIType;
  const { socket, sendto, recv } = dlopen("libc.so.6", {
    socket: { args: [i32, i32, i32], returns: i32 },
    sendto: { args: [i32, ptr, u64, i32, ptr, u32], returns: i64 },
    recv: { args: [i32, ptr, u64, i32], returns: i64 },
  }).symbols;
  const [AF_INET, SOCK_DGRAM, IPPROTO_ICMP, MSG_DONTWAIT, ECHO_REQUEST] = [2, 2, 1, 0x40, 8];
  const from = socket(AF_INET, SOCK_DGRAM, IPPROTO_ICMP);
  if (from < 0) return "refused";
  const to = new Uint8Array(16);
  to.set([AF_INET, 0, 0, 0, ...host.split(".").map(Number)]);
  const request = new Uint8Array(8);
  request[0] = ECHO_REQUEST;
  if (sendto(from, request, BigInt(request.length), 0, to, to.length) < 0n) return "refused";
  const answer = new Uint8Array(64);
  for (let waited = 0; waited < WAIT_MS; waited += 50) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    if (recv(from, answer, BigInt(answer.length), MSG_DONTWAIT) > 0n) return "open";
  }
  return "silent";
};

const ask = kind === "dns" ? dns : kind === "ping" ? ping : tcp;
let word = "silent";
for (let tried = 0; tried < TRIES && word === "silent"; tried++) word = await ask();
process.stdout.write(`${word}\n`);
process.exit(0);
