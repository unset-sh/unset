/** The operations below that were called, for a test that expects none although the caller may have caught the error. */
export const unusedCalls: string[] = [];

// A port operation that fails the test if it is called.
export const unused = (name: string) => () => {
  unusedCalls.push(name);
  throw new Error(`test called ${name}, which it did not provide`);
};
