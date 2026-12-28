#!/usr/bin/env node
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { parseArgs } = require('util');
const Stereo = require('../stereo.js');
const { applyTints } = require('./tint.js');

// DDColor (Kang et al., ICCV 2023), Apache-2.0
const MODEL = {
  file: 'ddcolor-artistic-512-mixed.onnx',
  url: 'https://huggingface.co/irhamtri/ddcolor-onnx/resolve/69aab83e33f971e8683940681d307b9c71078911/ddcolor-artistic-512-mixed.onnx',
  sha256: '57976ad3000f7028a63b0cdef433a369e8dadbaee93af48db510923e1d83c808',
};
const CACHE = path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'iiif-stereoviewer');
const SIZE = 512;
const WEAK = 6; // mean chroma below which a photo counts as nearly gray
const BLUR = 1.6;
const TRIM = 0.025, PART = 0.6; // border left out and size of the enlarged parts, for --detail
const STRONG = 28; // chroma that detailed colors do not pass

const USAGE = `Usage: colorize [options] <card> [output]

Guess colors for the two photos on a stereo card. The mount is left as is.
The default output is <card>-color.jpg.

Options:
  -s, --saturation <number> color strength (default: 1)
  --detail                  look at enlarged parts as well, slower
  -h, --help                show this help
`;

async function fetchModel() {
  const { url, sha256 } = MODEL;
  const file = path.join(CACHE, MODEL.file);
  if (fs.existsSync(file)) return file;
  console.error(`Downloading the color model (470 MB) to ${file}`);
  fs.mkdirSync(CACHE, { recursive: true });
  const response = await fetch(url);
  if (!response.ok) throw new Error(`download failed: ${response.status} ${response.statusText}`);
  const part = `${file}.${process.pid}.part`;
  const hash = crypto.createHash('sha256');
  try {
    await pipeline(Readable.fromWeb(response.body), async function* (chunks) {
      for await (const chunk of chunks) { hash.update(chunk); yield chunk; }
    }, fs.createWriteStream(part));
    if (hash.digest('hex') !== sha256) throw new Error('the downloaded model has the wrong checksum');
    fs.renameSync(part, file);
  } finally {
    fs.rmSync(part, { force: true });
  }
  return file;
}

// --- Color: sRGB in 0..1 and CIE Lab (D65) ---

const toLinear = v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
const toGamma = v => v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
const LINEAR = Float32Array.from({ length: 256 }, (_, i) => toLinear(i / 255));

function lightness(r, g, b) {
  const y = 0.2126 * LINEAR[r] + 0.7152 * LINEAR[g] + 0.0722 * LINEAR[b];
  return y > 0.008856 ? 116 * Math.cbrt(y) - 16 : 903.3 * y;
}

function labToRgb(L, a, b) {
  const inverse = t => t > 0.206893 ? t ** 3 : (t - 16 / 116) / 7.787;
  const fy = (L + 16) / 116;
  const x = 0.95047 * inverse(fy + a / 500), y = inverse(fy), z = 1.08883 * inverse(fy - b / 200);
  return [
    3.2406 * x - 1.5372 * y - 0.4986 * z,
    -0.9689 * x + 1.8758 * y + 0.0415 * z,
    0.0557 * x - 0.2040 * y + 1.0570 * z,
  ].map(v => Math.max(0, Math.min(1, toGamma(Math.max(0, v)))));
}

// --- Images ---

function sample(data, w, h, x, y) {
  x = Math.max(0, Math.min(w - 1, x));
  y = Math.max(0, Math.min(h - 1, y));
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
  return (data[y0 * w + x0] * (1 - fx) + data[y0 * w + x1] * fx) * (1 - fy)
       + (data[y1 * w + x0] * (1 - fx) + data[y1 * w + x1] * fx) * fy;
}

async function gray(sharp, card, rect, w, h, blur) {
  const image = sharp(card.data, { raw: card.info })
    .extract({ left: rect.x, top: rect.y, width: rect.w, height: rect.h })
    .resize(w, h, { fit: 'fill' });
  const { data } = await (blur ? image.blur(blur) : image).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) rgba.set(data.subarray(i * 3, i * 3 + 3), i * 4);
  return { ...Stereo.toGray(rgba, w, h), rgb: data };
}

// Returns the a and b channels at SIZE x SIZE. Faded prints are stretched to full contrast first.
async function predict(ort, session, image) {
  const n = SIZE * SIZE;
  const L = new Float32Array(n);
  for (let i = 0; i < n; i++) L[i] = lightness(image.rgb[i * 3], image.rgb[i * 3 + 1], image.rgb[i * 3 + 2]);
  const low = Stereo.percentile(L, 0.005), high = Math.max(low + 1, Stereo.percentile(L, 0.995));
  const input = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    const v = labToRgb(Math.max(0, Math.min(100, 100 * (L[i] - low) / (high - low))), 0, 0)[1];
    input[i] = input[n + i] = input[2 * n + i] = v;
  }
  const result = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, SIZE, SIZE]) });
  const ab = result[session.outputNames[0]].data;
  return [ab.slice(0, n), ab.slice(n, 2 * n)];
}

