#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { parseArgs } = require('util');

const USAGE = `Usage: make-colors [--detail] [--from <name>] <directory> <collection.json> [name...]

Compute color layers for the images fetched with fetch-iiif, or only for the
named ones. A layer holds the difference between color and gray as a small JPEG,
where middle gray means no change. Existing layers are skipped. Run
make-collection afterwards to add the layers to the collection. With
--detail the model also looks at enlarged parts, which is slower. With --from
the named images get the colors of another image of the same photograph, such
as the glass plate of a faded print.

The optional file <collection>-tints.json next to the collection gives chosen
colors to parts of an image: points of the outline in percent of the scan, color
as a and b of CIE Lab, and tone as the range from 0 (dark) to 100 (light) it covers.
Draw the outlines on the left photo, the right one follows.
`;

const WIDTH = 1024;

async function makeLayer(sharp, tools, input, output, tints) {
  const { borrow, colorize, paint, readCard, ort, session, detail, source } = tools;
  const card = await readCard(sharp, input, 2048);
  const result = source ? await borrow(sharp, card, source.card, source) : await colorize(sharp, ort, session, card, { detail, tints });
  if (!result) throw new Error(`${path.parse(input).name} does not show the same photograph`);
  const { rects, colors } = result;

  const small = await readCard(sharp, input, WIDTH);
  const before = Buffer.from(small.data), scale = small.info.width / card.info.width;
  rects.forEach((r, i) => {
    const x = Math.round(r.x * scale), y = Math.round(r.y * scale);
    const w = Math.min(small.info.width - x, Math.round(r.w * scale)), h = Math.min(small.info.height - y, Math.round(r.h * scale));
    paint(small, { x, y, w, h }, colors[i], 1);
  });
  const layer = Buffer.alloc(before.length);
  for (let i = 0; i < layer.length; i += 3) {
    const luma = 0.299 * before[i] + 0.587 * before[i + 1] + 0.114 * before[i + 2];
    for (let c = 0; c < 3; c++) layer[i + c] = Math.max(0, Math.min(255, Math.round(128 + small.data[i + c] - luma)));
  }
  const { width, height } = small.info;
  await sharp(layer, { raw: { width, height, channels: 3 } })
    .blur(0.8).jpeg({ quality: 70, chromaSubsampling: '4:4:4', mozjpeg: true }).toFile(output);
}

async function main() {
  const { values: { detail, from }, positionals } = parseArgs({
    allowPositionals: true,
    options: { detail: { type: 'boolean' }, from: { type: 'string' } },
  });
  const [directory, collection, ...names] = positionals;
  if (!collection || (from && !names.length)) throw new Error(`wrong arguments\n\n${USAGE}`);
  const layers = path.join(path.dirname(collection), `${path.parse(collection).name}-color`);
  fs.mkdirSync(layers, { recursive: true });
  const listed = fs.readFileSync(path.join(directory, 'list.tsv'), 'utf8').split('\n').filter(Boolean).map(line => path.parse(line.split('\t')[0]).name);
  const unknown = [...names, ...(from ? [from] : [])].filter(name => !listed.includes(name));
  if (unknown.length) throw new Error(`not in the list: ${unknown.join(', ')}`);
  const todo = (names.length ? names : listed)
    .map(name => [name, path.join(directory, `${name}.jpg`), path.join(layers, `${name}.jpg`)])
    .filter(([, input, output]) => fs.existsSync(input) && !fs.existsSync(output));
  if (!todo.length) return console.log('Nothing to do');

  const chosen = path.join(path.dirname(collection), `${path.parse(collection).name}-tints.json`);
  const tints = fs.existsSync(chosen) ? JSON.parse(fs.readFileSync(chosen, 'utf8')) : {};
  const sharp = require('sharp'), ort = require('onnxruntime-node');
  const { colorize, openModel, paint, readCard } = require('./colorize.js');
  const { borrow } = require('./borrow.js');
  const tools = { detail, borrow, colorize, paint, readCard, ort, session: await openModel(ort) };
  if (from) {
    const card = await readCard(sharp, path.join(directory, `${from}.jpg`), 2048);
    tools.source = { card, ...await colorize(sharp, ort, tools.session, card, { detail, tints: tints[from] }) };
  }
  for (const [i, [name, input, output]] of todo.entries()) {
    const start = Date.now();
    await makeLayer(sharp, tools, input, output, tints[name]);
    console.log(`${i + 1}/${todo.length} ${name} ${((Date.now() - start) / 1000).toFixed(1)}s`);
  }
}

main().catch(error => {
  console.error(`make-colors: ${error.message}`);
  process.exitCode = 1;
});
