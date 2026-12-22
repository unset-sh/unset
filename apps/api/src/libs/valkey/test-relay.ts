// A TCP relay in front of a real Valkey that a test cuts, mutes and restores.
import { connect, createServer, type AddressInfo, type Server, type Socket } from "node:net";

/**
 * `open` passes everything on, first what was held; `mute` accepts and holds what it is sent, as a stalled network
 * does; `deaf` passes requests on and drops the answers; `late` passes requests on and holds the answers.
 */
type Mode = "open" | "mute" | "deaf" | "late";

/** A Valkey the test can take away: `down` and `up` keep the port, `mode` stalls it. Close each with `down`. */
export class Relay {
  readonly #target: URL;
  #mode: Mode = "open";
  #held: (() => void)[] = [];
  #server: Server | undefined;
  #port = 0;
  readonly #sockets = new Set<Socket>();
  /** Connections accepted so far. */
  connections = 0;
  /** Sent before the next answer, once: every later answer on that connection then goes to the wrong command. */
  planted = "";
  /** A command this Valkey does not know, as one from before it was added: its name is changed on the way there. */
  lacks: string | undefined;
  /** Everything clients sent, so a test can count a command. */
  sent = "";

  constructor(url: string) {
    this.#target = new URL(url);
  }

  set mode(mode: Mode) {
    this.#mode = mode;
    if (mode === "open") for (const pass of this.#held.splice(0)) pass();
  }

  get url() {
    return `redis://127.0.0.1:${this.#port}`;
  }

  async up(): Promise<void> {
    const server = createServer((client) => {
      this.connections += 1;
      const valkey = connect(Number(this.#target.port || 6379), this.#target.hostname);
      for (const [socket, other] of [
        [client, valkey],
        [valkey, client],
      ] as const) {
        this.#sockets.add(socket);
        socket.on("error", () => other.destroy());
        socket.on("close", () => {
          this.#sockets.delete(socket);
          other.destroy();
        });
      }
      client.on("data", (bytes) => {
        const text = bytes.toString("latin1");
        this.sent += text;
        const known = this.lacks === undefined ? text : text.replaceAll(this.lacks, "X".repeat(this.lacks.length));
        const pass = () => !valkey.destroyed && valkey.write(known, "latin1");
        if (this.#mode === "mute") this.#held.push(pass);
        else pass();
      });
      valkey.on("data", (bytes: Buffer) => {
        if (this.#mode === "deaf") return;
        const planted = this.planted;
        this.planted = "";
        const pass = () => !client.destroyed && client.write(Buffer.concat([Buffer.from(planted), bytes]));
        if (this.#mode === "late") this.#held.push(pass);
        else pass();
      });
    });
    await new Promise<void>((done) => server.listen(this.#port, "127.0.0.1", done));
    this.#port = (server.address() as AddressInfo).port;
    this.#server = server;
  }

  async down(): Promise<void> {
    const closed = new Promise<void>((done) =>
      this.#server === undefined ? done() : this.#server.close(() => done()),
    );
    this.#server = undefined;
    this.cut();
    await closed;
  }

  /** Ends every connection; new ones are taken at once. */
  cut(): void {
    for (const socket of this.#sockets) socket.destroy();
  }
}
