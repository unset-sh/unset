<script lang="ts">
  import { untrack } from "svelte";
  import { wantsLessMotion } from "#lib/less-motion.ts";

  interface Props {
    paused?: boolean;
  }

  let { paused = false }: Props = $props();
  let ready = $state(false);
  let updatePlayback = () => {};

  const glyphs = ".,:;+=xX#@";
  const fallback = Array.from({ length: 29 }, (_, row) =>
    Array.from({ length: 58 }, (_, column) => {
      const x = (column - 28.5) / 23;
      const y = (row - 14) / 13;
      if (x * x + y * y > 1) return " ";
      const z = Math.sqrt(1 - x * x - y * y);
      const light = Math.max(0, -x * 0.45 - y * 0.35 + z * 0.8);
      return glyphs[Math.min(glyphs.length - 1, Math.floor(light * 9))];
    }).join(""),
  ).join("\n");

  function scene(canvas: HTMLCanvasElement) {
    const context = canvas.getContext("2d");
    if (!context) return;

    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const scheme = window.matchMedia("(prefers-color-scheme: dark)");
    let width = 0;
    let height = 0;
    let color = "";
    let font = "";
    let weight = "";
    let frame = 0;
    let lastDraw = 0;
    let userPaused = untrack(() => paused);
    let phase = 0.6;
    let visible = true;
    let stopped = true;

    function draw() {
      if (!context || !width || !height) return;
      const radius = Math.min(width * 0.32, height * 0.34);
      // Big enough to read each glyph, on a phone too.
      const fontSize = Math.max(10, Math.min(16, width / 44));
      const stepX = fontSize * 0.7;
      const stepY = fontSize * 1.13;
      const centerX = width * 0.5;
      const centerY = height * 0.5;
      context.clearRect(0, 0, width, height);
      context.fillStyle = color;
      context.font = `${weight} ${fontSize}px ${font}`;
      context.textAlign = "center";
      context.textBaseline = "middle";

      function orbit(front: boolean) {
        if (!context) return;
        for (let point = 0; point < 160; point++) {
          const angle = (point / 160) * Math.PI * 2 + phase * 0.1;
          if (Math.sin(angle) >= 0 !== front) continue;
          const x = Math.cos(angle) * radius * 1.48;
          const y = Math.sin(angle) * radius * 0.38;
          const tiltedX = x * 0.94 + y * 0.34;
          const tiltedY = -x * 0.34 + y * 0.94;
          context.globalAlpha = front ? 0.5 : 0.2;
          context.fillText(point % 12 === 0 ? "+" : "·", centerX + tiltedX, centerY + tiltedY);
        }
      }

      orbit(false);
      for (let y = -radius; y <= radius; y += stepY) {
        for (let x = -radius; x <= radius; x += stepX) {
          const nx = x / radius;
          const ny = y / radius;
          const distance = nx * nx + ny * ny;
          if (distance > 1) continue;
          const z = Math.sqrt(1 - distance);
          const longitude = Math.atan2(nx, z) + phase;
          const latitude = Math.asin(ny);
          const texture =
            Math.sin(longitude * 3.2 + Math.sin(latitude * 4.8)) * Math.cos(latitude * 5 - longitude * 0.8);
          const light = Math.max(0.05, -nx * 0.45 - ny * 0.35 + z * 0.8);
          const density = Math.min(0.99, light * (texture > 0.15 ? 1 : 0.58));
          context.globalAlpha = 0.4 + light * 0.6;
          context.fillText(glyphs[Math.floor(density * glyphs.length)] ?? ".", centerX + x, centerY + y);
        }
      }
      orbit(true);
      context.globalAlpha = 1;
    }

    function tick(time: number) {
      frame = 0;
      if (stopped) return;
      if (time - lastDraw >= 1000 / 16) {
        // Clamp elapsed time so returning to a hidden tab never jumps the artwork.
        phase += Math.min(time - lastDraw, 100) * 0.00012;
        lastDraw = time;
        draw();
      }
      frame = requestAnimationFrame(tick);
    }

    function refresh() {
      stopped = userPaused || wantsLessMotion() || document.hidden || !visible;
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      lastDraw = performance.now();
      draw();
      if (!stopped) frame = requestAnimationFrame(tick);
    }

    function measure() {
      const rect = canvas.getBoundingClientRect();
      width = rect.width;
      height = rect.height;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      context?.setTransform(ratio, 0, 0, ratio, 0, 0);
      const styles = getComputedStyle(canvas);
      color = styles.color;
      font = styles.fontFamily;
      weight = styles.fontWeight;
      refresh();
    }

    const resize = new ResizeObserver(measure);
    const theme = new MutationObserver(measure);
    const intersection = new IntersectionObserver(([entry]) => {
      visible = entry?.isIntersecting ?? false;
      refresh();
    });
    resize.observe(canvas);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    intersection.observe(canvas);
    motion.addEventListener("change", refresh);
    scheme.addEventListener("change", measure);
    updatePlayback = refresh;
    measure();
    ready = true;

    // Only playback reacts to the prop; the canvas and its phase stay mounted.
    $effect(() => {
      userPaused = paused;
      refresh();
    });

    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      resize.disconnect();
      theme.disconnect();
      intersection.disconnect();
      motion.removeEventListener("change", refresh);
      scheme.removeEventListener("change", measure);
      updatePlayback = () => {};
    };
  }
</script>

<svelte:document onvisibilitychange={() => updatePlayback()} />

<div class="ascii-scene" aria-hidden="true">
  <pre class={ready ? "ready" : undefined}>{fallback}</pre>
  <canvas {@attach scene}></canvas>
</div>

<style>
  .ascii-scene {
    position: relative;
    width: 100%;
    height: 100%;
    min-height: 0;
    overflow: hidden;
    pointer-events: none;
    user-select: none;
    color: var(--ink);
  }

  canvas {
    display: block;
    width: 100%;
    height: 100%;
    color: inherit;
    font-family: var(--font-mono);
    font-weight: var(--font-weight-normal);
  }

  pre {
    position: absolute;
    inset: 0;
    display: grid;
    place-content: center;
    margin: 0;
    color: inherit;
    font: var(--font-weight-normal) clamp(0.45rem, 1.1vw, 0.85rem) / 1.2 var(--font-mono);
    opacity: 0.6;
  }

  pre.ready {
    visibility: hidden;
  }
</style>
