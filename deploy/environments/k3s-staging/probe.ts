// One question to one address, answered in a word (network-test.sh, exposure-test.sh; runs in Bun and in Node).
//   probe.ts <tcp|dns> <host> <port>
// open: it answered. refused: it, or a network rule, turned the connection away. silent: nothing came back in any try.
// Anything else is the error's code, and says nothing about the rules. `dns` asks over UDP and wants an answer.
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

let word = "silent";
for (let tried = 0; tried < TRIES && word === "silent"; tried++) word = await (kind === "dns" ? dns() : tcp());
process.stdout.write(`${word}\n`);
process.exit(0);
