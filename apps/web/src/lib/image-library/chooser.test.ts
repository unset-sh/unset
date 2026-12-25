import { expect, test, vi } from "vitest";
import { messageOf } from "#lib/errors/index.ts";
import { LibraryChooser, type Listed, type Shown } from "./chooser.ts";
import { OWN_PICTURES, tabPictures } from "./libraries.ts";
import { LibraryFile } from "./upload.ts";

const TAB = tabPictures("riders.c.unset.test", "public");
const picture = (rkey: string): Listed => ({
  file: rkey,
  width: 1,
  height: 1,
  rkey,
  cid: `cid-${rkey}`,
  private: false,
});

/** A fetch whose answers the test releases one by one, keyed by the address asked. */
function held() {
  const waiting = new Map<string, (response: Response) => void>();
  const send = ((input: RequestInfo | URL) =>
    new Promise<Response>((answer) =>
      waiting.set(input instanceof Request ? input.url : input.toString(), answer),
    )) as typeof fetch;
  const answer = (address: string, response: Response) => {
    const release = waiting.get(address);
    if (release === undefined) throw new Error(`nothing asked ${address}`);
    release(response);
  };
  return { send, answer };
}

/** The first picture a list showed; the tests only open lists they filled. */
function first(shown: Shown): Listed {
  const [picture] = shown.pictures;
  if (picture === undefined) throw new Error("the list showed no pictures");
  return picture;
}

const listing = (did: string, ...rkeys: string[]) => Response.json({ did, pictures: rkeys.map(picture) });

test("a list that answers after another library was chosen is dropped, and the later one stands", async () => {
  const { send, answer } = held();
  const chooser = new LibraryChooser(send);
  const tab = chooser.list(TAB);
  const own = chooser.list(OWN_PICTURES);
  answer(OWN_PICTURES.list, listing("did:plc:member", "mine"));
  answer(TAB.list, listing("did:plc:group", "theirs"));
  expect(await own).toMatchObject({ library: OWN_PICTURES, did: "did:plc:member", pictures: [{ rkey: "mine" }] });
  expect(await tab).toBeNull();
});

test("a pick is drawn by the library it was made in: the tab's as a new file, the member's own as a draft", async () => {
  const { send, answer } = held();
  const chooser = new LibraryChooser(send);
  const listed = chooser.list(TAB);
  answer(TAB.list, listing("did:plc:group", "theirs"));
  const shown = (await listed) as Shown;
  const opened = chooser.open(shown, first(shown));
  answer("/images/did:plc:group/theirs/cid-theirs", new Response(new Blob(["webp"])));
  const file = await opened;
  expect(file).toBeInstanceOf(File);
  expect(file).not.toBeInstanceOf(LibraryFile);

  const own = chooser.list(OWN_PICTURES);
  answer(OWN_PICTURES.list, listing("did:plc:member", "mine"));
  const mine = (await own) as Shown;
  const reopened = chooser.open(mine, first(mine));
  answer("/images/did:plc:member/mine/cid-mine", new Response(new Blob(["webp"])));
  expect(await reopened).toBeInstanceOf(LibraryFile);
});

test("a pick that answers after another library was chosen is dropped", async () => {
  const { send, answer } = held();
  const chooser = new LibraryChooser(send);
  const listed = chooser.list(TAB);
  answer(TAB.list, listing("did:plc:group", "theirs"));
  const shown = (await listed) as Shown;
  const opened = chooser.open(shown, first(shown));
  void chooser.list(OWN_PICTURES);
  answer("/images/did:plc:group/theirs/cid-theirs", new Response(new Blob(["webp"])));
  expect(await opened).toBeNull();
});

test("a pick refused for a sign-in that cannot ask for the tab's pictures says to sign in again", async () => {
  const { send, answer } = held();
  const chooser = new LibraryChooser(send);
  const listed = chooser.list(TAB);
  answer(TAB.list, listing("did:plc:group", "theirs"));
  const shown = (await listed) as Shown;
  const opened = chooser.open(shown, first(shown));
  const refused = new Response("community.pictures_sign_in_again\n", { status: 403 });
  answer("/images/did:plc:group/theirs/cid-theirs", refused);
  expect(await opened).toEqual({ problem: messageOf("community.pictures_sign_in_again") });
});

test("a refused list says why", async () => {
  const { send, answer } = held();
  const chooser = new LibraryChooser(send);
  const listed = chooser.list(TAB);
  answer(TAB.list, new Response("nonsense", { status: 503 }));
  expect(await listed).toEqual({ problem: expect.any(String) as string });
});

test("the browser's own fetch, which answers only when called on the window, lists the pictures", async () => {
  vi.stubGlobal("fetch", function (this: unknown) {
    if (this !== undefined && this !== globalThis) return Promise.reject(new TypeError("Illegal invocation"));
    return Promise.resolve(listing("did:plc:member", "mine"));
  });
  try {
    expect(await new LibraryChooser().list(OWN_PICTURES)).toMatchObject({ pictures: [{ rkey: "mine" }] });
  } finally {
    vi.unstubAllGlobals();
  }
});
