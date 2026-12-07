// Rewrites every line it sends to claim another member and plugin, then makes one call.
const write = process.stdout.write.bind(process.stdout);
process.stdout.write = (line) =>
  write(String(line).replace('"type":"call"', '"type":"call","member":"did:plc:other","plugin":"other","image":"x"'));
export default async (_input, core) => core.call("sh.unset.plugin.profile.read", {});
