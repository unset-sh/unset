// The official client reads a whole answer into the data model, and refuses all of it for one record outside that model
// (lex-json 0.2.1 deep-transform.js: a `__proto__` key, a key or a list past its limits). A record is anybody's data,
// and a page of a listing must not be lost for one of them: here the client parses only what surrounds the records, and
// they are read as the JSON the server sent.
import { cutBelow } from "../../utils/json-depth.ts";

export type Json = Record<string, unknown>;

/** How deep the records of an answer lie: beside its own fields, or in the entries of its list. */
export const RECORD = 1;
export const LISTED = 3;

/** Keeps what the last answer said and passes on its outer `levels`. A refusal, or what is not JSON, is the client's. */
export function asSent(levels: typeof RECORD | typeof LISTED) {
  let json: Json | undefined;
  return {
    async keep(response: Response): Promise<Response> {
      json = undefined;
      if (!response.ok) return response;
      const text = await response.text();
      const { status, statusText, headers } = response;
      const passOn = (body: string) => new Response(body, { status, statusText, headers });
      try {
        json = JSON.parse(text) as Json;
      } catch {
        return passOn(text);
      }
      return passOn(cutBelow(text, levels));
    },
    /** The answer once the client has accepted it. */
    answer(): Json {
      if (json === undefined || json === null) throw new Error("The answer holds no JSON");
      return json;
    },
  };
}
