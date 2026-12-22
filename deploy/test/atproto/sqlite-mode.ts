// Run by atproto.test.ts with Node inside the PDS container. SQLite's `synchronous` belongs to a connection, not to
// the file, so another connection cannot read it: this asks the running PDS through Node's inspector (opened by SIGUSR1,
// on the container's loopback). `watch` makes each connection note its mode as it closes, since the PDS opens an
// account's store for each request; `read` prints those and the connections still open, as [file, mode] pairs.
const WATCH = `{
  const { createRequire } = process.getBuiltinModule("module");
  const pds = process.getBuiltinModule("fs").realpathSync("/app/node_modules/@atproto/pds/dist/db/db.js");
  const Database = createRequire(pds)("better-sqlite3");
  const { close } = Database.prototype;
  globalThis.closedModes = [];
  Database.prototype.close = function () {
    if (this.open) closedModes.push([this.name, this.pragma("synchronous", { simple: true })]);
    return close.call(this);
  };
  globalThis.sqlitePrototype = Database.prototype;
  "watching";
}`;
const READ = `function () {
  const open = this.filter((db) => db.open).map((db) => [db.name, db.pragma("synchronous", { simple: true })]);
  return JSON.stringify(closedModes.concat(open));
}`;

type Remote = { value?: string; objectId?: string };
type Reply = {
  id: number;
  error?: { message: string };
  result: { result?: Remote; objects?: Remote; exceptionDetails?: { text: string } };
};

async function inspectorUrl(): Promise<string> {
  for (let tries = 0; tries < 50; tries++) {
    try {
      const targets = (await (await fetch("http://127.0.0.1:9229/json/list")).json()) as {
        webSocketDebuggerUrl: string;
      }[];
      if (targets[0]) return targets[0].webSocketDebuggerUrl;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("the inspector did not open");
}

const socket = new WebSocket(await inspectorUrl());
await new Promise((resolve, reject) => {
  socket.onopen = resolve;
  socket.onerror = reject;
});
const waiting = new Map<number, (reply: Reply) => void>();
socket.onmessage = ({ data }) => {
  const reply = JSON.parse(String(data)) as Reply;
  waiting.get(reply.id)?.(reply);
};
let id = 0;
async function call(method: string, params: object): Promise<Reply["result"]> {
  const { result, error } = await new Promise<Reply>((resolve) => {
    waiting.set(++id, resolve);
    socket.send(JSON.stringify({ id, method, params }));
  });
  if (error) throw new Error(error.message);
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
  return result;
}

async function read() {
  const prototype = await call("Runtime.evaluate", { expression: "sqlitePrototype" });
  const { objects } = await call("Runtime.queryObjects", { prototypeObjectId: prototype.result?.objectId });
  return call("Runtime.callFunctionOn", { objectId: objects?.objectId, functionDeclaration: READ });
}
const { result } = await (process.argv[2] === "watch" ? call("Runtime.evaluate", { expression: WATCH }) : read());
process.stdout.write(result?.value ?? "");
socket.close();
