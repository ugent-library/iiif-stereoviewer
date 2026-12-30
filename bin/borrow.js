'use strict';

const Stereo = require('../stereo.js');
const { SIZE, frames, gray, lightness, sample } = require('./colorize.js');

const WIDTH = 600;
const SCALES = [0.84, 0.88, 0.92, 0.96, 1]; // size of the source photo relative to the card
const MATCHES = 40; // fewer matching points than this is another photograph

async function mirror(sharp, { data, info }) {
  return sharp(data, { raw: info }).flop().raw().toBuffer({ resolveWithObject: true });
}

// The photo of the source that fits best on a photo of the card, and how.
async function findMatch(sharp, card, rect, sources) {
  const w = WIDTH, h = Math.round(w * rect.h / rect.w);
  const target = await gray(sharp, card, rect, w, h);
  let best = null;
  for (const source of sources) {
    for (const [side, r] of source.rects.entries()) {
      for (const scale of SCALES) {
        const sw = Math.round(scale * w * r.w / rect.w), sh = Math.round(scale * w * r.h / rect.w);
        const fit = Stereo.align(await gray(sharp, source.card, r, sw, sh), target);
        const score = fit.matches / (fit.near - fit.far);
        if (fit.matches >= MATCHES && (!best || score > best.score)) best = { score, fit, source, side, w, h, sw, sh };
      }
    }
  }
  return best;
}

// Gives the photos on a card the colors of another scan of the same photographs,
// which may be mirrored. Where the card is lighter than the source the colors are
// weaker, or faded shadows would turn bright.
async function borrow(sharp, card, sourceCard, { rects: sourceRects, colors: sourceColors }) {
  const rects = await frames(sharp, card);
  const flopped = await mirror(sharp, sourceCard);
  const sources = [
    { card: sourceCard, rects: sourceRects },
    { card: flopped, rects: sourceRects.map(r => ({ ...r, x: sourceCard.info.width - r.x - r.w })), mirrored: true },
  ];
  const tone = async (from, rect) => {
    const { rgb } = await gray(sharp, from, rect, SIZE, SIZE, 1.6);
    return Float32Array.from({ length: SIZE * SIZE }, (_, i) => lightness(rgb[3 * i], rgb[3 * i + 1], rgb[3 * i + 2]));
  };

  const colors = [];
  for (const rect of rects) {
    const match = await findMatch(sharp, card, rect, sources);
    if (!match) return null;
    const { fit, source, side, w, h, sw, sh } = match;
    const to = await tone(card, rect), from = await tone(source.card, source.rects[side]);
    const k = 1 + fit.scale, q = fit.angle, det = k * k + q * q;
    const out = [new Float32Array(SIZE * SIZE), new Float32Array(SIZE * SIZE)];
    for (let y = 0, i = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++, i++) {
        const u = (x + 0.5) * w / SIZE / sw - fit.tx, v = (y + 0.5) * h / SIZE / sw - fit.ty;
        const px = (k * u + q * v) / det * SIZE - 0.5, py = (k * v - q * u) / det * SIZE * sw / sh - 0.5;
        const weight = Math.min(1, sample(from, SIZE, SIZE, px, py) / Math.max(1, to[i]));
        const cx = source.mirrored ? SIZE - 1 - px : px;
        for (let c = 0; c < 2; c++) out[c][i] = weight * sample(sourceColors[side][c], SIZE, SIZE, cx, py);
      }
    }
    colors.push(out);
  }
  return { rects, colors };
}

module.exports = { borrow };
