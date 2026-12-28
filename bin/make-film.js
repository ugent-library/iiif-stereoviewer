#!/usr/bin/env node
'use strict';

const { spawn, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { parseArgs } = require('util');

const USAGE = `Usage: make-film [options] <film.json> <output.mp4>

Make a video from the images of a collection. An interrupted run continues
where it stopped, from the frames in ~/.cache/iiif-stereoviewer.

  -m, --music <file>     add this recording, with the credit from the film file
  -i, --images <dir>     directory with scans, default images/china. Scans that
                         are not there come from the library
  -f, --frames <list>    only write these frames as JPEG, like 300,1200
  -j, --jobs <number>    number of browsers that work together, default 4
  -h, --help             show this help

Needs ffmpeg and Chrome. Set CHROME to the program if it is not found.
`;

const ROOT = path.join(__dirname, '..');
const CACHE = path.join(os.homedir(), '.cache', 'iiif-stereoviewer');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg' };
const FPS = 30;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const browsers = new Set();

function findChrome() {
  const names = [process.env.CHROME, 'google-chrome', 'chromium', 'chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
  const found = names.find(name => name && !spawnSync(name, ['--version'], { stdio: 'ignore' }).error);
  if (!found) throw new Error('Chrome not found, set CHROME to the program');
  return found;
}

// Serves the viewer on this computer only, with the scans under /scans/.
async function serve(images) {
  const server = http.createServer((request, response) => {
    const name = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    const [base, file] = name.startsWith('/scans/') ? [images, name.slice(7)] : [ROOT, name === '/' ? 'index.html' : name.slice(1)];
    const full = path.resolve(base, file);
    if (!full.startsWith(path.resolve(base) + path.sep) || !fs.statSync(full, { throwIfNoEntry: false })?.isFile()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'Content-Type': TYPES[path.extname(full)] || 'application/octet-stream', 'Content-Length': fs.statSync(full).size });
    fs.createReadStream(full).pipe(response);
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  return server;
}

// Starts a browser and returns a function that evaluates code in its page.
async function openBrowser(chrome, profile) {
  fs.rmSync(profile, { recursive: true, force: true });
  const child = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--enable-unsafe-swiftshader', '--no-first-run', '--window-size=1366,768', 'about:blank'], { stdio: 'ignore' });
  let send;
  const run = async expression => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error((exceptionDetails.exception?.description || exceptionDetails.text).split('\n')[0].replace(/^Error: /, ''));
    return result.value;
  };
  run.open = url => send('Page.navigate', { url });
  run.kill = () => child.kill();
  run.close = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const closed = new Promise(resolve => child.once('exit', resolve));
      // Chrome writes to its profile until it has closed itself
      send?.('Browser.close').catch(() => {});
      const timer = setTimeout(() => child.kill(), send ? 5000 : 0);
      await closed;
      clearTimeout(timer);
    }
    browsers.delete(run);
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
  browsers.add(run);

  let port;
  for (let i = 0; i < 100 && !port; i++) {
    await sleep(200);
    try { port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch {}
  }
  if (!port) throw new Error('Chrome does not start');
  const tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const socket = new WebSocket(tabs.find(tab => tab.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error('no connection to Chrome')); });
  const waiting = new Map();
  let id = 0;
  socket.onmessage = event => {
    const { id, result, error } = JSON.parse(event.data);
    if (!waiting.has(id)) return;
    const { resolve, reject } = waiting.get(id);
    waiting.delete(id);
    if (error) reject(new Error(error.message)); else resolve(result);
  };
  socket.onclose = () => waiting.forEach(({ reject }) => reject(new Error('Chrome stopped')));
  send = (method, params) => new Promise((resolve, reject) => {
    waiting.set(++id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  return run;
}

async function until(run, expression, what) {
  for (let i = 0; i < 400; i++) {
    if (await run(expression)) return;
    await sleep(150);
  }
  throw new Error(`waited too long for ${what}`);
}

async function openFilm(run, address, film, music) {
  await run.open(`${address}/?collection=${encodeURIComponent(film.collection)}`);
  await until(run, "document.readyState === 'complete' && typeof state === 'object' && $('items').children.length > 0", 'the collection');
  // Prefer the scans on this computer
  await run(`(() => {
    const get = window.fetch;
    window.fetch = async (url, options) => {
      if (window.scan && String(url).includes('/iiif/2')) {
        const local = await get('/scans/' + window.scan + '.jpg');
        if (local.ok) return local;
      }
      return get(url, options);
    };
  })()`);
  await run(fs.readFileSync(path.join(ROOT, 'film', 'film.js'), 'utf8'));
  await run("state.color || $('color').click()");
  return run(`Film.start(${JSON.stringify(film)}, ${Boolean(music)})`);
}

async function loadScene(run, n, image) {
  const name = JSON.stringify(image);
  await run("setMode('smooth')");
  await run(`(() => {
    window.scan = ${name};
    const item = [...$('items').querySelectorAll('a')].find(a => a.textContent === ${name});
    if (!item) throw new Error(${name} + ' is not in the collection');
    item.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  })()`);
  await sleep(300);
  await until(run, "$('busy').hidden", image);
  await sleep(300);
  if (!await run(`$('items').querySelector('[aria-current]')?.textContent === ${name}`)) throw new Error(`${image} did not open`);
  if (!await run(`Film.add(${n})`)) console.log(`${image} has no colors`);
  await run("setMode('crop')");
}

// Takes stretches of frames until none are left.
async function work(run, stretches, fileOf, done) {
  const have = new Set();
  for (let list; (list = stretches.shift());) {
    for (const i of list) {
      const wanted = await run(`Film.needed(${i})`);
      for (const n of [...have]) {
        if (wanted.some(([k]) => k === n)) continue;
        await run(`Film.drop(${n})`);
        have.delete(n);
      }
      for (const [n, image] of wanted) {
        if (have.has(n)) continue;
        await loadScene(run, n, image);
        have.add(n);
      }
      const data = await run(`Film.frame(${i})`), file = fileOf(i);
      fs.writeFileSync(`${file}.tmp`, Buffer.from(data.split(',')[1], 'base64'));
      fs.renameSync(`${file}.tmp`, file);
      done();
    }
  }
}

function encode(frames, film, music, total, output) {
  const seconds = total / FPS, input = ['-framerate', String(FPS), '-i', path.join(frames, '%04d.jpg')], sound = [];
  if (music) {
    const { start = 0, gain = 0, credit } = film.music;
    input.push('-ss', String(start), '-t', String(seconds), '-i', music);
    sound.push('-map', '0:v', '-map', '1:a', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
      '-af', `afade=t=in:d=1.5,afade=t=out:st=${seconds - 6}:d=6:curve=qsin,volume=${gain}dB,alimiter=limit=0.84:level=false`,
      '-metadata', `comment=${credit.join(' - ')}`);
  }
  const { status, error } = spawnSync('ffmpeg', ['-y', '-v', 'error', ...input, ...sound, '-c:v', 'libx264', '-crf', '20', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart', '-metadata', `title=${film.title.join(' ')}`, output], { stdio: 'inherit' });
  if (error || status) throw new Error(error ? 'ffmpeg not found' : 'ffmpeg failed');
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      music: { type: 'string', short: 'm' },
      images: { type: 'string', short: 'i', default: path.join(ROOT, 'images', 'china') },
      frames: { type: 'string', short: 'f' },
      jobs: { type: 'string', short: 'j', default: '4' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) return console.log(USAGE);
  const [source, output] = positionals, jobs = Number(values.jobs), only = values.frames?.split(',').map(Number);
  if (positionals.length !== 2 || !(jobs >= 1) || only?.some(i => !Number.isInteger(i) || i < 0)) throw new Error(`wrong arguments\n\n${USAGE}`);
  if (typeof WebSocket === 'undefined') throw new Error('needs Node.js 22 or newer');
  if (values.music) fs.accessSync(values.music);
  if (!only && spawnSync('ffmpeg', ['-version']).error) throw new Error('ffmpeg not found');

  const chrome = findChrome(), film = JSON.parse(fs.readFileSync(source, 'utf8'));
  // A change in the film gets its own frames
  const key = crypto.createHash('sha256').update(JSON.stringify([film, Boolean(values.music)]))
    .update(fs.readFileSync(path.join(ROOT, 'film', 'film.js'))).digest('hex').slice(0, 12);
  const directory = path.join(CACHE, `film-${key}`);
  fs.mkdirSync(directory, { recursive: true });
  const stem = output.replace(/\.\w+$/, '');
  const fileOf = i => only ? `${stem}-${String(i).padStart(4, '0')}.jpg` : path.join(directory, `${String(i).padStart(4, '0')}.jpg`);

  const server = await serve(values.images), address = `http://127.0.0.1:${server.address().port}`;
  let total, made = 0, todo;
  const count = () => { made++; if (made % 100 === 0 || made === todo.length) console.log(`${made}/${todo.length} frames`); };
  const stretches = [];
  const started = Date.now();
  try {
    const run = await openBrowser(chrome, path.join(directory, 'browser-0'));
    total = await openFilm(run, address, film, values.music);
    if (only?.some(i => i >= total)) throw new Error(`the film has ${total} frames`);
    todo = (only || Array.from({ length: total }, (_, i) => i)).filter(i => only || !fs.existsSync(fileOf(i)));
    const size = Math.ceil(todo.length / (jobs * 3));
    for (let i = 0; i < todo.length; i += size) stretches.push(todo.slice(i, i + size));
    const others = Array.from({ length: Math.min(jobs, stretches.length) - 1 }, async (_, k) => {
      const other = await openBrowser(chrome, path.join(directory, `browser-${k + 1}`));
      await openFilm(other, address, film, values.music);
      await work(other, stretches, fileOf, count);
      await other.close();
    });
    await Promise.all([work(run, stretches, fileOf, count).then(run.close), ...others]);
  } finally {
    await Promise.all([...browsers].map(run => run.close()));
    server.closeAllConnections();
    server.close();
    if (!fs.readdirSync(directory).length) fs.rmdirSync(directory);
  }
  if (!only) {
    encode(directory, film, values.music, total, output);
    fs.rmSync(directory, { recursive: true });
  }
  console.log(`${only ? `${stem}-*.jpg` : output} in ${Math.round((Date.now() - started) / 1000)}s`);
}

process.on('exit', () => browsers.forEach(run => run.kill()));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(1));

main().catch(error => {
  console.error(`make-film: ${error.message}`);
  process.exit(1);
});
