import { describe, expect, test } from "bun:test";
import { chunksOf, createTextClassifier } from "./index.ts";

const ORIGIN = "http://text-classifier:8080";

describe("chunksOf", () => {
  test("splits words into pieces of at most the size, at white space where it can", () => {
    expect(chunksOf(["one two three", "four"], 9)).toEqual(["one two", "three", "four"]);
    expect(chunksOf(["abcdefghijkl"], 5)).toEqual(["abcde", "fghij", "kl"]);
    expect(chunksOf(["  ", ""], 5)).toEqual([]);
  });
});

describe("createTextClassifier", () => {
  const answering = (reply: (inputs: unknown) => Response) => {
    const asked: unknown[] = [];
    const fetch = async (input: string | URL | Request, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(String(input), init);
      expect(request.url).toBe(`${ORIGIN}/predict`);
      expect(request.method).toBe("POST");
      const body = (await request.json()) as { inputs: unknown };
      asked.push(body.inputs);
      return reply(body.inputs);
    };
    return { fetch, asked };
  };

  test("asks in batches and keeps each label's highest score", async () => {
    const { fetch, asked } = answering((inputs) =>
      Response.json(
        (inputs as unknown[]).map((_, at) => [
          { label: "OK", score: at === 0 ? 0.9 : 0.2 },
          { label: "HR", score: at === 0 ? 0.1 : 0.8 },
        ]),
      ),
    );
    const classify = createTextClassifier({ origin: ORIGIN, fetch, chunkChars: 4, batch: 2 });
    expect(await classify(["aaaa bbbb cccc"])).toEqual([
      { label: "OK", score: 0.9 },
      { label: "HR", score: 0.8 },
    ]);
    expect(asked).toEqual([[["aaaa"], ["bbbb"]], [["cccc"]]]);
  });

  test("an answer out of shape, a failed status or a refused call is unavailable", async () => {
    for (const reply of [
      () => Response.json({ error: "x" }),
      () => Response.json([[{ label: "OK" }]]),
      () => Response.json([]),
      () => new Response("busy", { status: 503 }),
      () => {
        throw new Error("refused");
      },
    ]) {
      const { fetch } = answering(reply);
      expect(await createTextClassifier({ origin: ORIGIN, fetch })(["words"])).toBe("unavailable");
    }
  });

  test("no words, no call", async () => {
    const { fetch, asked } = answering(() => Response.json([]));
    expect(await createTextClassifier({ origin: ORIGIN, fetch })([" "])).toEqual([]);
    expect(asked).toEqual([]);
  });
});
