import { expect, test } from "vitest";
import { localVoice, textToRead } from "./voice.ts";

const voice = (lang: string, localService: boolean) => ({ lang, localService, name: lang }) as SpeechSynthesisVoice;

test("a remote voice is never chosen, even for the page's language", () => {
  expect(localVoice([voice("en-US", false), voice("fr-FR", true)], "en")).toEqual(voice("fr-FR", true));
  expect(localVoice([voice("en-US", false)], "en")).toBeNull();
});

test("the page's language wins among device voices", () => {
  expect(localVoice([voice("de-DE", true), voice("en-GB", true)], "en")?.lang).toBe("en-GB");
  expect(localVoice([voice("en-US", true), voice("en-GB", true)], "en-GB")?.lang).toBe("en-GB");
});

test("a selection is read instead of the page", () => {
  expect(textToRead("  this part ", "the whole page")).toBe("this part");
  expect(textToRead("", " the whole page ")).toBe("the whole page");
});
