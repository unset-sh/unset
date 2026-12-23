// A port operation that fails the test if it is called.
export const unused = (name: string) => () => {
  throw new Error(`test called ${name}, which it did not provide`);
};