const ramp = (from, to, v) => {
  const t = Math.max(0, Math.min(1, (v - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

// Calm colors from the photo without its dark border. Dark things, mostly clothes,
// take theirs from enlarged parts, where the model sees more detail.
async function predictDetail(sharp, ort, session, card, rect) {
  const part = (x, y, size) => ({
    x: Math.round(rect.x + x * rect.w), y: Math.round(rect.y + y * rect.h), w: Math.round(size * rect.w), h: Math.round(size * rect.h),
  });
  const look = async (box, blur) => {
    const image = await gray(sharp, card, box, SIZE, SIZE, blur);
    return { box, image, ab: await predict(ort, session, image) };
  };
  const near = 1 - TRIM - PART, whole = await look(part(TRIM, TRIM, 1 - 2 * TRIM)), parts = [];
  for (const [x, y] of [[TRIM, TRIM], [near, TRIM], [TRIM, near], [near, near]]) parts.push(await look(part(x, y, PART)));
  const tones = await gray(sharp, card, rect, SIZE, SIZE, BLUR);
  const place = (box, px, py) => [(px - box.x) / box.w, (py - box.y) / box.h];
  const at = (channel, [u, v]) => sample(channel, SIZE, SIZE, u * SIZE - 0.5, v * SIZE - 0.5);
  const out = [new Float32Array(SIZE * SIZE), new Float32Array(SIZE * SIZE)];
  for (let y = 0, i = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++, i++) {
      const px = rect.x + (x + 0.5) * rect.w / SIZE, py = rect.y + (y + 0.5) * rect.h / SIZE;
      const p = place(whole.box, px, py), sum = [0, 0];
      let total = 0;
      for (const { box, ab } of parts) {
        const [u, v] = place(box, px, py);
        const weight = ramp(0, 0.3, Math.min(u, 1 - u, v, 1 - v));
        if (!weight) continue;
        total += weight;
        for (let c = 0; c < 2; c++) sum[c] += weight * at(ab[c], [u, v]);
      }
      const dark = 1 - ramp(36, 56, lightness(...tones.rgb.subarray(3 * i, 3 * i + 3)));
      const share = 0.9 * dark * Math.min(1, total);
      const [a, b] = sum.map((s, c) => (1 - share) * at(whole.ab[c], p) + (total ? share * s / total : 0));
      const k = Math.cbrt(1 + (Math.hypot(a, b) / STRONG) ** 3);
      out[0][i] = a / k;
      out[1][i] = b / k;
    }
  }
  return out;
}

function chroma(colors) {
  let sum = 0;
  for (const [a, b] of colors) for (let i = 0; i < a.length; i++) sum += Math.hypot(a[i], b[i]) / a.length;
  return sum / colors.length;
}

// Gives matching points the same color, so both eyes agree. Where the left photo
// has no counterpart the right photo keeps its own colors.
function matchColors(leftGray, rightGray, left, right) {
  const m = Stereo.align(leftGray, rightGray);
  if (!m.matches) return false;
  const { w, h } = rightGray;
  const k = 1 + m.scale, q = m.angle, det = k * k + q * q;

  // The left photo resampled into the frame of the right photo.
  const warped = { data: new Float32Array(w * h), w, h };
  const px = new Float32Array(w * h), py = new Float32Array(w * h);
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      const u = x / w - m.tx, v = y / w - m.ty;
      px[i] = w * (k * u + q * v) / det;
      py[i] = w * (k * v - q * u) / det;
      warped.data[i] = sample(leftGray.data, w, h, px[i], py[i]);
    }
  }
  const shift = Stereo.disparity(rightGray, warped, -m.far * w, -m.near * w);

  const feather = 0.03 * w;
  const out = [new Float32Array(SIZE * SIZE), new Float32Array(SIZE * SIZE)];
  for (let y = 0, i = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++, i++) {
      const gx = x * w / SIZE, gy = y * h / SIZE;
      const lx = sample(px, w, h, gx, gy) - sample(shift, w, h, gx, gy), ly = sample(py, w, h, gx, gy);
      const inside = Math.min(lx, w - 1 - lx, ly + feather, h - 1 - ly + feather);
      const weight = Math.max(0, Math.min(1, inside / feather));
      for (let c = 0; c < 2; c++) {
        out[c][i] = right[c][i] * (1 - weight) + weight * sample(left[c], SIZE, SIZE, lx * SIZE / w, ly * SIZE / h);
      }
    }
  }
  right[0] = out[0];
  right[1] = out[1];
  return true;
}

