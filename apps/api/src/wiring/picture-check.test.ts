import { expect, test } from "bun:test";
import type { NetGuard } from "../adapters/egress/index.ts";
import type { Did } from "../domains/identity/index.ts";
import { createPictureCheck } from "./picture-check.ts";

const OWNER = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const config = {
  WEB_ORIGIN: "https://unset.example",
  PICTURE_CHECK: undefined,
  OZONE_URL: undefined,
  OZONE_DID: undefined,
} as unknown as Parameters<typeof createPictureCheck>[0];
const unused = {} as NetGuard;

test("with Ozone configured, pictures are checked against its labels through the egress guard", async () => {
  const asked: string[] = [];
  const guard = {
    request: async (_policy: unknown, request: { url: string }) => {
      asked.push(new URL(request.url).origin);
      throw new Error("refused");
    },
  } as unknown as NetGuard;
  const check = createPictureCheck(
    { ...config, OZONE_URL: "http://ozone:3000/", OZONE_DID: "did:plc:ozoneozoneozoneozoneozone" },
    guard,
  );
  expect(await check?.(OWNER, new Uint8Array())).toBe("unavailable");
  expect(asked).toEqual(["http://ozone:3000"]);
});

test("without Ozone, only a test origin or a stack configured to skip checks nothing; any other gets no check", async () => {
  expect(
    await createPictureCheck({ ...config, WEB_ORIGIN: "http://localhost:5173" }, unused)?.(OWNER, new Uint8Array()),
  ).toBe("clear");
  expect(
    await createPictureCheck({ ...config, PICTURE_CHECK: "skip" as const }, unused)?.(OWNER, new Uint8Array()),
  ).toBe("clear");
  expect(createPictureCheck(config, unused)).toBeUndefined();
});
