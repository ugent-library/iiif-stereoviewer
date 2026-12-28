#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const USAGE = `Usage: fetch-iiif [--delay <seconds>] <list.tsv> <directory>

Download the full size image of every line in a tab separated list of
file name and IIIF manifest URL. Existing files are skipped, so an interrupted
run can be started again. The default delay between records is 10 seconds.
`;

const sleep = ms => new Promise(done => setTimeout(done, ms));

async function get(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error(`${response.status} for ${url.slice(0, 100)}`);
  return response;
}

async function download(manifestUrl, file) {
  const manifest = await (await get(manifestUrl)).json();
  const body = manifest.items[0].items[0].items[0].body;
  const service = body.service[0].id || body.service[0]['@id'];
  const data = Buffer.from(await (await get(`${service}/full/full/0/default.jpg`)).arrayBuffer());
  if (data[0] !== 0xff || data[1] !== 0xd8 || data.at(-2) !== 0xff || data.at(-1) !== 0xd9) throw new Error('incomplete or invalid JPEG');
  fs.writeFileSync(`${file}.part`, data);
  fs.renameSync(`${file}.part`, file);
}

async function main() {
  const args = process.argv.slice(2);
  let delay = 10;
  if (args[0] === '--delay') delay = Number(args.splice(0, 2)[1]);
  if (args.length !== 2 || !(delay >= 0)) throw new Error(`wrong arguments\n\n${USAGE}`);
  const [list, directory] = args;
  const todo = fs.readFileSync(list, 'utf8').split('\n').filter(Boolean).map(line => line.split('\t'))
    .filter(([name]) => !fs.existsSync(path.join(directory, name)));
  let failed = 0, inARow = 0;
  for (const [i, [name, url]] of todo.entries()) {
    const start = Date.now();
    try {
      await download(url, path.join(directory, name));
      inARow = 0;
      console.log(`${i + 1}/${todo.length} ${name}`);
    } catch (error) {
      failed++;
      console.error(`${i + 1}/${todo.length} ${name} failed: ${error.message}`);
      if (++inARow === 5) throw new Error('stopped after 5 failures in a row');
    }
    if (i < todo.length - 1) await sleep(Math.max(0, delay * 1000 - (Date.now() - start)));
  }
  console.log(`${todo.length - failed} downloaded, ${failed} failed`);
  if (failed) process.exitCode = 1;
}

main().catch(error => {
  console.error(`fetch-iiif: ${error.message}`);
  process.exitCode = 1;
});
