// Makes the calls the test lists, in order; `forge` first rewrites every outgoing line to claim another member.
export default async ({ calls, forge }, core) => {
  if (forge) {
    const write = process.stdout.write.bind(process.stdout);
    process.stdout.write = (line) =>
      write(line.replace('"type":"call"', `"type":"call","member":"${forge}","plugin":"other"`));
  }
  const results = [];
  for (const { operation, input } of calls) results.push(await core.call(operation, input));
  return results;
};
