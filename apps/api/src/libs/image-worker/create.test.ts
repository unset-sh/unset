import { expect, test } from "bun:test";
import { createImageWorker } from "./create.ts";

const base = {
  IMAGE_WORKER_URL: undefined,
  IMAGE_WORKER_TIMEOUT_MS: 1_000,
  IMAGE_WORKER_CA: undefined,
  INTERNAL_TLS_CERT: undefined,
  INTERNAL_TLS_KEY: undefined,
};

test("without a worker URL there is no converter", () => {
  expect(createImageWorker(base)).toBeUndefined();
});

test("with a worker URL there is a converter, and building it connects to nothing", () => {
  expect(createImageWorker({ ...base, IMAGE_WORKER_URL: "http://images.test:8080" })).toBeFunction();
});
