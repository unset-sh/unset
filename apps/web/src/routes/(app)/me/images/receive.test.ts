// receive.ts: one upload per member and a few per process, claimed before the body is read; the file goes to backend
// as it came, under a deadline of its own; every refusal is a catalog code as plain text.
import { describe, expect, test } from "vitest";
import { MAX_IN_FLIGHT } from "./limits.ts";
import { createInFlight, receivePicture } from "./receive.ts";

const DRAFT = { id: "0b9c4f9e-3a52-4d8e-9a7f-1c2d3e4f5a6b", width: 10, height: 10 };
const deadline = () => AbortSignal.timeout(5000);

function upload(file: Blob | string = new File([new Uint8Array([0xff, 0xd8, 0xff])], "a.jpg")) {
  const body = new FormData();
  body.append("picture", file);
  return new Request("https://unset.test/me/images", { method: "POST", body });
}

/** A request whose body is never read without the test knowing. */
function watched() {
  const request = upload();
  let read = false;
  const formData = request.formData.bind(request);
  request.formData = () => {
    read = true;
    return formData();
  };
  return { request, read: () => read };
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
    const second = watched();
    const answer = await receivePicture({
      request: second.request,
      did: "did:plc:a",
      deadline: deadline(),
      inFlight,
      upload: async () => ({ ok: true, draft: DRAFT }),
    });
    expect(answer.status).toBe(503);
    expect(await answer.text()).toBe("picture.busy\n");
    expect(second.read()).toBe(false);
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
    const other = watched();
    const answer = await receivePicture({
      request: other.request,
      did: "did:plc:other",
      deadline: deadline(),
      inFlight,
      upload: async () => ({ ok: true, draft: DRAFT }),
    });
    expect(await answer.text()).toBe("picture.crowded\n");
    expect(other.read()).toBe(false);
  });

  test("a body past its budget is the deadline, and its claim holds until the read settles", async () => {
    const inFlight = createInFlight();
    const request = upload();
    let settle = () => {};
    request.formData = () => new Promise((_, fail) => (settle = () => fail(new TypeError("connection closed"))));
    const answer = await receivePicture({
      request,
      did: "did:plc:a",
      deadline: deadline(),
      inFlight,
      bodyReadMs: 10,
      upload: async () => ({ ok: true, draft: DRAFT }),
    });
    expect(answer.status).toBe(503);
    expect(await answer.text()).toBe("http.deadline\n");
    expect(answer.headers.get("connection")).toBe("close");
    // The body may still be arriving: the member and the place stay taken.
    expect(inFlight).toEqual({ members: new Set(["did:plc:a"]), size: 1 });
    const again = watched();
    const busy = await receivePicture({
      request: again.request,
      did: "did:plc:a",
      deadline: deadline(),
      inFlight,
      upload: async () => ({ ok: true, draft: DRAFT }),
    });
    expect(await busy.text()).toBe("picture.busy\n");
    expect(again.read()).toBe(false);
    settle();
    await new Promise((done) => setTimeout(done, 0));
    expect(inFlight).toEqual({ members: new Set(), size: 0 });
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
