// Logs a line, then throws: what a developer needs to see while writing a plugin.
export default () => {
  console.log("noisy: about to fail");
  throw new Error("noisy: broke on purpose");
};
