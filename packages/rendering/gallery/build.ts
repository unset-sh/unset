// Draws every gallery case. `npm run gallery` writes them to gallery/out/ with a page to look at them on;
// `npm run gallery:update` rewrites gallery/expected/, which the snapshot test compares against.

import { mkdirSync, writeFileSync } from "node:fs";
import { type AvatarResult, type RenderResult, renderAvatar, renderPreview } from "../src/index.ts";
import { avatarCases, cases } from "./cases.ts";

const update = process.argv.includes("--update");
const folder = new URL(update ? "./expected/" : "./out/", import.meta.url);
mkdirSync(folder, { recursive: true });

const failed: string[] = [];
function keep(id: string, result: AvatarResult | RenderResult) {
  if (result.ok) writeFileSync(new URL(`${id}.png`, folder), result.png);
  else failed.push(`${id}: ${result.reason}${result.field ? ` (${result.field})` : ""}`);
}
for (const { id, input, options } of cases) keep(id, await renderPreview(input, options));
for (const { id, input, options } of avatarCases) keep(id, await renderAvatar(input, options));

if (!update) {
  const figure = (id: string, width: number, height: number) =>
    `<figure><img src="${id}.png" width="${width}" height="${height}" alt=""><figcaption>${id}</figcaption></figure>`;
  const figures = [
    ...cases.map(({ id }) => figure(id, 600, 315)),
    ...avatarCases.map(({ id }) => figure(id, 256, 256)),
  ];
  const page = `<!doctype html><meta charset="utf-8"><title>rendering gallery</title>
<style>body{font:14px system-ui;margin:24px;background:Canvas;color:CanvasText;color-scheme:light dark}
main{display:grid;grid-template-columns:repeat(auto-fill,600px);gap:24px}figure{margin:0}img{display:block;border:1px solid GrayText}</style>
<main>${figures.join("\n")}</main>\n`;
  writeFileSync(new URL("index.html", folder), page);
}

if (failed.length > 0) {
  process.stderr.write(`${failed.join("\n")}\n`);
  process.exitCode = 1;
}
