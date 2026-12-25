import { describe, expect, test } from "bun:test";
import { chunksOf, createTextClassifier } from "./index.ts";

const ORIGIN = "http://text-classifier:8080";

describe("chunksOf", () => {
  test("splits words into pieces of at most the size, at white space where it can", () => {
    expect(chunksOf(["one two three", "four"], 9)).toEqual(["one two", "three", "four"]);
    expect(chunksOf(["abcdefghijkl"], 5)).toEqual(["abcde", "fghij", "kl"]);
    expect(chunksOf(["  ", ""], 5)).toEqual([]);
  });

  test("never cuts an emoji in half, and loses nothing of the text", () => {
    for (const text of ["abc😀def", "😀😀😀😀", "a😀😀b😀"])
      for (const size of [2, 3, 4, 5]) {
        const pieces = chunksOf([text], size);
        expect(pieces.join("")).toBe(text);
        for (const piece of pieces) {
          expect(piece.isWellFormed()).toBe(true);
          expect(piece.length).toBeLessThanOrEqual(size);
        }
      }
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
      () => Response.json([[]]),
      () => Response.json([null]),
      () => Response.json([[null]]),
      () => Response.json([[{ label: "", score: 0.5 }]]),
      () => Response.json([[{ label: "OK", score: "0.5" }]]),
      () => Response.json([[{ label: "OK", score: 1.5 }]]),
      () => Response.json([[{ label: "OK", score: -0.1 }]]),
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

  test("one batch without a whole answer leaves the text unanswered, whatever the others said", async () => {
    const row = [{ label: "HR", score: 0.9 }];
    for (const broken of [[row, []], [row], [row, [{ label: "HR" }]]]) {
      const replies = [[row, row], broken];
      const { fetch, asked } = answering(() => Response.json(replies[asked.length - 1]));
      const classify = createTextClassifier({ origin: ORIGIN, fetch, chunkChars: 4, batch: 2 });
      expect(await classify(["aaaa bbbb cccc dddd"])).toBe("unavailable");
    }
  });

  test("all batches share one deadline", async () => {
    let asked = 0;
    const slow = async (_: string | URL | Request, init?: RequestInit) => {
      asked += 1;
      await Promise.race([
        Bun.sleep(60),
        new Promise((_resolve, reject) =>
          init?.signal?.addEventListener("abort", () => reject(new Error("late")), { once: true }),
        ),
      ]);
      return Response.json([[{ label: "OK", score: 0.9 }]]);
    };
    const classify = createTextClassifier({ origin: ORIGIN, fetch: slow, chunkChars: 4, batch: 1, withinMs: 150 });
    expect(await classify([Array.from({ length: 20 }, () => "aaaa").join(" ")])).toBe("unavailable");
    expect(asked).toBeLessThan(5);
  });

  test("refuses sizes that would send nothing or never end", () => {
    const { fetch } = answering(() => Response.json([]));
    for (const sizes of [{ chunkChars: 0 }, { chunkChars: 1 }, { chunkChars: 2.5 }, { batch: 0 }, { batch: -1 }])
      expect(() => createTextClassifier({ origin: ORIGIN, fetch, ...sizes })).toThrow(RangeError);
  });
});
