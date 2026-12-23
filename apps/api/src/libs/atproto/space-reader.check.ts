// What reading a space through the official client (@atproto/lex-space) must keep to, against a real PDS: whom the host
// admits is asked for each request, a record is the one its writer's host vouches for, a listing is whole or an error,
// and every request the client makes, those it sends again included, goes through unset's fetch and its deadline.
// A listener between the reader and the PDS sees each request and can change an answer. Run as spaces.check.ts is.
import { expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { identity, newAccount as newTestAccount, PDS, pdsCall } from "./accounts.check.ts";
import { createAudiencePages } from "./audience-pages.ts";
import { createForeignSpaceWrites, createMemberLists } from "./pds/space-repo.ts";
import { createSpaceReader, onePerCall } from "./space-reader.ts";

const NOTE = "sh.unset.test.note";
const FRIENDS = "sh.unset.space.friends";
const INBOX = "sh.unset.space.inbox";
const newAccount = async (): Promise<Did> => (await newTestAccount()).did;
const lists = createMemberLists(pdsCall, { warn: () => undefined });
const foreign = createForeignSpaceWrites(pdsCall);
const note = (text: string) => ({ $type: NOTE, text, createdAt: "2026-12-22T12:00:00.000Z" });

type Between = (request: Request, send: () => Promise<Response>) => Promise<Response>;

/** A network with `between` in the way, and the method and host of each request it carried. */
function network(between: Between = (_request, send) => send()) {
  const seen: { readonly method: string; readonly origin: string; readonly signal: boolean }[] = [];
  const options = {
    pdsCall,
    identity,
    fetch: async (input: string | URL | Request, init?: RequestInit) => {
      const request = input instanceof Request ? new Request(input, init) : new Request(String(input), init);
      const url = new URL(request.url);
      const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
      seen.push({ method: url.pathname.split(".").at(-1) ?? "", origin: url.origin, signal: signal !== undefined });
      return between(request, () => fetch(request));
    },
  };
  return { options, seen, asked: (method: string) => seen.filter((each) => each.method === method).length };
}

/** An owner whose friends' space holds one note, and a friend on its list. */
async function friends() {
  const [owner, friend] = [await newAccount(), await newAccount()];
  const made = await lists.ensure(owner, FRIENDS);
  if (!made.ok) throw new Error("no space");
  expect((await foreign.put(owner, made.value, NOTE, "a", note("for friends"))).ok).toBe(true);
  expect((await lists.add(owner, FRIENDS, [friend])).ok).toBe(true);
  return { owner, friend, space: made.value, unfriend: () => lists.remove(owner, FRIENDS, [friend]) };
}

/** `response` with its JSON changed and its headers, the MAC among them, as they were. */
async function changed(response: Response, change: (body: Record<string, unknown>) => object): Promise<Response> {
  const body = change((await response.json()) as Record<string, unknown>);
  return new Response(JSON.stringify(body), { status: response.status, headers: response.headers });
}

test("someone taken off the list is refused on their next request, while a credential from before still opens the space", async () => {
  const { owner, friend, space, unfriend } = await friends();
  const { options } = network();
  const [before, eachRequest] = [createSpaceReader(options), onePerCall(options)];
  const pages = createAudiencePages(() => createSpaceReader(options));
  for (const reader of [before, eachRequest])
    expect((await reader.read(friend, space, owner, NOTE, "a")).ok).toBe(true);
  expect(await pages.read(friend, owner, "friends", () => true)).not.toEqual({ ok: false, reason: "forbidden" });

  expect((await unfriend()).ok).toBe(true);
  // The control: the host does not look at its list again for a credential it gave, so one kept would still read.
  expect((await before.read(friend, space, owner, NOTE, "a")).ok).toBe(true);
  expect(await eachRequest.read(friend, space, owner, NOTE, "a")).toEqual({ ok: false, reason: "forbidden" });
  expect(await eachRequest.list(friend, space, owner, NOTE)).toEqual({ ok: false, reason: "forbidden" });
  expect(await pages.read(friend, owner, "friends", () => true)).toEqual({ ok: false, reason: "forbidden" });
}, 60_000);

test("one reader asks once for a viewer and a space, and never lends one viewer's credential to another", async () => {
  const { owner, friend, space } = await friends();
  const stranger = await newAccount();
  const { options, asked } = network();
  const reader = createSpaceReader(options);
  const reads = () => Promise.all([1, 2, 3].map(() => reader.read(friend, space, owner, NOTE, "a")));
  expect((await reads()).every(({ ok }) => ok)).toBe(true);
  expect((await reads()).every(({ ok }) => ok)).toBe(true);
  expect(asked("authorizeSpaceSync")).toBe(1);
  expect(await reader.read(stranger, space, owner, NOTE, "a")).toEqual({ ok: false, reason: "forbidden" });
  expect(asked("authorizeSpaceSync")).toBe(2);
}, 60_000);

test("a record that is not the one its writer's host vouches for is not read", async () => {
  const { owner, friend, space } = await friends();
  const reading = (change?: (response: Response) => Promise<Response> | Response) => {
    const { options } = network(async (request, send) =>
      change !== undefined && request.url.includes("space.getRecord") ? change(await send()) : send(),
    );
    return createSpaceReader(options).read(friend, space, owner, NOTE, "a");
  };
  const unvouched = { ok: false, reason: "unavailable" } as const;
  expect(await reading()).toMatchObject({ ok: true, value: { text: "for friends" } });
  expect(await reading((sent) => changed(sent, (body) => ({ ...body, value: note("changed") })))).toEqual(unvouched);
  expect(await reading(async (sent) => Response.json(await sent.json()))).toEqual(unvouched);
}, 60_000);

test("a listing that repeats a cursor or loses a page is an error, never a part taken for the whole", async () => {
  const { owner, friend, space } = await friends();
  for (const key of ["b", "c"]) expect((await foreign.put(owner, space, NOTE, key, note(key))).ok).toBe(true);
  const listing = (between?: Between) => createSpaceReader(network(between).options).list(friend, space, owner, NOTE);
  /** One record to a page, whatever is asked. */
  const small: Between = async (request, send) => {
    if (!request.url.includes("space.listRecords")) return send();
    const url = new URL(request.url);
    url.searchParams.set("limit", "1");
    // The PDS takes no cursor but its own.
    if (url.searchParams.get("cursor") === "again") url.searchParams.delete("cursor");
    return fetch(new Request(String(url), { headers: request.headers }));
  };
  const whole = await listing(small);
  expect(whole.ok && whole.records.map(({ rkey }) => rkey).sort()).toEqual(["a", "b", "c"]);

  let pages = 0;
  const from = (page: (sent: Response) => Promise<Response>, after: number): Between => {
    pages = 0;
    return async (request, send) => {
      const sent = await small(request, send);
      if (!request.url.includes("space.listRecords")) return sent;
      pages += 1;
      return pages > after ? page(sent) : sent;
    };
  };
  const again = from((sent) => changed(sent, (body) => ({ ...body, cursor: "again" })), 0);
  expect(await listing(again)).toEqual({ ok: false, reason: "unavailable" });
  expect(pages).toBeLessThanOrEqual(3);
  const lost = from(() => Promise.resolve(Response.json({ error: "InternalServerError" }, { status: 500 })), 1);
  expect(await listing(lost)).toEqual({ ok: false, reason: "unavailable" });
  // Each request is sent once: what is asked again is decided in one place, and a space host is not asked again.
  expect(pages).toBe(2);
}, 60_000);

test("a record with odd content costs itself; an entry that names no record, the listing it is in", async () => {
  const { owner, friend, space } = await friends();
  const listing = (change: (record: object) => unknown) => {
    const { options } = network(async (request, send) =>
      request.url.includes("space.listRecords")
        ? changed(await send(), (body) => {
            const [record = {}] = body.records as object[];
            return { ...body, records: [change(record), record] };
          })
        : send(),
    );
    return createSpaceReader(options).list(friend, space, owner, NOTE);
  };
  const value = JSON.parse('{"__proto__": {}, "text": 1.5}') as unknown;
  const listed = await listing((record) => ({ ...record, rkey: "odd", value }));
  expect(listed.ok && listed.records.map(({ rkey }) => rkey)).toEqual(["odd", "a"]);
  for (const entry of [null, { value: {} }])
    expect(await listing(() => entry)).toEqual({ ok: false, reason: "unavailable" });
}, 60_000);

test("every request goes through unset's fetch to the host it vouches for, those sent again included", async () => {
  const { owner, friend, space } = await friends();
  const refused = new Set<string>();
  // Each method's first answer is one the client asks again for: a refused credential, a record without its MAC.
  const { options, seen, asked } = network(async (request, send) => {
    const method = new URL(request.url).pathname.split(".").at(-1) ?? "";
    if (method === "authorizeSpaceSync" || refused.has(method)) return send();
    refused.add(method);
    return method === "getRecord"
      ? Response.json(await (await send()).json())
      : Response.json(
          { error: "AuthenticationRequired", message: "expired" },
          { status: 401, headers: { "www-authenticate": 'Atproto-Space-Credential error="invalid_token"' } },
        );
  });
  const reader = createSpaceReader(options);
  expect((await reader.read(friend, space, owner, NOTE, "a")).ok).toBe(true);
  expect(asked("getRecord")).toBe(2);
  expect((await reader.list(friend, space, owner, NOTE)).ok).toBe(true);
  expect(asked("listRecords")).toBe(2);
  expect(seen.every(({ origin, signal }) => origin === new URL(PDS).origin && signal)).toBe(true);
}, 60_000);

test("an inbox whose host cannot reach unset's address for updates is read all the same", async () => {
  const owner = await newAccount();
  const made = await lists.ensure(owner, INBOX);
  if (!made.ok) throw new Error("no inbox");
  expect((await foreign.put(owner, made.value, NOTE, "a", note("a request"))).ok).toBe(true);
  const answers: string[] = [];
  const { options } = network(async (request, send) => {
    const sent = await send();
    if (request.url.includes("authorizeSpaceSync"))
      answers.push(sent.ok ? "ok" : String(((await sent.clone().json()) as { error?: string }).error));
    return sent;
  });
  const unconfirmed: string[] = [];
  const reader = createSpaceReader({
    ...options,
    // Nothing listens there.
    notify: () => ({ endpoint: "https://unset.invalid", token: "t" }),
    unconfirmed: (_viewer, space) => void unconfirmed.push(space),
  });
  const listed = await reader.list(owner, made.value, owner, NOTE);
  expect(answers).toEqual(["RegistrationNotConfirmed", "ok"]);
  expect(listed.ok && listed.records.map(({ rkey }) => rkey)).toEqual(["a"]);
  expect(unconfirmed).toEqual([made.value]);
}, 60_000);

test("a host that keeps refusing is asked twice at most, and one too large is not read", async () => {
  const { owner, friend, space } = await friends();
  const refusing = network((request, send) =>
    request.url.includes("space.getRecord")
      ? Promise.resolve(Response.json({ error: "AuthenticationRequired" }, { status: 401 }))
      : send(),
  );
  expect((await createSpaceReader(refusing.options).read(friend, space, owner, NOTE, "a")).ok).toBe(false);
  expect(refusing.asked("getRecord")).toBeLessThanOrEqual(2);
  const huge = network(async (request, send) =>
    request.url.includes("space.listRecords")
      ? changed(await send(), (body) => ({ ...body, pad: "x".repeat(1024 * 1024) }))
      : send(),
  );
  expect(await createSpaceReader(huge.options).list(friend, space, owner, NOTE)).toEqual({
    ok: false,
    reason: "unavailable",
  });
}, 60_000);
