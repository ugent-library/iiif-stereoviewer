'use strict';

const RADIUS = 6; // reach in pixels over which a mask follows the outlines
const EDGE = 0.002; // tone variance that counts as an outline

// Mean over a square window.
function boxMean(source, size, r) {
  let from = source;
  for (const [line, step] of [[size, 1], [1, size]]) {
    const to = new Float32Array(from.length);
    for (let i = 0; i < size; i++) {
      let sum = 0, count = 0;
      for (let k = -r; k < size; k++) {
        if (k + r < size) { sum += from[i * line + (k + r) * step]; count++; }
        if (k - r - 1 >= 0) { sum -= from[i * line + (k - r - 1) * step]; count--; }
        if (k >= 0) to[i * line + k * step] = sum / count;
      }
    }
    from = to;
  }
  return from;
}

// Guided filter (He et al., 2010): moves the border of the mask to the outlines of the photo.
function snap(mask, tone, size) {
  const mean = v => boxMean(v, size, RADIUS), times = (a, b) => a.map((v, i) => v * b[i]);
  const mt = mean(tone), mm = mean(mask), tt = mean(times(tone, tone)), tm = mean(times(tone, mask));
  const slope = mt.map((v, i) => (tm[i] - v * mm[i]) / (tt[i] - v * v + EDGE));
  const offset = mm.map((v, i) => v - slope[i] * mt[i]);
  const s = mean(slope), o = mean(offset);
  return tone.map((v, i) => Math.max(0, Math.min(1, s[i] * v + o[i])));
}

// Lays chosen colors over the guessed ones, in place. Tones run from 0 (black) to 100 (white).
// Points are in percent of the scan, only areas inside rect are used.
async function applyTints(sharp, [a, b], size, tones, rect, scan, tints) {
  const tone = Float32Array.from(tones, v => v / 100);
  for (const { color, tone: [low, high] = [0, 100], points } of tints) {
    const path = points.map(([x, y]) => `${(x / 100 * scan.width - rect.x) * size / rect.w},${(y / 100 * scan.height - rect.y) * size / rect.h}`).join(' ');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="100%" height="100%"/><polygon points="${path}" fill="#fff" fill-rule="evenodd"/></svg>`;
    const drawn = await sharp(Buffer.from(svg)).removeAlpha().extractChannel(0).raw().toBuffer();
    if (!drawn.some(v => v)) continue;
    const mask = snap(Float32Array.from(drawn, v => v / 255), tone, size);
    for (let i = 0; i < mask.length; i++) {
      const soft = v => Math.max(0, Math.min(1, v));
      const share = mask[i] * soft((tones[i] - low) / 8 + (low ? 0.5 : 1)) * soft((high - tones[i]) / 8 + (high < 100 ? 0.5 : 1));
      // Color fades in deep shadow and bright light. Some of the guess stays, so areas are not even.
      const fade = 0.55 + 0.45 * soft(tones[i] / 25) * soft((110 - tones[i]) / 45);
      a[i] += 0.8 * share * (color[0] * fade - a[i]);
      b[i] += 0.8 * share * (color[1] * fade - b[i]);
    }
  }
}

module.exports = { applyTints };
