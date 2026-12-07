// Runs inside the plugin's container: loads its backend and carries its calls to Core over stdin and stdout, one JSON
// object a line. The plugin can rewrite all of this; Core trusts none of it (index.ts).
const plugin = await import(process.argv[2]);
const pending = new Map();
let next = 0;
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const core = {
  call: (operation, input) =>
    new Promise((resolve) => {
      next += 1;
      pending.set(next, resolve);
      send({ type: "call", id: next, operation, input });
    }),
};
for await (const line of console) {
  const message = JSON.parse(line);
  if (message.type === "invoke") {
    Promise.resolve(plugin.default(message.input, core)).then(
      (value) => send({ type: "done", value }),
      (error) => send({ type: "failed", error: String(error?.message ?? error) }),
    );
  } else if (message.type === "result") {
    pending.get(message.id)?.(message.result);
    pending.delete(message.id);
  }
}
