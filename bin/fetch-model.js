'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

const CACHE = path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'iiif-stereoviewer');

// Path of a model, downloaded on first use.
async function fetchModel({ name, file: base, size, url, sha256 }) {
  const file = path.join(CACHE, base);
  if (fs.existsSync(file)) return file;
  console.error(`Downloading the ${name} model (${size}) to ${file}`);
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

module.exports = { fetchModel };
