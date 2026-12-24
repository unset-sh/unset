import { MAX_PICTURE_BYTES } from "#lib/image-library/picture-limit.ts";

/** Room for the multipart envelope around the picture (boundary lines and part headers). */
const ENVELOPE_BYTES = 65_536;

/** The largest body POST /me/images accepts: one picture and its envelope. */
export const MAX_UPLOAD_BODY = MAX_PICTURE_BYTES + ENVELOPE_BYTES;

/** How long receiving may take: the largest body at 4 Mbit/s (60 s) plus 5 s. A slower link gets `http.deadline`. */
export const BODY_READ_MS = Math.ceil((MAX_UPLOAD_BODY * 8) / 4_000_000) * 1000 + 5_000;

/** How long after `http.deadline` or `picture.too_slow` a body still arriving is cut off, and its upload's place given back. */
export const CUT_AFTER_MS = 1_000;

/** How long backend may take once the body is read: conversion (apps/api IMAGE_WORKER_TIMEOUT_MS, 30 s) plus 10 s. */
export const BACKEND_MS = 40_000;

/** How long someone waits for one of the places: a slow sender's grace, the cut, and as much again for whoever is next. */
export const PLACE_WAIT_MS = 10_000;

/** The route's whole deadline (lib/server/http/routes.ts): the session check, the wait for a place, the body, then backend, each within its own budget. */
export const UPLOAD_DEADLINE_MS = PLACE_WAIT_MS + BODY_READ_MS + BACKEND_MS + 5_000;

/** Pictures web holds at once, each whole while it goes on to backend; one member holds at most one. */
export const MAX_IN_FLIGHT = 4;

/** How many may wait for a place. They hold a connection and nothing of their picture. */
export const MAX_WAITING = 40;

/** How long a picture may take to get going, and the span its pace is measured over. */
export const GRACE_MS = 5_000;

/** Bytes a second, about half a megabit: a picture that comes slower gives its place to someone who waits for one. */
export const MODEST_PACE = 64_000;
