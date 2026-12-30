#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const USAGE = `Usage: make-corrections <collection.json> <document.md>

Write the tables of notes in the document with corrections for the catalogue,
under "Notes with another meaning" and "Spelling". Reads
<collection>-corrections.tsv, -variants.tsv and -plates.tsv, see make-linked-data.
`;
const HEADINGS = { meaning: 'Notes with another meaning', spelling: 'Spelling' };

function main() {
  const [collection, file] = process.argv.slice(2);
  if (!file) throw new Error(`wrong arguments\n\n${USAGE}`);
  const { dir, name } = path.parse(collection);
  const rows = suffix => fs.readFileSync(path.join(dir, name + suffix), 'utf8').split('\n').filter(Boolean).map(line => line.split('\t'));
  const records = new Map([...rows('-variants.tsv').map(r => [r[0], r[2]]), ...rows('-plates.tsv').map(r => [r[0], r[1]])]);
  const cell = text => text.replace(/\|/g, '\\|');

  let text = fs.readFileSync(file, 'utf8');
  for (const [difference, heading] of Object.entries(HEADINGS)) {
    const table = rows('-corrections.tsv').filter(r => r[1] === difference)
      .map(([plate, , catalogue, reading]) => `| [${plate}](https://lib.ugent.be/catalog/${records.get(plate)}) | ${cell(catalogue)} | ${cell(reading)} |\n`).join('');
    const pattern = new RegExp(`(## ${heading}\n\n\\| Plate .*\n\\|[-|]*\n)(?:\\|.*\n)*`);
    if (!pattern.test(text)) throw new Error(`no table under "${heading}" in ${file}`);
    text = text.replace(pattern, (_, head) => head + table);
  }
  fs.writeFileSync(file, text);
}

try {
  main();
} catch (error) {
  console.error(`make-corrections: ${error.message}`);
  process.exitCode = 1;
}
