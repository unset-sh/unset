// Holds an XRPC method's answer to its output in lexicons/, through the generated schemas in @unset-sh/lexicons, so
// a test fails when what the API answers drifts from what a caller reads it by.
import { sh } from "@unset-sh/lexicons";

type OutputSchema = { safeParse(value: unknown): { success: true } | (Error & { success: false }) };
type Method = { $nsid: string; $output: { schema?: OutputSchema } };

function method(nsid: string): Method {
  const [root, ...path] = nsid.split(".");
  let node: unknown = root === "sh" ? sh : undefined;
  for (const part of path) node = typeof node === "object" && node !== null ? Reflect.get(node, part) : undefined;
  if (typeof node !== "object" || node === null || !("$output" in node) || Reflect.get(node, "$nsid") !== nsid) {
    throw new Error(`${nsid} is not an XRPC method in lexicons/`);
  }
  return node as Method;
}

/** The body, when it is what `nsid`'s output lexicon allows; a method with no output answers no body. */
export function xrpcOutput(nsid: string, body: unknown): unknown {
  const schema = method(nsid).$output.schema;
  if (schema === undefined) {
    if (body !== undefined) throw new Error(`${nsid} has no output, but answered ${JSON.stringify(body)}`);
    return body;
  }
  const result = schema.safeParse(body);
  if (!result.success) throw new Error(`${nsid} answered outside its output lexicon: ${result.message}`);
  return body;
}

type Answer = { ok: true; value: unknown } | { ok: false };

/** `call`, with every successful answer held to its method's output lexicon. */
export function lexiconCheckedCall<A extends Answer>(
  call: (operation: unknown, input: unknown, late?: AbortSignal) => Promise<A>,
): (operation: unknown, input: unknown, late?: AbortSignal) => Promise<A> {
  return async (operation, input, late) => {
    const answer = await call(operation, input, late);
    if (answer.ok) xrpcOutput(String(operation), answer.value);
    return answer;
  };
}
