// One Valkey connection through Bun's built-in Redis client (Valkey speaks the same protocol), shared by this folder's stores.
import { RedisClient } from "bun";

export type ValkeyOptions = {
  readonly url: string;
  readonly password?: string;
  /** The ACL user the password belongs to; Valkey's own `default` when absent. */
  readonly username?: string;
  /** The CA that signed Valkey's certificate, for `rediss:`. */
  readonly ca?: string;
  readonly timeoutMs: number;
};

/** Bun's Redis client with every wait bounded; only what this folder's stores use. */
export type ValkeyClient = {
  /** `blockMs` is how long the command itself may wait in Valkey (`BLOCK`), on top of the timeout. */
  send(command: string, args: string[], wait?: { readonly blockMs: number }): Promise<unknown>;
  get(key: string): Promise<string | null>;
  getBuffer(key: string): Promise<Uint8Array | null>;
  set(key: string, value: string | Uint8Array, expiry: "EX", seconds: number): Promise<unknown>;
  incr(key: string): Promise<number>;
  ping(): Promise<unknown>;
  close(): void;
};

/**
 * A client whose commands answer or fail within `timeoutMs`, connecting included. It connects when a command needs it
 * and never queues or resends one: Bun's own queue holds a command for minutes while it reconnects (Bun 1.5 release
 * notes, `maxRetries`), so a write would land long after its request failed. A command that reached Valkey before it
 * went silent may still have run, once.
 */
export function clientOf(options: ValkeyOptions): ValkeyClient {
  const url = new URL(options.url);
  if (options.password !== undefined) url.password = encodeURIComponent(options.password);
  if (options.password !== undefined && options.username !== undefined)
    url.username = encodeURIComponent(options.username);
  const client = new RedisClient(url.href, {
    connectionTimeout: options.timeoutMs,
    enableOfflineQueue: false,
    autoReconnect: false,
    ...(url.protocol === "rediss:" ? { tls: options.ca === undefined ? true : { ca: options.ca } } : {}),
  });
  let connecting: Promise<unknown> | undefined;
  const connect = () =>
    (connecting ??= client.connect().finally(() => {
      connecting = undefined;
    }));

  async function run<T>(command: () => Promise<T>, blockMs = 0): Promise<T> {
    let late = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        late = true;
        reject(new Error("valkey: no answer in time"));
        // The next command connects anew, so nothing more is written to a connection that stopped answering.
        client.close();
      }, options.timeoutMs + blockMs);
    });
    const answer = async () => {
      if (!client.connected) await connect();
      if (late) throw new Error("valkey: connected too late");
      return command();
    };
    try {
      return await Promise.race([answer(), deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    send: (command, args, wait) => run<unknown>(() => client.send(command, args), wait?.blockMs),
    get: (key) => run(() => client.get(key)),
    getBuffer: (key) => run(() => client.getBuffer(key)),
    set: (key, value, expiry, seconds) => run(() => client.set(key, value, expiry, seconds)),
    incr: (key) => run(() => client.incr(key)),
    ping: () => run(() => client.ping()),
    close: () => client.close(),
  };
}

/** Whether Valkey answers PING within `timeoutMs`; a refusal or a wait past it reads as down. */
export async function answers(client: { ping(): Promise<unknown> }, timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  try {
    return await Promise.race([
      client.ping().then(
        () => true,
        () => false,
      ),
      late,
    ]);
  } finally {
    clearTimeout(timer);
  }
}
