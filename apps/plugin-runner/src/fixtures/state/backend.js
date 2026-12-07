// Keeps every input it has seen in module state and answers the list, to show whether runs share an isolate.
const seen = [];
export default (input) => {
  seen.push(input);
  return seen;
};
