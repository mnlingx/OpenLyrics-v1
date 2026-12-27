// Picks the theme colours from album art. The default palette lives in css/style.css;
// a null palette here means "use that one".

const SAMPLE_SIZE = 48;
const HUE_BINS = 24;
const BIN_DEGREES = 360 / HUE_BINS;
const MIN_CHROMA = 0.12; // Below this a pixel counts as grey.
const MIN_COLOURED_SHARE = 0.04; // Below this the whole cover counts as black, white or grey.
const MIN_ACCENT_SHARE = 0.01;
const MIN_ACCENT_DISTANCE = 40; // Degrees from the main hue.

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

// ---- Colour maths. h is in degrees; s, l and rgb channels are 0 to 1. ----

export function rgbToHsl(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const chroma = max - min;
  const l = (max + min) / 2;
  if (!chroma) return { h: 0, s: 0, l, chroma };
  const sector = max === r ? (g - b) / chroma : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
  return { h: (sector * 60 + 360) % 360, s: chroma / (1 - Math.abs(2 * l - 1)), l, chroma };
}

export function hslToHex(h, s, l) {
  const channel = (n) => {
    const k = (n + h / 30) % 12;
    const value = l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(value * 255).toString(16).padStart(2, '0');
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
}

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two #rrggbb colours. */
export function contrast(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

const hueDistance = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

// ---- Picking hues ----

/** The strongest hue among bins that pass `allowed`, as { hue, sat, weight }, or null. */
function strongestHue(bins, allowed = () => true) {
  let best = null;
  for (let i = 0; i < HUE_BINS; i++) {
    if (!allowed((i + 0.5) * BIN_DEGREES)) continue;
    // Include the neighbours, so a hue that straddles two bins isn't undercounted.
    const near = [bins.at(i - 1), bins[i], bins[(i + 1) % HUE_BINS]];
    const score = bins[i].weight + (near[0].weight + near[2].weight) / 2;
    if (bins[i].weight && score > (best?.score ?? 0)) best = { score, ...bins[i] };
  }
  return best && {
    hue: ((Math.atan2(best.y, best.x) * 180) / Math.PI + 360) % 360,
    sat: best.sat / best.weight,
    weight: best.weight,
    count: best.count,
  };
}

/** Read RGBA bytes into { hue, sat, accentHue, accentSat }, or { neutral: true } for grey covers. */
export function pickHues(pixels) {
  const newBins = () =>
    Array.from({ length: HUE_BINS }, () => ({ weight: 0, x: 0, y: 0, sat: 0, count: 0 }));
  const all = newBins();
  const bright = newBins();
  let coloured = 0;
  let total = 0;

  const add = (bins, { h, s }, weight) => {
    const bin = bins[Math.min(HUE_BINS - 1, Math.floor(h / BIN_DEGREES))];
    bin.weight += weight;
    bin.x += Math.cos((h * Math.PI) / 180) * weight;
    bin.y += Math.sin((h * Math.PI) / 180) * weight;
    bin.sat += s * weight;
    bin.count++;
  };

  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue;
    total++;
    const hsl = rgbToHsl(pixels[i] / 255, pixels[i + 1] / 255, pixels[i + 2] / 255);
    // Very dark pixels have little chroma, but can still carry a clear hue.
    if (hsl.chroma < MIN_CHROMA && !(hsl.chroma > 0.05 && hsl.s > 0.4 && hsl.l < 0.15)) continue;
    coloured++;
    add(all, hsl, hsl.chroma);
    if (hsl.l > 0.4 && hsl.s > 0.4) add(bright, hsl, hsl.chroma);
  }

  if (!total || coloured / total < MIN_COLOURED_SHARE) return { neutral: true };
  const main = strongestHue(all);
  const accent = strongestHue(bright, (hue) => hueDistance(hue, main.hue) >= MIN_ACCENT_DISTANCE);
  const useAccent = accent && accent.count / total >= MIN_ACCENT_SHARE;
  return {
    hue: main.hue,
    sat: main.sat,
    accentHue: useAccent ? accent.hue : main.hue,
    accentSat: useAccent ? accent.sat : main.sat,
  };
}

// ---- Building the palette ----

const CURRENT = '#ffffff';
const TITLE = '#fff6f0'; // Keep in step with --title in css/style.css.

/** Turn picked hues into CSS variable values with fixed lightness and safe contrast. */
export function buildPalette({ neutral = false, hue = 0, sat = 0, accentHue = 0, accentSat = 0 }) {
  const tone = (maxSat, l) => hslToHex(hue, neutral ? 0 : Math.min(sat, maxSat), l);
  const dimmed = tone(0.3, 0.75);
  const readable = (glow) =>
    contrast(CURRENT, glow) >= 7 && contrast(TITLE, glow) >= 4.5 && contrast(dimmed, glow) >= 4.5;

  let glowL = 0.27;
  while (glowL > 0.15 && !readable(tone(0.62, glowL))) glowL -= 0.01;

  return {
    '--glow': tone(0.62, glowL),
    '--middle': tone(0.55, Math.min(0.15, glowL)),
    '--edge': tone(0.5, 0.09),
    '--panel': tone(0.5, 0.12),
    '--track': tone(0.3, 0.34),
    '--border': tone(0.22, 0.47),
    '--dimmed': dimmed,
    '--progress': neutral ? '#e0e0e0' : hslToHex(accentHue, clamp(accentSat, 0.5, 0.9), 0.7),
  };
}

// ---- Reading the image ----

const cache = new Map(); // Each album has its own art URL, so the URL identifies the album.

/** Resolves to a palette, or null if there is no art or it can't be read. Never rejects. */
export function paletteFor(artUrl) {
  if (!artUrl) return Promise.resolve(null);
  if (!cache.has(artUrl)) {
    const reading = readPalette(artUrl).catch(() => {
      cache.delete(artUrl); // It may only be a bad connection, so allow another try.
      return null;
    });
    cache.set(artUrl, reading);
  }
  return cache.get(artUrl);
}

async function readPalette(artUrl) {
  const image = new Image();
  image.crossOrigin = 'anonymous';
  await new Promise((resolve, reject) => {
    image.onload = resolve;
    image.onerror = () => reject(new Error('Album art failed to load'));
    image.src = artUrl;
  });
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SAMPLE_SIZE;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(image, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
  return buildPalette(pickHues(context.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data));
}
