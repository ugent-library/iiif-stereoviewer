#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { fetchModel } = require('./fetch-model.js');

// DINOv2 small (Oquab et al., 2023), Apache-2.0
const MODEL = {
  name: 'image',
  file: 'dinov2-small.onnx',
  size: '88 MB',
  url: 'https://huggingface.co/Xenova/dinov2-small/resolve/c2bb04a51fab207c420665f1946016107bffc701/onnx/model.onnx',
  sha256: '83141175ec78b4ff9a2bb58a4c7c264ba0054d1c2e122e5a8114b79a8d4179ea',
};
const SIZE = 224, BATCH = 8;
const MEAN = [0.485, 0.456, 0.406], DEVIATION = [0.229, 0.224, 0.225];
const LIMIT = 0.5; // likeness from which scenes belong together
const MOST = 6;

const USAGE = `Usage: make-similar <collection.json>

Find similar scenes in a collection written by make-collection, by comparing the
thumbnails. Writes <collection>-similar.json, with the best matches first. Run
make-collection again to add them to the collection.
`;

const unit = v => {
  const length = Math.hypot(...v);
  return v.map(x => x / length);
};

// One vector per image: the summary of the model and the mean of its patches.
async function describe(sharp, ort, session, files) {
  const pixels = await Promise.all(files.map(f => sharp(f).greyscale().normalise().resize(SIZE, SIZE, { fit: 'fill' }).raw().toBuffer()));
  const area = SIZE * SIZE, input = new Float32Array(files.length * 3 * area);
  pixels.forEach((p, k) => {
    for (let c = 0; c < 3; c++) for (let i = 0; i < area; i++) input[(k * 3 + c) * area + i] = (p[i] / 255 - MEAN[c]) / DEVIATION[c];
  });
  const { last_hidden_state: { data, dims: [, tokens, width] } } = await session.run({ pixel_values: new ort.Tensor('float32', input, [files.length, 3, SIZE, SIZE]) });
  return files.map((_, k) => {
    const start = k * tokens * width, patches = new Float32Array(width);
    for (let t = 1; t < tokens; t++) for (let i = 0; i < width; i++) patches[i] += data[start + t * width + i];
    return [...unit(data.slice(start, start + width)), ...unit(patches)];
  });
}

async function main() {
  const [collection] = process.argv.slice(2);
  if (!collection) throw new Error(`wrong arguments\n\n${USAGE}`);
  const sharp = require('sharp'), ort = require('onnxruntime-node');
  const items = JSON.parse(fs.readFileSync(collection, 'utf8')).items.filter(i => i.thumbnail);
  const names = items.map(i => i.label.none[0]), files = items.map(i => path.join(path.dirname(collection), i.thumbnail[0].id));
  const session = await ort.InferenceSession.create(await fetchModel(MODEL), { logSeverityLevel: 3 });

  const vectors = [];
  for (let i = 0; i < files.length; i += BATCH) vectors.push(...await describe(sharp, ort, session, files.slice(i, i + BATCH)));
  // What all images share says nothing about likeness.
  const mean = vectors[0].map((_, i) => vectors.reduce((sum, v) => sum + v[i], 0) / vectors.length);
  const centered = vectors.map(v => unit(v.map((x, i) => x - mean[i])));

  const similar = {};
  centered.forEach((v, i) => {
    const best = centered.map((w, j) => [j === i ? 0 : v.reduce((sum, x, k) => sum + x * w[k], 0), names[j]])
      .filter(([score]) => score >= LIMIT).sort((a, b) => b[0] - a[0]).slice(0, MOST);
    if (best.length) similar[names[i]] = best.map(([, name]) => name);
  });
  const { dir, name } = path.parse(collection);
  fs.writeFileSync(path.join(dir, `${name}-similar.json`),
    `{\n${Object.entries(similar).map(([k, v]) => ` ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n')}\n}\n`);
  console.log(`${Object.keys(similar).length} of ${names.length} images have similar scenes`);
}

main().catch(error => {
  console.error(`make-similar: ${error.message}`);
  process.exitCode = 1;
});
