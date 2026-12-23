import { expect, test } from "bun:test";
import { answer } from "./handle-dns.ts";

const DOMAIN = ".k3s.unset.name";
const DID = "did:plc:abcdefghijklmnopqrstuvwx";
const TXT = 16;

function ask(name: string, type = TXT): Uint8Array {
  const labels = name.split(".").flatMap((label) => [label.length, ...new TextEncoder().encode(label)]);
  return new Uint8Array([0x12, 0x34, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, ...labels, 0, 0, type, 0, 1]);
}
async function asked(name: string, did: string | null | Error, type = TXT) {
  const seen: string[] = [];
  const bytes = await answer(ask(name, type), DOMAIN, (handle) => {
    seen.push(handle);
    return did instanceof Error ? Promise.reject(did) : Promise.resolve(did);
  });
  if (bytes === null) throw new Error("no answer");
  return {
    code: new DataView(bytes.buffer).getUint16(2) & 15,
    answers: bytes[7],
    text: new TextDecoder().decode(bytes),
    seen,
  };
}

test("a handle's TXT is the DID the PDS gives, in any letter case", async () => {
  const { code, answers, text, seen } = await asked("_atproto.Alice.k3s.unset.name", DID);
  expect({ code, answers, seen }).toEqual({ code: 0, answers: 1, seen: ["alice.k3s.unset.name"] });
  expect(text.endsWith(`did=${DID}`)).toBe(true);
});

test("a handle the PDS does not know has no record", async () => {
  expect(await asked("_atproto.nobody.k3s.unset.name", null)).toMatchObject({ code: 3, answers: 0 });
});

test("a PDS that cannot say, or says something that is no DID, is a failure and never an answer", async () => {
  expect(await asked("_atproto.alice.k3s.unset.name", new Error("down"))).toMatchObject({ code: 2, answers: 0 });
  expect(await asked("_atproto.alice.k3s.unset.name", "undefined")).toMatchObject({ code: 2, answers: 0 });
});

test("names outside the domain and other types never reach the PDS", async () => {
  for (const name of ["alice.k3s.unset.name", "_atproto.a.b.k3s.unset.name", "_atproto.alice.example.com"])
    expect(await asked(name, DID)).toMatchObject({ code: 3, answers: 0, seen: [] });
  expect(await asked("_atproto.alice.k3s.unset.name", DID, 1)).toMatchObject({ code: 0, answers: 0, seen: [] });
});

test("a packet that is not one plain question gets no answer", async () => {
  const lookup = () => Promise.resolve(DID);
  expect(await answer(new Uint8Array(5), DOMAIN, lookup)).toBeNull();
  expect(await answer(ask("_atproto.alice.k3s.unset.name").slice(0, 30), DOMAIN, lookup)).toBeNull();
});
