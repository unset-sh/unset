<!--
  The top bar's Read aloud button, when the member turned it on (Settings › Accessibility). It reads the selected text,
  or the page's main content, with a voice on the device (#lib/read-aloud/voice.ts); pressing it again stops. It needs
  script and a device voice, so it shows only once both are there.
-->
<script lang="ts">
  import { onMount } from "svelte";
  import IconButton from "#lib/components/icon-button.svelte";
  import { localVoice, textToRead } from "#lib/read-aloud/voice.ts";

  let { class: className }: { class?: string } = $props();

  let voice = $state<SpeechSynthesisVoice | null>(null);
  let speaking = $state(false);

  onMount(() => {
    const wanted = document.documentElement.dataset["access"]?.split(" ").includes("read-aloud") ?? false;
    if (!wanted || !("speechSynthesis" in window)) return;
    const pick = () => (voice = localVoice(speechSynthesis.getVoices(), document.documentElement.lang || "en"));
    pick();
    speechSynthesis.addEventListener("voiceschanged", pick);
    return () => {
      speechSynthesis.removeEventListener("voiceschanged", pick);
      speechSynthesis.cancel();
    };
  });

  function toggle() {
    if (speaking) {
      speechSynthesis.cancel();
      speaking = false;
      return;
    }
    const main = document.querySelector("main");
    const text = textToRead(String(window.getSelection() ?? ""), main instanceof HTMLElement ? main.innerText : "");
    if (text === "" || voice === null) return;
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    utterance.onend = utterance.onerror = () => (speaking = false);
    speaking = true;
    speechSynthesis.speak(utterance);
  }
</script>

{#if voice !== null}
  <IconButton
    variant="outline"
    type="button"
    onclick={toggle}
    class={className}
    icon={speaking ? "tabler:player-stop" : "tabler:volume"}
    iconSize={20}
    label={speaking ? "Stop reading" : "Read aloud"}
  />
{/if}
