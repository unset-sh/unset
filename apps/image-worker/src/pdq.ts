// PDQ, Meta's perceptual hash for matching pictures against known-abuse hash lists, ported from the reference
// (github.com/facebook/ThreatExchange, pdq/python/pdqhashing/hasher/pdq_hasher.py): luma, two Jarosz box-filter passes,
// a 64x64 decimation, the 16x16 low-frequency DCT block and one bit per coefficient above its median.

export type PdqHash = { readonly hash: string; readonly quality: number };

const SIDE = 64;
const BLOCK = 16;
const WINDOW_DIVISOR = 128;
const PASSES = 2;

/** The DCT's 16 x 64 rows, flat. */
const DCT = Float64Array.from({ length: BLOCK * SIDE }, (_, n) => {
  const i = Math.trunc(n / SIDE);
  const j = n % SIDE;
  return Math.sqrt(2 / SIDE) * Math.cos((Math.PI / 2 / SIDE) * (i + 1) * (2 * j + 1));
});

function box1d(
  input: Float64Array,
  start: number,
  output: Float64Array,
  length: number,
  stride: number,
  window: number,
) {
  const half = Math.trunc((window + 2) / 2);
  let left = start;
  let right = start;
  let out = start;
  let sum = 0;
  let size = 0;
  for (let i = 0; i < half - 1; i++, right += stride) {
    sum += input[right] ?? 0;
    size++;
  }
  for (let i = 0; i < window - half + 1; i++, right += stride, out += stride) {
    sum += input[right] ?? 0;
    size++;
    output[out] = sum / size;
  }
  for (let i = 0; i < length - window; i++, left += stride, right += stride, out += stride) {
    sum += (input[right] ?? 0) - (input[left] ?? 0);
    output[out] = sum / size;
  }
  for (let i = 0; i < half - 1; i++, left += stride, out += stride) {
    sum -= input[left] ?? 0;
    size--;
    output[out] = sum / size;
  }
}

const windowFor = (dimension: number) => Math.trunc((dimension + WINDOW_DIVISOR - 1) / WINDOW_DIVISOR);

/**
 * The hash of `pixels`, `channels` bytes per pixel (RGB first), row by row. A hash does not depend on contrast, but its
 * quality does: `stretched` gives the quality the picture has with its contrast stretched to the full range.
 */
export function pdq(
  pixels: Uint8Array,
  width: number,
  height: number,
  channels: number,
  { stretched = false } = {},
): PdqHash {
  if (width < 1 || height < 1 || channels < 3 || pixels.byteLength < width * height * channels) {
    throw new RangeError("pdq: pixels do not fill the picture");
  }
  const a = new Float64Array(width * height);
  const b = new Float64Array(width * height);
  for (let p = 0, o = 0; p < a.length; p++, o += channels) {
    a[p] = 0.299 * (pixels[o] ?? 0) + 0.587 * (pixels[o + 1] ?? 0) + 0.114 * (pixels[o + 2] ?? 0);
  }
  for (let pass = 0; pass < PASSES; pass++) {
    for (let row = 0; row < height; row++) box1d(a, row * width, b, width, 1, windowFor(width));
    for (let col = 0; col < width; col++) box1d(b, col, a, height, width, windowFor(height));
  }
  const small = new Float64Array(SIDE * SIDE);
  for (let i = 0; i < SIDE; i++) {
    const row = Math.trunc(((i + 0.5) * height) / SIDE);
    for (let j = 0; j < SIDE; j++) small[i * SIDE + j] = a[row * width + Math.trunc(((j + 0.5) * width) / SIDE)] ?? 0;
  }
  return { hash: bits(dct(small)), quality: quality(stretched ? stretch(small) : small) };
}

/** `small` over the full range of luma; one with less than two of its 256 levels between dark and light stays as it is. */
function stretch(small: Float64Array): Float64Array {
  const dark = small.reduce((a, b) => Math.min(a, b));
  const range = small.reduce((a, b) => Math.max(a, b)) - dark;
  return range < 2 ? small : small.map((luma) => ((luma - dark) * 255) / range);
}

function quality(small: Float64Array): number {
  const step = (u: number, v: number) => Math.abs(Math.trunc((((small[u] ?? 0) - (small[v] ?? 0)) * 100) / 255));
  let gradient = 0;
  for (let i = 0; i < SIDE - 1; i++) for (let j = 0; j < SIDE; j++) gradient += step(i * SIDE + j, (i + 1) * SIDE + j);
  for (let i = 0; i < SIDE; i++) for (let j = 0; j < SIDE - 1; j++) gradient += step(i * SIDE + j, i * SIDE + j + 1);
  return Math.min(100, Math.trunc(gradient / 90));
}

function dct(small: Float64Array): Float64Array {
  const half = new Float64Array(BLOCK * SIDE);
  for (let i = 0; i < BLOCK; i++) {
    for (let j = 0; j < SIDE; j++) {
      let sum = 0;
      for (let k = 0; k < SIDE; k++) sum += (DCT[i * SIDE + k] ?? 0) * (small[k * SIDE + j] ?? 0);
      half[i * SIDE + j] = sum;
    }
  }
  const out = new Float64Array(BLOCK * BLOCK);
  for (let i = 0; i < BLOCK; i++) {
    for (let j = 0; j < BLOCK; j++) {
      let sum = 0;
      for (let k = 0; k < SIDE; k++) sum += (half[i * SIDE + k] ?? 0) * (DCT[j * SIDE + k] ?? 0);
      out[i * BLOCK + j] = sum;
    }
  }
  return out;
}

/** One bit per coefficient above the lower median, as sixteen 16-bit words written last first, as the reference does. */
function bits(block: Float64Array): string {
  const median = Float64Array.from(block).sort()[Math.trunc((block.length + 1) / 2) - 1] ?? 0;
  const words = new Uint16Array(BLOCK);
  block.forEach((value, k) => {
    if (value > median) words[k >> 4] = (words[k >> 4] ?? 0) | (1 << (k & 15));
  });
  return Array.from(words.reverse(), (word) => word.toString(16).padStart(4, "0")).join("");
}