function paint(card, rect, [a, b], saturation) {
  const { data, info } = card;
  for (let y = 0; y < rect.h; y++) {
    for (let x = 0; x < rect.w; x++) {
      const i = ((rect.y + y) * info.width + rect.x + x) * info.channels;
      const u = (x + 0.5) * SIZE / rect.w - 0.5, v = (y + 0.5) * SIZE / rect.h - 0.5;
      const rgb = labToRgb(lightness(data[i], data[i + 1], data[i + 2]),
        saturation * sample(a, SIZE, SIZE, u, v), saturation * sample(b, SIZE, SIZE, u, v));
      for (let c = 0; c < 3; c++) data[i + c] = Math.round(rgb[c] * 255);
    }
  }
}

function readCard(sharp, input, width) {
  return sharp(input).rotate().resize(width, null, { withoutEnlargement: true }).toColourspace('srgb').removeAlpha().raw()
    .toBuffer({ resolveWithObject: true });
}

async function openModel(ort) {
  return ort.InferenceSession.create(await fetchModel(), { logSeverityLevel: 3 });
}

// Returns the frames of the two photos and their predicted colors.
async function colorize(sharp, ort, session, card, { detail = false, tints = [] } = {}) {
  const { width, height } = card.info;
  const w = Math.min(700, width);
  const whole = await gray(sharp, card, { x: 0, y: 0, w: width, h: height }, w, Math.round(w * height / width));
  const found = Stereo.findPhotos(whole);
  if (!found.detected) console.error('No separate photos found, using the left and right half.');
  const up = width / w;
  const rects = [found.left, found.right].map(r => {
    const x = Math.floor(r.x * up), y = Math.floor(r.y * up);
    return { x, y, w: Math.min(width - x, Math.round(r.w * up)), h: Math.min(height - y, Math.round(r.h * up)) };
  });

  const guess = async blur => {
    const colors = [];
    for (const rect of rects) colors.push(await predict(ort, session, await gray(sharp, card, rect, SIZE, SIZE, blur)));
    return colors;
  };
  let colors = [];
  if (detail) for (const rect of rects) colors.push(await predictDetail(sharp, ort, session, card, rect));
  else colors = await guess();
  // Sharp grain can make the model leave a photo gray. A slight blur often helps.
  if (!detail && chroma(colors) < WEAK) {
    const retry = await guess(BLUR);
    if (chroma(retry) > chroma(colors)) colors = retry;
  }

  if (tints.length) for (const [i, rect] of rects.entries()) {
    const { rgb } = await gray(sharp, card, rect, SIZE, SIZE);
    const L = Float32Array.from({ length: SIZE * SIZE }, (_, k) => lightness(rgb[3 * k], rgb[3 * k + 1], rgb[3 * k + 2]));
    const low = Stereo.percentile(L, 0.005), high = Math.max(low + 1, Stereo.percentile(L, 0.995));
    const tones = L.map(v => Math.max(0, Math.min(100, 100 * (v - low) / (high - low))));
    await applyTints(sharp, colors[i], SIZE, tones, rect, card.info, tints);
  }

  const gw = Math.min(600, rects[0].w), gh = Math.round(gw * rects[0].h / rects[0].w);
  const [lg, rg] = await Promise.all(rects.map(r => gray(sharp, card, r, gw, gh)));
  if (!matchColors(lg, rg, ...colors)) console.error('Could not align the photos, their colors may differ.');
  return { rects, colors };
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      saturation: { type: 'string', short: 's', default: '1' },
      detail: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) return void process.stdout.write(USAGE);
  const [input, output = input && input.replace(/\.[^./\\]*$/, '') + '-color.jpg'] = positionals;
  const saturation = Number(values.saturation);
  if (!input || positionals.length > 2) throw new Error(`expected a card and at most one output\n\n${USAGE}`);
  if (!(saturation >= 0)) throw new Error('saturation must be a number of 0 or more');
  if (path.resolve(input) === path.resolve(output)) throw new Error('the output would overwrite the card');

  let sharp, ort;
  try {
    sharp = require('sharp');
    ort = require('onnxruntime-node');
  } catch (error) {
    throw new Error(`run "npm install" first (${error.message.split('\n')[0]})`);
  }

  const card = await readCard(sharp, input);
  const session = await openModel(ort);
  const { rects, colors } = await colorize(sharp, ort, session, card, { detail: values.detail });

  rects.forEach((rect, i) => paint(card, rect, colors[i], saturation));
  await sharp(card.data, { raw: card.info }).jpeg({ quality: 93, chromaSubsampling: '4:4:4' }).toFile(output);
  console.log(output);
}

module.exports = { readCard, openModel, colorize, paint };

if (require.main === module) main().catch(error => {
  console.error(`colorize: ${error.message}`);
  process.exitCode = 1;
});
