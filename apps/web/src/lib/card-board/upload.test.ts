// upload.ts: what the page tells the member for every answer of web's POST /me/images, and what it sends there.
import { describe, expect, test } from "vitest";
import { messageOf } from "#lib/errors/index.ts";
import { fileSize, MAX_PICTURE_BYTES, uploadedOf, uploadPicture } from "./upload.ts";

const DRAFT = "0b9c4f9e-3a52-4d8e-9a7f-1c2d3e4f5a6b";
const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], "dunes.jpg", { type: "image/jpeg" });
const plain = (status: number, code: string) =>
  new Response(`${code}\n`, { status, headers: { "content-type": "text/plain; charset=utf-8" } });

describe("an upload's answer", () => {
  test("a draft is added with the file's name and size", async () => {
    const answer = Response.json({ id: DRAFT, width: 2560, height: 1440 }, { status: 201 });
    expect(await uploadedOf(answer, file)).toEqual({ ok: true, draft: DRAFT, name: "dunes.jpg", size: 3 });
  });

  test("every picture refusal says what to do in the catalog's words", async () => {
    for (const code of [
      "picture.off",
      "picture.forbidden",
      "picture.too_large",
      "picture.unsupported",
      "picture.animated",
      "picture.unreadable",
      "picture.too_detailed",
      "picture.too_many",
      "picture.busy",
      "picture.crowded",
      "picture.unavailable",
    ] as const) {
      expect(await uploadedOf(plain(400, code), file)).toEqual({ ok: false, message: messageOf(code), signIn: false });
    }
  });

  test("a sign-in that ended, or a redirect to sign in, asks the member to sign in again", async () => {
    const ended = { ok: false, message: messageOf("login.session_ended"), signIn: true };
    expect(await uploadedOf(plain(401, "login.session_ended"), file)).toEqual(ended);
    expect(await uploadedOf(new Response(null, { status: 303, headers: { location: "/login" } }), file)).toEqual(ended);
  });

  test("the gate's own refusals read as the picture's, and anything unknown is unavailable", async () => {
    expect(await uploadedOf(plain(413, "http.payload_too_large"), file)).toMatchObject({
      message: messageOf("picture.too_large"),
    });
    expect(await uploadedOf(plain(429, "http.rate_limited"), file)).toMatchObject({
      message: messageOf("http.rate_limited"),
    });
    const unavailable = { ok: false, message: messageOf("picture.unavailable"), signIn: false };
    expect(await uploadedOf(plain(500, "<html>"), file)).toEqual(unavailable);
    expect(await uploadedOf(Response.json({ width: 1 }, { status: 201 }), file)).toEqual(unavailable);
  });
});

describe("sending a picture", () => {
  test("posts the file as the form's picture to web's own route, without following a redirect", async () => {
    const seen: { url: string; init: RequestInit | undefined }[] = [];
    const send = (async (url: string, init?: RequestInit) => {
      seen.push({ url, init });
      return Response.json({ id: DRAFT, width: 10, height: 10 }, { status: 201 });
    }) as unknown as typeof fetch;
    expect(await uploadPicture(file, "/me/images", send)).toMatchObject({ ok: true, draft: DRAFT });
    expect(seen[0]?.url).toBe("/me/images");
    expect(seen[0]?.init?.method).toBe("POST");
    expect(seen[0]?.init?.redirect).toBe("manual");
    expect((seen[0]?.init?.body as FormData).get("picture")).toBeInstanceOf(File);
  });

  test("a file over 30 MB is refused before it is sent, and a failed send is unavailable", async () => {
    let sent = 0;
    const send = (async () => {
      sent += 1;
      throw new TypeError("offline");
    }) as unknown as typeof fetch;
    const huge = { name: "huge.png", size: MAX_PICTURE_BYTES + 1 } as File;
    expect(await uploadPicture(huge, "/me/images", send)).toMatchObject({ message: messageOf("picture.too_large") });
    expect(sent).toBe(0);
    expect(await uploadPicture(file, "/me/images", send)).toMatchObject({ message: messageOf("picture.unavailable") });
  });

  test("a size reads in decimal units", () => {
    expect(fileSize(2_430_000)).toBe("2.4 MB");
    expect(fileSize(830_000)).toBe("830 kB");
    expect(fileSize(12)).toBe("12 bytes");
  });
});
