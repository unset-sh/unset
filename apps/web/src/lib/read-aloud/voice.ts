// Reading aloud with the browser's own speech (Web Speech API, https://webaudio.github.io/web-speech-api/). Only a
// voice that runs on the device (`localService`) is used: a remote voice would send the page's text to its vendor.

/** The device's voice for `lang` ("en-GB" matches "en"), else any device voice, else null: then nothing is read. */
export function localVoice(voices: readonly SpeechSynthesisVoice[], lang: string): SpeechSynthesisVoice | null {
  const local = voices.filter((voice) => voice.localService);
  const base = lang.toLowerCase().split("-")[0] ?? "";
  return (
    local.find((voice) => voice.lang.toLowerCase() === lang.toLowerCase()) ??
    local.find((voice) => voice.lang.toLowerCase().split("-")[0] === base) ??
    local[0] ??
    null
  );
}

/** What to read: the selected text if there is any, else the page's main content. */
export function textToRead(selection: string, main: string): string {
  const selected = selection.trim();
  return selected === "" ? main.trim() : selected;
}
