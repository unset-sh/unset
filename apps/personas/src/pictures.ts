// A persona's pictures, drawn once in the browser from two colours and kept as PNG files in the state directory.
import { access, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Browser } from "@playwright/test";
import type { Persona } from "./persona.ts";

const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** Name to file path, drawing any picture that is not there yet. */
export async function ensurePictures(
  browser: Browser,
  stateDir: string,
  persona: Persona,
): Promise<Map<string, string>> {
  const dir = join(stateDir, "pictures", persona.id);
  await mkdir(dir, { recursive: true });
  const paths = new Map<string, string>();
  for (const picture of persona.pictures) {
    const path = join(dir, `${slug(picture.name)}.png`);
    paths.set(picture.name.toLowerCase(), path);
    if (
      await access(path).then(
        () => true,
        () => false,
      )
    )
      continue;
    const page = await browser.newPage();
    const data = await page.evaluate(([from, to]) => {
      const canvas = document.createElement("canvas");
      canvas.width = 1200;
      canvas.height = 900;
      const draw = canvas.getContext("2d");
      if (draw === null) throw new Error("no canvas");
      const fill = draw.createLinearGradient(0, 0, 1200, 900);
      fill.addColorStop(0, from);
      fill.addColorStop(1, to);
      draw.fillStyle = fill;
      draw.fillRect(0, 0, 1200, 900);
      draw.fillStyle = "rgba(255,255,255,0.35)";
      draw.beginPath();
      draw.arc(600, 470, 260, 0, Math.PI * 2);
      draw.fill();
      return canvas.toDataURL("image/png").split(",")[1] ?? "";
    }, picture.colors);
    await page.close();
    await writeFile(path, Buffer.from(data, "base64"));
  }
  return paths;
}
