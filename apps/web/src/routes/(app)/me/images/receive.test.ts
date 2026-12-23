// receive.ts: one upload per member and a few per process, claimed before the body is read; the file goes to backend
// as it came, under a deadline of its own; every refusal is a catalog code as plain text.
import { describe, expect, test, vi } from "vitest";
import { MAX_IN_FLIGHT } from "./limits.ts";
import { createInFlight, receivePicture } from "./receive.ts";

const DRAFT = { id: "0b9c4f9e-3a52-4d8e-9a7f-1c2d3e4f5a6b", width: 10, height: 10 };
const deadline = () => AbortSignal.timeout(5000);

function upload(file: Blob | string = new File([new Uint8Array([0xff, 0xd8, 0xff])], "a.jpg")) {
  const body = new FormData();
  body.append("picture", file);
  return new Request("https://unset.test/me/images", { method: "POST", body });
}

/** A request whose body stops after its first part, and what became of it: read at all, or cancelled. */
function unfinished() {
  const seen = { read: false, cancelled: false };
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (seen.read) return new Promise<void>(() => {});
        seen.read = true;
        controller.enqueue(new TextEncoder().encode('--b\r\ncontent-disposition: form-data; name="picture"'));
        return undefined;
      },
      cancel() {
        seen.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  const headers = { "content-type": "multipart/form-data; boundary=b" };
  const init = { method: "POST", headers, body, duplex: "half" };
  return { request: new Request("https://unset.test/me/images", init), seen };
}

describe("receiving a picture", () => {
  test("hands backend the file itself, under a deadline that starts after the body", async () => {
    const seen: { picture: Blob; deadline: AbortSignal }[] = [];
    const answer = await receivePicture({
      request: upload(),
      did: "did:plc:a",
      deadline: deadline(),
      inFlight: createInFlight(),
      upload: async (picture, signal) => {
        seen.push({ picture, deadline: signal });
        return { ok: true, draft: DRAFT };
      },
    });
    expect(answer.status).toBe(201);
    expect(await answer.json()).toEqual(DRAFT);
    expect(seen[0]?.picture).toBeInstanceOf(File);
    expect(new Uint8Array(await (seen[0]?.picture as Blob).arrayBuffer())).toEqual(new Uint8Array([0xff, 0xd8, 0xff]));
    expect(seen[0]?.deadline.aborted).toBe(false);
  });

  test("a member who leaves while backend works ends its call and gives the place back", async () => {
    const leaving = new AbortController();
    const inFlight = createInFlight();
    const started = Promise.withResolvers<AbortSignal>();
    const answer = receivePicture({
      request: new Request(upload(), { signal: leaving.signal }),
      did: "did:plc:a",
      deadline: deadline(),
      inFlight,
      upload: (_picture, signal) => {
        started.resolve(signal);
        return new Promise((done) =>
          signal.addEventListener("abort", () => done({ ok: false, code: "service.unavailable" })),
        );
      },
    });
    const signal = await started.promise;
    expect(signal.aborted).toBe(false);
    leaving.abort();
    expect((await answer).status).toBe(503);
    expect(inFlight).toEqual({ members: new Set(), size: 0 });
  });

  test("a second upload from the same member is busy, and its body is never read", async () => {
    const inFlight = createInFlight();
    let finish = (_: { ok: true; draft: typeof DRAFT }) => {};
    let started = () => {};
    const going = new Promise<void>((done) => (started = done));
    const first = receivePicture({
      request: upload(),
      did: "did:plc:a",
      deadline: deadline(),
      inFlight,
      upload: () =>
        new Promise((done) => {
          finish = done;
          started();
        }),
    });
    const second = unfinished();
    const answer = await receivePicture({
      request: second.request,
      did: "did:plc:a",
      deadline: deadline(),
      inFlight,
      upload: async () => ({ ok: true, draft: DRAFT }),
    });
    expect(answer.status).toBe(503);
    expect(await answer.text()).toBe("picture.busy\n");
    expect(second.seen.read).toBe(false);
    await going;
    finish({ ok: true, draft: DRAFT });
    expect((await first).status).toBe(201);
    // Once the first is done, the member may send again.
    expect(inFlight).toEqual({ members: new Set(), size: 0 });
  });

  test("past the process's few uploads, anyone else's is crowded out", async () => {
    const inFlight = createInFlight();
    for (let i = 0; i < MAX_IN_FLIGHT; i += 1) inFlight.members.add(`did:plc:${i}`);
    inFlight.size = MAX_IN_FLIGHT;
    const other = unfinished();
    const answer = await receivePicture({
      request: other.request,
      did: "did:plc:other",
      deadline: deadline(),
      inFlight,
      upload: async () => ({ ok: true, draft: DRAFT }),
    });
    expect(await answer.text()).toBe("picture.crowded\n");
    expect(other.seen.read).toBe(false);
  });

  test("bodies that never end are answered at the deadline, then cut off, and their places are free again", async () => {
    const inFlight = createInFlight();
    const slow = Array.from({ length: MAX_IN_FLIGHT }, unfinished);
    const receive = (request: Request, did: string, bodyReadMs?: number) =>
      receivePicture({
        request,
        did,
        deadline: deadline(),
        inFlight,
        ...(bodyReadMs === undefined ? {} : { bodyReadMs, cutAfterMs: 10 }),
        upload: async () => ({ ok: true, draft: DRAFT }),
      });
    const answers = await Promise.all(slow.map(({ request }, at) => receive(request, `did:plc:${at}`, 10)));
    for (const answer of answers) {
      expect(answer.status).toBe(503);
      expect(await answer.text()).toBe("http.deadline\n");
      expect(answer.headers.get("connection")).toBe("close");
    }
    // Until it is cut off, a body may still be arriving: the member and the place stay taken.
    expect(inFlight.size).toBe(MAX_IN_FLIGHT);
    const again = unfinished();
    expect(await (await receive(again.request, "did:plc:0")).text()).toBe("picture.busy\n");
    expect(again.seen.read).toBe(false);
    await vi.waitFor(() => expect(inFlight).toEqual({ members: new Set(), size: 0 }));
    expect(slow.every(({ seen }) => seen.cancelled)).toBe(true);
    expect((await receive(upload(), "did:plc:0")).status).toBe(201);
  });

  test("no picture, and backend's refusals, are plain-text catalog codes", async () => {
    const base = { did: "did:plc:a", deadline: deadline(), inFlight: createInFlight() };
    const none = await receivePicture({
      ...base,
      request: upload("text"),
      upload: async () => ({ ok: true, draft: DRAFT }),
    });
    expect([none.status, await none.text()]).toEqual([400, "http.bad_request\n"]);
    const refused = await receivePicture({
      ...base,
      request: upload(),
      upload: async () => ({ ok: false, code: "picture.animated" }),
    });
    expect([refused.status, await refused.text()]).toEqual([422, "picture.animated\n"]);
    expect(refused.headers.get("content-type")).toMatch(/^text\/plain/);
  });
});
