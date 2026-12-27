import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPalette, contrast, hslToHex, pickHues, rgbToHsl } from '../js/album-colors.js';

/** RGBA pixels from [hex, count] pairs. */
const pixels = (...areas) =>
  areas.flatMap(([hex, count]) =>
    Array(count).fill([1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).concat(255)).flat(),
  );
const hslOf = (hex) => rgbToHsl(...[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255));
const near = (actual, expected, tolerance) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);

test('picks the main hue and a distinct bright accent', () => {
  const hues = pickHues(pixels(['#1f7a92', 700], ['#8fd3d6', 700], ['#f4c64e', 60], ['#ffffff', 300]));
  near(hues.hue, 190, 12);
  near(hues.accentHue, 43, 5);
});

test('handles hues either side of red', () => {
  const { hue } = pickHues(pixels(['#c0102a', 500], ['#c02a10', 500]));
  assert.ok(hue > 345 || hue < 15, `hue ${hue}`);
});

test('black, white and grey covers get a grey theme', () => {
  for (const areas of [[['#000000', 100]], [['#ffffff', 100]], [['#111111', 50], ['#8a8a8a', 50]]]) {
    const hues = pickHues(pixels(...areas));
    assert.equal(hues.neutral, true);
    const palette = buildPalette(hues);
    for (const colour of Object.values(palette)) assert.equal(hslOf(colour).chroma, 0);
  }
});

test('every hue keeps fixed lightness and readable text', () => {
  for (let hue = 0; hue < 360; hue += 5) {
    for (const sat of [0.1, 0.5, 1]) {
      const p = buildPalette({ hue, sat, accentHue: hue, accentSat: sat });
      for (const surface of ['--glow', '--middle', '--edge', '--panel']) {
        assert.ok(contrast('#ffffff', p[surface]) >= 7, `current line on ${surface}, hue ${hue}`);
        assert.ok(contrast('#fff6f0', p[surface]) >= 4.5, `titles on ${surface}, hue ${hue}`);
        assert.ok(contrast(p['--dimmed'], p[surface]) >= 4.5, `dimmed text on ${surface}, hue ${hue}`);
        assert.ok(hslOf(p[surface]).s < 0.7, `${surface} is neon at hue ${hue}`);
      }
      assert.ok(hslOf(p['--glow']).l <= 0.275);
      near(hslOf(p['--panel']).l, 0.12, 0.01);
      near(hslOf(p['--progress']).l, 0.7, 0.01);
    }
  }
});

test('hslToHex and contrast', () => {
  assert.equal(hslToHex(0, 1, 0.5), '#ff0000');
  near(contrast('#000000', '#ffffff'), 21, 0.001);
});
