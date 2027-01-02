'use strict';

const $ = id => document.getElementById(id);
const view = $('view'), cardCanvas = $('card');

const HINTS = {
  wiggle: 'Alternates the two photos. Move Focus until your subject stands still.',
  smooth: 'Glides between the two viewpoints using a computed depth map.',
  tilt: 'Drag across the photo, or tilt your phone, to look around.',
  parallel: 'Relax your eyes as if looking far behind the screen until a third, middle image appears.',
  cross: 'Cross your eyes slightly until a third, middle image appears.',
  anaglyph: 'Red goes on the left eye. If it sees double, choose Red/blue or raise Ghost under More.',
  crop: 'Drag the frames onto the two photos. Drag a bottom right corner to resize both.',
};
const DEFAULT_SPEED = { wiggle: 3, smooth: 0.7 };

const state = {
  card: null, rects: null, detected: true, mode: 'smooth', view: 'smooth', color: false, fill: false, zoom: 1, quality: 1, t: 0, pan: [0.5, 0.5], size: [0, 0], layer: null, panel: null, mapped: true, place: null, region: null, spot: null, swap: false, mirror: false,
  speed: { ...DEFAULT_SPEED }, w: 0, h: 0, near: 0, far: 0, look: 0, target: 0, dirty: false,
};

// --- Settings ---

const STORE = 'iiif-stereoviewer';
const PANELS = { texts: 'read', alike: 'compare' }; // side panels of the full screen, with their buttons
const SLIDERS = ['depth', 'focus', 'size', 'ghost'];

// Storage may be blocked, the settings then last as long as the page.
function saveSettings() {
  const settings = { order: $('order').value, glasses: $('glasses').value, view: state.view, color: state.color, fill: state.fill, panel: state.panel, mapped: state.mapped, folded: $('panel').classList.contains('folded'), speed: state.speed };
  for (const id of SLIDERS) settings[id] = $(id).value;
  try { localStorage.setItem(STORE, JSON.stringify(settings)); } catch (error) { /* not remembered */ }
}

function restoreSettings() {
  let settings = null;
  try { settings = JSON.parse(localStorage.getItem(STORE)); } catch (error) { /* use the defaults */ }
  if (!settings) return;
  if (HINTS[settings.view] && settings.view !== 'crop') state.view = settings.view;
  if (settings.order === 'number') $('order').value = settings.order;
  if (settings.glasses === 'blue') $('glasses').value = settings.glasses;
  state.color = settings.color === true;
  state.fill = settings.fill === true;
  if (PANELS[settings.panel]) state.panel = settings.panel;
  state.mapped = settings.mapped !== false;
  foldControls(settings.folded === true);
  for (const mode in DEFAULT_SPEED) {
    const speed = settings.speed && Number(settings.speed[mode]);
    if (speed > 0) state.speed[mode] = speed;
  }
  for (const id of SLIDERS) if (settings[id] !== undefined) $(id).value = settings[id];
}

// --- Rendering ---

const gl = view.getContext('webgl', { preserveDrawingBuffer: true, antialias: false });

const VERTEX = `
attribute vec2 p; varying vec2 uv;
void main() { uv = vec2(p.x * .5 + .5, .5 - p.y * .5); gl_Position = vec4(p, 0., 1.); }`;

// Views are numbered 0 (left photo) to 1 (right photo); values outside extrapolate.
// A point at x in the left photo with disparity d appears at x - t * (d - focus).
const FRAGMENT = `
precision highp float;
varying vec2 uv;
uniform sampler2D left, right, depth, leftTint, rightTint;
uniform vec2 range;
uniform float focus, t, zoom, gap, tint, green, ghost;
uniform int kind;
float disparity(vec2 p) { return mix(range.x, range.y, texture2D(depth, p).r); }
float luma(vec3 c) { return dot(c, vec3(.299, .587, .114)); }
// The color layer holds color minus gray, with 128 for no difference.
vec3 colored(vec3 c, vec3 layer) { return tint > .5 ? clamp(luma(c) + layer - 128. / 255., 0., 1.) : c; }
vec3 leftAt(vec2 p) { return colored(texture2D(left, p).rgb, texture2D(leftTint, p).rgb); }
vec3 rightAt(vec2 p) { return colored(texture2D(right, p).rgb, texture2D(rightTint, p).rgb); }
vec3 eye(vec2 p, float which) { return which < .5 ? leftAt(p) : rightAt(vec2(p.x - focus, p.y)); }
vec3 between(vec2 p) {
  // Search from near to far, so thin things in front are not lost.
  float hi = range.y, lo = range.x;
  for (int i = 1; i <= 32; i++) {
    float e = mix(range.y, range.x, float(i) / 32.);
    if (disparity(vec2(p.x + t * (e - focus), p.y)) >= e) { lo = e; break; }
    hi = e;
  }
  for (int i = 0; i < 5; i++) {
    float e = (hi + lo) * .5;
    if (disparity(vec2(p.x + t * (e - focus), p.y)) >= e) lo = e; else hi = e;
  }
  float d = lo, u = p.x + t * (d - focus), other = clamp(t, 0., 1.);
  // Skip the right photo where something nearer hides this point.
  float limit = d + (range.y - range.x) * .08;
  for (int i = 0; i < 16; i++) {
    float e = mix(range.y, limit, float(i) / 16.);
    if (e > limit && disparity(vec2(u + e - d, p.y)) >= e) { other = 0.; break; }
  }
  return mix(leftAt(vec2(u, p.y)), rightAt(vec2(u - d, p.y)), other);
}
void main() {
  vec2 p = uv;
  vec3 c;
  if (kind == 2) {
    float half_ = (1. - gap) * .5, side = step(.5, p.x);
    p.x = (p.x - side * (half_ + gap)) / half_;
    if (p.x < 0. || p.x > 1.) { gl_FragColor = vec4(.106, .09, .078, 1.); return; }
    p = (p - .5) * zoom + .5;
    c = eye(p, t < .5 ? side : 1. - side);
  } else {
    p = (p - .5) * zoom + .5;
    if (kind == 0) c = eye(p, t);
    else if (kind == 1) c = between(p);
    else {
      // The red glass lets through a share (ghost) of the right photo. Lift the left photo by
      // that share and subtract the right one, in linear light.
      float l = pow(luma(eye(p, 0.)), 2.2), r = luma(eye(p, 1.));
      l = ghost + (1. - ghost) * l - ghost * pow(r, 2.2);
      c = vec3(pow(max(l, 0.), 1. / 2.2), r * green, r);
    }
  }
  gl_FragColor = vec4(c, 1.);
}`;

const uniforms = {};
const textures = {};
const TEXTURES = ['left', 'right', 'depth', 'leftTint', 'rightTint'];

function setupGl() {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const p = gl.getAttribLocation(program, 'p');
  gl.enableVertexAttribArray(p);
  gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0);
  for (const name of [...TEXTURES, 'range', 'focus', 't', 'zoom', 'gap', 'tint', 'green', 'ghost', 'kind']) {
    uniforms[name] = gl.getUniformLocation(program, name);
  }
  TEXTURES.forEach((name, unit) => {
    textures[name] = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, textures[name]);
    for (const [key, value] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR]]) gl.texParameteri(gl.TEXTURE_2D, key, value);
    gl.uniform1i(uniforms[name], unit);
  });
}

function upload(name, source, w, h) {
  gl.activeTexture(gl.TEXTURE0 + TEXTURES.indexOf(name));
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  if (w) gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, w, h, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, source);
  else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
}

const isPair = mode => mode === 'parallel' || mode === 'cross';

function draw(t) {
  state.t = t;
  const { mode, near, far } = state;
  const focus = far + (near - far) * +$('focus').value;
  const reach = Math.max(near - focus, focus - far);
  const depth = mode === 'smooth' || mode === 'tilt' ? +$('depth').value : 1;
  gl.viewport(0, 0, view.width, view.height);
  gl.uniform2f(uniforms.range, far, near);
  gl.uniform1f(uniforms.focus, focus);
  gl.uniform1f(uniforms.t, mode === 'cross' ? 1 : t);
  const zoom = 1 - 2 * Math.min(0.1, reach * (0.5 + depth / 2));
  gl.uniform1f(uniforms.zoom, zoom);
  gl.uniform1f(uniforms.gap, 0.02);
  gl.uniform1f(uniforms.tint, isColored() ? 1 : 0);
  gl.uniform1f(uniforms.green, $('glasses').value === 'blue' ? 0 : 1);
  gl.uniform1f(uniforms.ghost, +$('ghost').value);
  gl.uniform1i(uniforms.kind, { wiggle: 0, smooth: 1, tilt: 1, parallel: 2, cross: 2, anaglyph: 3 }[mode]);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  drawMarks(t, focus, zoom);
}

// Frames the selected text. The frame moves along with the depth of the text.
function drawMarks(t, focus, zoom) {
  const marks = document.querySelectorAll('.mark'), { spot, mode } = state;
  const pair = isPair(mode), views = !spot ? [] : pair ? (mode === 'cross' ? [1, 0] : [0, 1]) : [mode === 'anaglyph' ? 0.5 : t];
  const fit = v => Math.max(0, Math.min(1, (v - 0.5) / zoom + 0.5));
  marks.forEach((mark, side) => {
    mark.hidden = side >= views.length;
    if (mark.hidden) return;
    const shift = views[side] * (spot.disparity - focus), half = pair ? 0.49 : 1, start = pair ? side * 0.51 : 0;
    const [x0, x1] = [spot.x0, spot.x1].map(x => (start + fit(x - shift) * half) * view.clientWidth);
    const [y0, y1] = [spot.y0, spot.y1].map(y => fit(y) * view.clientHeight);
    const margin = 5;
    mark.style.transform = `translate(${view.offsetLeft + x0 - margin}px, ${view.offsetTop + y0 - margin}px)`;
    mark.style.width = `${x1 - x0 + 2 * margin}px`;
    mark.style.height = `${y1 - y0 + 2 * margin}px`;
  });
}

// Place of a region of the scan, given in percent, in the left photo as shown.
function locate(region) {
  const { card, mirror, area, map } = state;
  const [x, y, w, h] = region.map((v, i) => v / 100 * (i % 2 ? card.height : card.width));
  const middle = x + w / 2;
  const second = area.order.findIndex(r => middle >= r.x && middle <= r.x + r.w);
  if (second < 0) return null;
  const rect = area.order[second];
  const points = [[x, y], [x + w, y + h]].map(([px, py]) => {
    const p = [mirror ? rect.x + rect.w - px : px - rect.x, py - rect.y];
    const [u, v] = second ? area.back(...p) : p;
    return [(u - area.x0) / (area.x1 - area.x0), (v - area.y0) / (area.y1 - area.y0)];
  });
  const xs = points.map(p => p[0]).sort((a, b) => a - b), ys = points.map(p => p[1]).sort((a, b) => a - b);
  const clamp = (v, max) => Math.max(0, Math.min(max, Math.round(v)));
  const measure = move => {
    const values = [];
    for (let j = clamp(ys[0] * map.h, map.h - 1); j <= clamp(ys[1] * map.h, map.h - 1); j++) {
      for (let i = clamp((xs[0] + move) * map.w, map.w - 1); i <= clamp((xs[1] + move) * map.w, map.w - 1); i++) values.push(map.data[j * map.w + i]);
    }
    return state.far + (state.near - state.far) * Stereo.median(values) / 255;
  };
  let disparity = measure(0);
  if (second) for (let i = 0; i < 4; i++) disparity = measure(disparity);
  const move = second ? disparity : 0;
  return { x0: xs[0] + move, x1: xs[1] + move, y0: ys[0], y1: ys[1], disparity };
}

function select(region) {
  state.region = region;
  state.spot = region && state.w ? locate(region) : null;
  for (const button of document.querySelectorAll('.texts .region')) button.setAttribute('aria-pressed', button.dataset.region === String(region));
  if (!state.spot) for (const mark of document.querySelectorAll('.mark')) mark.hidden = true;
  state.dirty = true;
}

const viewpoint = s => 0.5 + 0.5 * s * +$('depth').value;

let last = 0, slow = 0;

// Draws fewer pixels when the graphics chip cannot follow.
function watchSpeed(now) {
  const gap = now - last;
  last = now;
  slow = gap > 45 && gap < 1000 ? slow + 1 : Math.max(0, slow - 1);
  if (slow < 12 || state.quality < 0.4) return;
  slow = 0;
  state.quality *= 0.75;
  sharpen();
}

function frame(now) {
  requestAnimationFrame(frame);
  if (!state.w || state.mode === 'crop' || isMapped() || stop) return;
  const seconds = now / 1000;
  if (state.mode === 'smooth' || state.mode === 'tilt') watchSpeed(now);
  if (state.mode === 'wiggle') {
    const side = Math.floor(seconds * state.speed.wiggle * 2) % 2;
    if (side !== state.t || state.dirty) draw(side);
  }
  else if (state.mode === 'smooth') draw(viewpoint(Math.sin(seconds * state.speed.smooth * 2 * Math.PI)));
  else if (state.mode === 'tilt') {
    state.look += (state.target - state.look) * 0.18;
    draw(viewpoint(state.look));
  } else if (state.dirty) draw(0);
  state.dirty = false;
}

// --- Processing ---

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.round(w);
  c.height = Math.round(h);
  return c;
}

function grayOf(source, sx, sy, sw, sh, w) {
  const c = makeCanvas(w, w * sh / sw);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, c.width, c.height);
  const { data, width, height } = ctx.getImageData(0, 0, c.width, c.height);
  release(c);
  return Stereo.toGray(data, width, height);
}

function cut(rect, source = state.card) {
  const k = source.width / state.card.width;
  const c = makeCanvas(rect.w * k, rect.h * k), ctx = c.getContext('2d');
  if (state.mirror) ctx.setTransform(-1, 0, 0, 1, c.width, 0);
  ctx.drawImage(source, rect.x * k, rect.y * k, rect.w * k, rect.h * k, 0, 0, c.width, c.height);
  return c;
}

// Tablets have little memory for pictures.
function release(...canvases) {
  for (const c of canvases) c.width = c.height = 0;
}

let worker = null, stop = null;

// Runs a function of Stereo in the background, or here if that is not possible. Gives null when stopped.
function compute(name, ...values) {
  stopComputing();
  if (worker === null) {
    try { worker = new Worker('worker.js'); } catch (error) { worker = false; }
  }
  if (!worker) return Stereo[name](...values);
  return new Promise((done, fail) => {
    stop = () => {
      worker.terminate();
      worker = null;
      done(null);
    };
    worker.onmessage = e => {
      stop = null;
      done(e.data);
    };
    worker.onerror = e => {
      e.preventDefault();
      stop = null;
      worker.terminate();
      worker = false;
      try { done(Stereo[name](...values)); } catch (error) { fail(error); }
    };
    worker.postMessage([name, values]);
  });
}

function stopComputing() {
  if (stop) stop();
  stop = null;
}

// Gives false if something else was asked for in the meantime.
async function process(isStale = () => false) {
  // Mirroring also exchanges the eyes, which keeps the depth.
  const order = [state.rects.left, state.rects.right];
  if (state.swap !== state.mirror) order.reverse();
  const [a, b] = order.map(rect => cut(rect));
  const w = a.width, h = a.height;

  const matchWidth = Math.min(800, w), start = performance.now();
  const m = await compute('align', grayOf(a, 0, 0, w, h, matchWidth), grayOf(b, 0, 0, w, h, matchWidth));
  if (isStale() || !m) {
    release(a, b);
    return false;
  }

  // A slow device gets a coarser depth map.
  const finest = performance.now() - start > 600 ? 560 : 800;
  if (state.checkOrder) {
    state.checkOrder = false;
    if (m.reversed) {
      state.swap = true;
      release(a, b);
      return process(isStale);
    }
  }

  // Area visible in both photos, in left photo pixels.
  const tx = m.tx * w, ty = m.ty * w, k = 1 + m.scale, q = m.angle, det = k * k + q * q;
  const back = (x, y) => [(k * (x - tx) + q * (y - ty)) / det, (k * (y - ty) - q * (x - tx)) / det];
  const [tl, tr, bl, br] = [back(0, 0), back(w, 0), back(0, h), back(w, h)];
  const x0 = Math.max(0, tl[0], bl[0]), x1 = Math.min(w, tr[0], br[0]);
  const y0 = Math.max(0, tl[1], tr[1]), y1 = Math.min(h, bl[1], br[1]);

  const limit = Math.min(2048, gl.getParameter(gl.MAX_TEXTURE_SIZE));
  const s = Math.min(1, limit / Math.max(x1 - x0, y1 - y0));
  const L = makeCanvas((x1 - x0) * s, (y1 - y0) * s), R = makeCanvas(L.width, L.height);
  const lc = L.getContext('2d'), rc = R.getContext('2d');
  lc.setTransform(s, 0, 0, s, -x0 * s, -y0 * s);
  lc.drawImage(a, 0, 0);
  const [ox, oy] = back(0, 0);
  rc.setTransform(s * k / det, -s * q / det, s * q / det, s * k / det, (ox - x0) * s, (oy - y0) * s);
  rc.drawImage(b, 0, 0);
  release(a, b);

  // Fractions of the photo width become fractions of the common area.
  const near = m.near * w / (x1 - x0), far = m.far * w / (x1 - x0);
  let dw = Math.min(finest, L.width);
  const volume = dw * dw * L.height / L.width * dw * (near - far);
  if (volume > 2e7) dw = Math.round(dw * Math.cbrt(2e7 / volume));
  const gl_ = grayOf(L, 0, 0, L.width, L.height, dw), gr = grayOf(R, 0, 0, L.width, L.height, dw);
  const disparity = await compute('disparity', gl_, gr, near * dw, far * dw);
  if (isStale() || !disparity) {
    release(L, R);
    return false;
  }
  const bytes = new Uint8Array(disparity.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Math.max(0, Math.min(255, 255 * (disparity[i] / dw - far) / (near - far)));

  upload('left', L);
  upload('right', R);
  const size = { w: L.width, h: L.height };
  release(L, R);
  if (state.layer) {
    const [la, lb] = order.map(rect => cut(rect, state.layer));
    const z = la.width / w, LT = makeCanvas((x1 - x0) * z, (y1 - y0) * z), RT = makeCanvas(LT.width, LT.height);
    const lt = LT.getContext('2d'), rt = RT.getContext('2d');
    lt.setTransform(z, 0, 0, z, -x0 * z, -y0 * z);
    lt.drawImage(la, 0, 0, w, h);
    rt.setTransform(z * k / det, -z * q / det, z * q / det, z * k / det, (ox - x0) * z, (oy - y0) * z);
    rt.drawImage(lb, 0, 0, w, h);
    upload('leftTint', LT);
    upload('rightTint', RT);
    release(la, lb, LT, RT);
  }
  upload('depth', bytes, gl_.w, gl_.h);
  Object.assign(state, {
    ...size, near, far, matches: m.matches,
    area: { order, back, x0, x1, y0, y1 }, map: { data: bytes, w: gl_.w, h: gl_.h },
  });
  select(state.region);
  return true;
}

const nextPaint = () => new Promise(done => requestAnimationFrame(() => setTimeout(done)));

let job = 0;

async function refresh() {
  const ticket = latest, run = ++job, isStale = () => ticket !== latest || run !== job;
  busy('Computing depth');
  await nextPaint();
  if (isStale()) return;
  try {
    if (!await process(isStale)) return;
  } catch (error) {
    if (!isStale()) busy(null);
    throw error;
  }
  busy(null);
  $('swap').setAttribute('aria-pressed', state.swap);
  $('mirror').setAttribute('aria-pressed', state.mirror);
  showColor();
  setMode(state.view);
  if (!state.matches) hint('Could not align the photos. Use Crop to place the frames.');
}

// Only the last image asked for is shown.
let latest = 0;

async function load(source, info = null, ticket = ++latest) {
  busy('Reading the image');
  await nextPaint();
  try {
    const image = await createImageBitmap(source);
    const layer = info && info.color ? await createImageBitmap(info.color) : null;
    if (ticket !== latest) return;
    state.zoom = 1;
    state.pan = [0.5, 0.5];
    const s = Math.min(1, 5000 / Math.max(image.width, image.height));
    const card = makeCanvas(image.width * s, image.height * s);
    card.getContext('2d').drawImage(image, 0, 0, card.width, card.height);
    image.close();
    const w = Math.min(700, card.width), up = card.width / w;
    const found = Stereo.findPhotos(grayOf(card, 0, 0, card.width, card.height, w));
    for (const r of [found.left, found.right]) for (const key in r) r[key] *= up;
    if (state.card) release(state.card);
    if (state.layer) state.layer.close();
    Object.assign(state, { card, layer, rects: found, swap: false, mirror: found.plate !== !!(info && info.reversed), checkOrder: true });
  } catch (error) {
    if (ticket === latest) {
      busy(null);
      hint('This file could not be read as an image.');
    }
    return;
  }
  $('start').hidden = true;
  hideMap();
  updateTurns();
  showSource(info);
  $('controls').hidden = $('dock').hidden = $('tools').hidden = false;
  await refresh();
}

async function get(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) throw new Error(`the server answered ${response.status}`);
  return response;
}

async function download(url, ticket) {
  busy('Loading the image');
  const response = await get(url), total = Number(response.headers.get('content-length'));
  const reader = response.body.getReader(), chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (ticket !== latest) {
      reader.cancel();
      return null;
    }
    if (done) return new Blob(chunks);
    chunks.push(value);
    size += value.length;
    if (total) busy('Loading the image', Math.min(1, size / total));
  }
}

async function findItem(url) {
  await collectionReady;
  return collection && collection.items.find(i => i.id === url);
}

// A closed collection only shows its own images. Files have no address.
async function mayOpen(url = null) {
  const item = await findItem(url);
  if (!isClosed() || item) return true;
  hint('Only images of this collection can be opened.');
  return false;
}

async function openFile(file) {
  if (file && await mayOpen()) load(file);
}

// The color layer of a manifest, if the collection has one. Always the current one, not an old copy.
async function fetchLayer(url) {
  const item = await findItem(url);
  if (!item || !item.color) return null;
  try { return await (await get(item.color, { cache: 'no-cache' })).blob(); } catch (error) { return null; }
}

// Anaglyphs are always made from the gray image.
const isColored = () => !!state.layer && state.color && state.mode !== 'anaglyph';

function showColor() {
  $('color').hidden = !state.layer || state.mode === 'anaglyph';
  $('color').setAttribute('aria-pressed', state.color);
  $('caption').hidden = !isColored();
  state.dirty = true;
}

async function loadUrl(url) {
  const ticket = ++latest;
  if (!await mayOpen() || ticket !== latest) return;
  try {
    const image = await download(url, ticket);
    if (image) await load(image, null, ticket);
  } catch (error) {
    if (ticket !== latest) return;
    busy(null);
    hint(`Could not load ${url}.`);
  }
}

// Manifests may contain markup, only the text is used.
const plain = html => new DOMParser().parseFromString(html.replace(/<br\s*\/?>/gi, '\n'), 'text/html').body.textContent.trim();

const PLATE_NUMBER = 'Number on the plate', OTHER_PLATES = 'Other plates of this photograph';

// The texts appear below the picture, and beside it in full screen.
function showTexts(info) {
  const metadata = info && info.metadata || [], texts = metadata.filter(m => m.label !== PLATE_NUMBER && m.label !== OTHER_PLATES);
  const plates = metadata.find(m => m.label === OTHER_PLATES);
  state.region = state.spot = null;
  const box = $('texts');
  box.classList.add('texts');
  box.scrollTop = 0;
  box.replaceChildren(...texts.map(({ label, values, region }) => {
    const p = document.createElement(region ? 'div' : 'p'), small = document.createElement('small');
    small.textContent = label;
    p.append(small, ...values.map(({ lang, text }) => Object.assign(document.createElement('span'), { lang, textContent: text })));
    if (region) {
      // Not a real button: the text of a button cannot be selected.
      Object.assign(p, { className: 'region', role: 'button', tabIndex: 0 });
      p.dataset.region = region;
      p.setAttribute('aria-pressed', false);
      p.addEventListener('click', () => {
        const selection = getSelection();
        if (!selection.isCollapsed && selection.containsNode(p, true)) return;
        select(state.region === region ? null : region);
        $('stage').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      });
      p.addEventListener('keydown', e => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        if (!e.repeat) p.click();
      });
    }
    return p;
  }));
  const warning = document.createElement('p');
  warning.append(Object.assign(document.createElement('small'), { textContent: 'Read and translated by a computer, not checked by an expert.' }));
  if (texts.length) box.append(warning);
  if (plates) {
    const p = document.createElement('p');
    p.append(Object.assign(document.createElement('small'), { textContent: plates.label }), plates.values[0].text);
    box.append(p);
  }
  const subjects = info && info.subjects || [];
  $('read').textContent = texts.length ? 'Text' : info && info.place ? 'Place' : 'About';
  $('read').hidden = $('texts').hidden = !texts.length && !plates && !(info && info.place) && !subjects.length;
  showPanel();
}

const SVG = 'http://www.w3.org/2000/svg';

function drawMap(point) {
  const add = (parent, tag, attributes) => {
    const e = parent.appendChild(document.createElementNS(SVG, tag));
    for (const name in attributes) e.setAttribute(name, attributes[name]);
    return e;
  };
  const svg = document.createElementNS(SVG, 'svg'), [cx, cy] = ChinaMap.project(point);
  svg.setAttribute('viewBox', `0 0 ${ChinaMap.width} ${ChinaMap.height}`);
  svg.setAttribute('aria-hidden', 'true');
  add(svg, 'path', { d: ChinaMap.rivers, class: 'river' });
  add(svg, 'path', { d: ChinaMap.land });
  add(svg, 'circle', { cx, cy, r: 9, class: 'halo' });
  add(svg, 'circle', { cx, cy, r: 4 });
  return svg;
}

const addText = (box, tag, text) => box.appendChild(Object.assign(document.createElement(tag), { textContent: text }));

function addLinks(box, links) {
  for (const { label, url } of links) Object.assign(addText(box, 'a', label), { href: url, target: '_blank', rel: 'noopener' });
}

const CERTAINTY = {
  proven: 'The name of the place is in the picture or in a handwritten note.',
  supported: 'The place is known from a publication, recognized on other pictures or found by the skyline.',
  guess: 'Perhaps this place, it is not certain.',
};

// Facts from Wikidata and Wikipedia, with a photograph from Wikimedia Commons.
function addInfobox(parent, about, name = about && about.name) {
  if (!about) return null;
  const box = addText(parent, 'section', ''), link = (to, text, href) => (href ? Object.assign(addText(to, 'a', text), { href, target: '_blank', rel: 'noopener' }) : to.appendChild(new Text(text)));
  box.className = 'infobox';
  if (about.how) addText(box, 'small', about.how);
  if (name) addText(box, 'strong', name[0].toUpperCase() + name.slice(1));
  if (about.chinese) addText(box, 'span', about.chinese).lang = 'zh';
  const { photo } = about;
  if (photo && photo.file) {
    const figure = addText(box, 'figure', '');
    figure.append(Object.assign(new Image(photo.width, photo.height), { loading: 'lazy', src: photo.file, alt: name || about.chinese }));
    const caption = addText(figure, 'figcaption', '');
    link(caption, ['Picture', photo.by && `by ${photo.by}`, photo.year && `(${photo.year})`].filter(Boolean).join(' '), photo.page);
    if (photo.license) {
      caption.append(', ');
      link(caption, photo.license, photo.licenseUrl);
    }
  }
  if (about.text) addText(box, 'p', about.text);
  if (about.since) addText(box, 'p', `Since ${about.since}.`);
  if (about.heritage.length) addText(box, 'p', `Listed as: ${about.heritage.join(', ')}.`);
  addLinks(box, [...about.articles.map(({ language, url }) => ({ label: `Wikipedia (${language})`, url })), { label: 'Wikidata', url: `https://www.wikidata.org/wiki/${about.id}` }, ...about.links]);
  return box;
}

// What is in the photograph, each with a button to list all images of it.
function showSubjects(subjects) {
  if (!subjects.length) return;
  const box = Object.assign(document.createElement('div'), { className: 'place' });
  $('texts').append(box);
  addText(box, 'small', 'In this photograph');
  for (const { name, probably, infobox } of subjects) {
    const about = addInfobox(box, infobox, name);
    if (!about) continue;
    if (probably) about.querySelector('strong').after(Object.assign(document.createElement('p'), { className: 'certainty', textContent: 'Probably, it is not certain.' }));
    const count = collection.items.filter(i => i.subjects.some(s => s.name === name)).length;
    if (count > 1) addText(about, 'button', `Show all ${count} images`).addEventListener('click', () => listSubject(name));
  }
}

// The map appears beside the picture if there is room, else below it.
function showPlace(place) {
  state.place = place || null;
  const inTexts = Object.assign(document.createElement('div'), { className: 'place' });
  $('texts').append(inTexts);
  inTexts.hidden = !place;
  for (const box of [$('map'), inTexts]) {
    box.replaceChildren();
    if (!place) continue;
    box.append(drawMap(place.point));
    addText(box, 'strong', place.name);
    if (CERTAINTY[place.certainty]) addText(box, 'p', CERTAINTY[place.certainty]).className = 'certainty';
    if (place.note) addText(box, 'p', place.note);
    if (box === inTexts) addInfobox(box, place.infobox);
    addLinks(box, place.links);
  }
  $('where').setAttribute('aria-pressed', state.mapped);
  layout();
}

const MAP_SPACE = 280, WIDE = 1000, MOST = 8; // MOST: the largest zoom
// The panel with the texts shows the place as well.
const wantsMap = () => !!state.place && state.mapped && state.mode !== 'crop' && !($('stage').classList.contains('reading') && state.panel === 'texts');

// Beside the picture on wide screens, under it on an upright full screen, else only in the panel.
function placeMap(width, height) {
  const stage = $('stage'), full = document.fullscreenElement === stage, wanted = wantsMap();
  const pad = getComputedStyle(stage), [left, right, top, bottom] = ['Left', 'Right', 'Top', 'Bottom'].map(side => parseFloat(pad[`padding${side}`]));
  const beside = stage.clientWidth >= WIDE && left + (stage.clientWidth - left - right - width) / 2 >= MAP_SPACE;
  const under = full && !stage.classList.contains('reading') && stage.clientHeight > stage.clientWidth
    && bottom + (stage.clientHeight - top - bottom - height) / 2 >= 230;
  $('map').hidden = !wanted || !(beside || under);
  $('map').classList.toggle('under', !beside);
  $('where').hidden = !state.place || !(full || stage.clientWidth >= WIDE);
}

// One side panel at a time. The choice stays when an image has nothing to show in it.
function showPanel() {
  for (const [panel, button] of Object.entries(PANELS)) {
    $(button).setAttribute('aria-pressed', state.panel === panel);
    $(panel).classList.toggle('open', state.panel === panel);
  }
  $('stage').classList.toggle('reading', !!state.panel && !$(state.panel).hidden);
}

function showSource(info) {
  const box = $('source');
  box.replaceChildren();
  box.hidden = !info;
  const number = info && (info.metadata || []).find(m => m.label === PLATE_NUMBER);
  $('name').textContent = info ? (info.name || plain(info.title)) + (number ? ` (no.\u00a0${number.values[0].text})` : '') : '';
  showTexts(info);
  showPlace(info && info.place);
  showSubjects(info && info.subjects || []);
  showSimilar(info);
  $('name').hidden = !$('name').textContent;
  if (!info) return;
  const add = (parent, tag, content) => {
    const e = document.createElement(tag);
    e.textContent = content;
    return parent.appendChild(e);
  };
  const link = (parent, content, href) => Object.assign(add(parent, 'a', content), { href, target: '_blank', rel: 'noopener' });
  if (info.name) add(box, 'strong', $('name').textContent).after(' ');
  link(box, plain(info.title) || 'Source', info.link);
  if (isListed(info.place)) {
    const pin = Object.assign(add(box, 'button', ''), { className: 'spot', title: info.place.map ? 'Show on the map' : 'Show the place' });
    add(pin, 'span', '').className = 'pin';
    pin.append(info.place.name);
    pin.addEventListener('click', () => $('tomap').click());
  }
  const [first, ...rest] = plain(info.rights).split(/\r?\n/);
  if (!first && !info.license) return;
  const details = add(box, 'details', '');
  add(details, 'summary', first && first.length < 80 ? first : 'Rights');
  const body = (first.length < 80 ? rest : [first, ...rest]).join('\n').trim();
  if (body) add(details, 'p', body);
  if (info.license) link(details, info.license, info.license);
}

async function loadManifest(ref, page = 1) {
  const ticket = ++latest;
  markCurrent(ref);
  busy('Asking the library');
  try {
    const url = Iiif.manifestUrl(ref.trim()), allowed = await mayOpen(url);
    if (ticket !== latest) return;
    if (!allowed) return busy(null);
    const response = await get(url);
    // Each photo is shown at 2048 pixels at most, phones need less.
    const info = Iiif.parse(await response.json(), response.url, page, Math.min(screen.width, screen.height) < 600 ? 3000 : 5000);
    if (ticket !== latest) return;
    const color = fetchLayer(response.url);
    const image = await download(info.image, ticket);
    info.color = await color;
    const item = await findItem(response.url);
    if (item) Object.assign(info, { name: item.label, metadata: item.metadata, place: item.place, subjects: item.subjects, reversed: item.reversed, twins: item.twins, similar: item.similar });
    if (image && ticket === latest) await load(image, info, ticket);
  } catch (error) {
    if (ticket !== latest) return;
    busy(null);
    const reason = error instanceof SyntaxError ? 'this is not a manifest'
      : error instanceof TypeError ? 'it was not found, or the library does not allow other sites to read it'
      : error.message;
    hint(`Could not open the manifest: ${reason}.`);
  }
}

// --- Collection ---

const isNarrow = () => matchMedia('(max-width: 760px)').matches;
let collection = null, collectionReady = null;
const isClosed = () => !!collection && collection.closed;

function openBrowser(open) {
  $('browser').hidden = !open;
  $('bar').hidden = open;
  $('browse').hidden = !collection;
  $('tomap').hidden = !collection || !collection.map;
}

function showCurrent() {
  const current = $('items').querySelector('[aria-current]');
  if (current) current.scrollIntoView({ block: 'center' });
  else $('items').scrollTop = 0;
}

function markCurrent(ref) {
  const url = Iiif.manifestUrl(ref.trim());
  for (const a of $('items').querySelectorAll('a')) {
    if (a.dataset.id === url) a.setAttribute('aria-current', 'true');
    else a.removeAttribute('aria-current');
  }
  updateTurns();
}

// Places outside the map of the town are in its list.
const isListed = place => !!(place && collection && collection.map);

function showItem(item) {
  const li = document.createElement('li'), a = document.createElement('a');
  const thumb = document.createElement(item.thumbnail ? 'img' : 'span');
  thumb.className = 'thumb';
  if (item.thumbnail) Object.assign(thumb, { loading: 'lazy', alt: '', src: item.thumbnail });
  a.href = manifestLink(item.id);
  a.dataset.id = item.id;
  a.title = item.kind;
  a.append(thumb, item.label);
  if (isListed(item.place)) {
    a.title += `, ${item.place.map ? 'on the map: ' : ''}${item.place.name}`;
    addText(a, 'span', '').className = 'pin';
  }
  li.append(a);
  return li;
}

const otherPlates = item => item.metadata.filter(m => m.label === OTHER_PLATES).flatMap(m => m.values[0].text.split(', '));
const plateNumber = item => (item.metadata.find(m => m.label === PLATE_NUMBER) || { values: [{}] }).values[0].text;

function showNoted(item, note) {
  const li = showItem(item);
  li.firstChild.append(Object.assign(document.createElement('small'), { textContent: note }));
  return li;
}

function showTwin(item) {
  const number = plateNumber(item);
  return showNoted(item, 'Same photograph' + (number ? `, no.\u00a0${number}` : ''));
}

function showSimilar(info) {
  const find = ids => (ids || []).map(id => collection.items.find(i => i.id === id)).filter(Boolean);
  const twins = find(info && info.twins), items = [...twins, ...find(info && info.similar)];
  $('alike').hidden = $('compare').hidden = !items.length;
  $('compare').textContent = `Similar (${items.length})`;
  $('alike').lastElementChild.replaceChildren(...items.map(i => twins.includes(i) ? showTwin(i) : showItem(i)));
  $('alike').scrollTop = 0;
  showPanel();
}

function manifestLink(ref) {
  const query = new URLSearchParams(location.search);
  for (const key of ['src', 'page', 'place', 'kind']) query.delete(key);
  query.set('manifest', Iiif.shortRef(ref));
  return `?${query}`;
}

const hasText = item => item.metadata.some(m => m.region);
const hasInfobox = item => !!(item.place && item.place.infobox) || item.subjects.some(s => s.infobox);
const hasDescription = item => item.metadata.some(m => m.label === 'Description');
const isDrawn = item => !!(item.place && item.place.map);
const DETAILS = {
  'With text': hasText,
  'With place': item => !!item.place,
  'With infobox': hasInfobox,
  'Without description': item => !hasDescription(item),
  'Not on the map': item => !isDrawn(item),
};

// The menus that filter the list, with the values of an image in each.
const FACETS = {
  kind: { all: 'All kinds', values: item => item.kind ? [item.kind] : [] },
  subject: { all: 'All subjects', values: item => item.subjects.map(s => s.name) },
  where: { all: 'All places', values: item => item.place ? [item.place.name] : [] },
  people: { all: 'With or without people', values: item => collection.peopled ? [item.people ? 'People close by' : 'Nobody close by'] : [] },
  has: { all: 'All details', values: item => Object.keys(DETAILS).filter(name => DETAILS[name](item)) },
};

function fillFacets() {
  collection.peopled = collection.items.some(i => i.people);
  for (const item of collection.items) item.facets = Object.fromEntries(Object.keys(FACETS).map(id => [id, new Set(FACETS[id].values(item))]));
  const found = id => [...new Set(collection.items.flatMap(i => [...i.facets[id]]))];
  const kinds = found('kind'), { items } = collection;
  const details = Object.keys(DETAILS).filter(name => found('has').includes(name) && (name !== 'Without description' || items.some(hasDescription)) && (name !== 'Not on the map' || items.some(isDrawn)));
  const names = { people: found('people').sort().reverse(), kind: kinds.length > 1 && kinds.length <= 12 ? kinds : [], subject: found('subject').sort((a, b) => a.localeCompare(b)), has: details };
  for (const [id, values] of Object.entries(names)) $(id).replaceChildren(...values.map(v => new Option(v, v)));
  $('where').replaceChildren();
  const spots = new Map(items.filter(i => i.place).map(i => [i.place.name, i.place]));
  const areas = new Map();
  for (const place of [...spots.values()].sort(comparePlaces)) {
    if (!areas.has(place.area)) areas.set(place.area, place.area ? $('where').appendChild(Object.assign(document.createElement('optgroup'), { label: place.area })) : $('where'));
    areas.get(place.area).append(new Option(shortName(place), place.name));
  }
  for (const id in FACETS) {
    for (const option of $(id).options) option.dataset.name = option.text;
    $(id).hidden = !$(id).options.length;
    $(id).prepend(new Option(FACETS[id].all, ''));
    $(id).value = '';
  }
}

// Clears the search and the menus, except for the given choices.
function chooseFacets(chosen = {}) {
  for (const id in FACETS) $(id).value = chosen[id] || '';
  $('search').value = '';
  filterItems();
}

// The list is not part of the full screen.
function listSubject(name) {
  if (document.fullscreenElement) document.exitFullscreen();
  chooseFacets({ subject: name });
  showTab(false);
  openBrowser(true);
  $('items').scrollTop = 0;
}

const keepToPlace = ({ name, items }) => chooseFacets({ where: items.length > 1 ? name : '' });

// Prints of a photograph share the number of the plate, and stay together: first the plate with the number.
function numberItems() {
  const places = new Map(collection.items.map((item, i) => [item.id, i]));
  collection.items.forEach((item, i) => {
    const prints = [i, ...item.twins.map(id => places.get(id)).filter(p => p !== undefined)];
    item.number = prints.map(p => plateNumber(collection.items[p])).find(Boolean) || '';
    item.rank = [item.number ? Number(item.number) : Infinity, Math.min(...prints), plateNumber(item) ? 0 : 1, i];
  });
}

function compareRanks({ rank: a }, { rank: b }) {
  const i = a.findIndex((v, k) => v !== b[k]);
  return i < 0 ? 0 : a[i] < b[i] ? -1 : 1;
}

// The list holds the items, and in the order of the plates a heading above those without a number.
let listed = [];

function listItems() {
  const current = $('items').querySelector('[aria-current]'), byNumber = !$('order').hidden && $('order').value === 'number';
  const items = byNumber ? [...collection.items].sort(compareRanks) : collection.items;
  listed = items.map(item => ({ item, li: byNumber && item.number ? showNoted(item, `no.\u00a0${item.number}`) : showItem(item) }));
  $('items').replaceChildren(...listed.map(l => l.li));
  const rest = byNumber && listed.find(l => !l.item.number);
  if (rest) rest.li.before(Object.assign(document.createElement('li'), { className: 'heading', textContent: 'Without a number' }));
  if (current) markCurrent(current.dataset.id);
  filterItems();
}

// An image counts for a value if it matches the search and the other menus.
function filterItems() {
  const words = $('search').value.toLowerCase().split(/\s+/).filter(Boolean);
  const chosen = Object.keys(FACETS).filter(id => $(id).value);
  const counts = Object.fromEntries(Object.keys(FACETS).map(id => [id, new Map()]));
  let shown = 0;
  let unnumbered = 0;
  listed.forEach(({ item, li }) => {
    const text = [item.label, item.kind, item.number, ...item.metadata.flatMap(m => m.values.map(v => v.text)), item.place ? item.place.name : '', item.place && item.place.infobox ? item.place.infobox.chinese : '', ...item.subjects.map(s => s.name)].join(' ').toLowerCase();
    const found = words.every(w => text.includes(w)), missed = chosen.filter(id => !item.facets[id].has($(id).value));
    const match = found && !missed.length;
    li.hidden = !match;
    // Says why this image is found, when the search is for one of its other plates.
    li.querySelector('.plate')?.remove();
    const plate = match && otherPlates(item).find(name => words.some(w => /\d{3}/.test(w) && name.toLowerCase().includes(w)));
    if (plate) li.firstChild.append(Object.assign(document.createElement('small'), { className: 'plate', textContent: `Also ${plate}` }));
    if (match) shown++;
    if (match && !item.number) unnumbered++;
    if (!found || missed.length > 1) return;
    for (const id of missed.length ? missed : Object.keys(FACETS)) {
      for (const value of item.facets[id]) counts[id].set(value, (counts[id].get(value) || 0) + 1);
    }
  });
  for (const id in FACETS) {
    for (const option of $(id).querySelectorAll('[data-name]')) {
      const count = counts[id].get(option.value) || 0;
      option.text = `${option.dataset.name} (${count})`;
      option.disabled = !count && !option.selected;
    }
  }
  const heading = $('items').querySelector('.heading');
  if (heading) heading.hidden = !unnumbered;
  $('count').textContent = shown === collection.items.length ? `${shown} images` : `${shown} of ${collection.items.length} images`;
  if (chosen.length) $('count').textContent += `: ${chosen.map(id => $(id).selectedOptions[0].dataset.name).join(', ')}`;
  $('fold').textContent = chosen.length ? `Filters (${chosen.length})` : 'Filters';
  $('clear').hidden = !chosen.length && !words.length;
  updateTurns();
}

async function loadCollection(url) {
  const response = await get(url, { cache: 'no-cache' });
  collection = Iiif.parseCollection(await response.json(), response.url);
  const title = document.title = collection.title || 'Collection';
  $('collection').textContent = title;
  $('pages').replaceChildren(...collection.pages.map(p => Object.assign(document.createElement('a'), { href: p.url, textContent: p.label })));
  $('collection').title = collection.summary;
  numberItems();
  $('order').hidden = !collection.items.some(i => i.number);
  fillFacets();
  $('fold').hidden = [...$('facets').children].every(menu => menu.hidden);
  const kind = new URLSearchParams(location.search).get('kind');
  if ([...$('kind').options].some(o => o.value === kind)) $('kind').value = kind;
  listItems();
  $('tabs').hidden = !collection.map;
  if (collection.map) listPlaces();
  const current = new URLSearchParams(location.search).get('manifest');
  openBrowser(!isNarrow() || !location.search);
  if (current) markCurrent(current);
  showCurrent();
}

for (const box of [$('items'), $('alike'), $('spot')]) box.addEventListener('click', e => {
  const a = e.target.closest('.cards a');
  if (!a || e.ctrlKey || e.metaKey || e.shiftKey) return;
  e.preventDefault();
  if (isNarrow()) openBrowser(false);
  showTab(false);
  if (box === $('spot')) keepToPlace(places.find(p => p.button.hasAttribute('aria-current')));
  openItem(a);
  if (box === $('spot')) return showCurrent();
  const current = $('items').querySelector('[aria-current]');
  if (current) current.scrollIntoView({ block: 'nearest' });
});

function openItem(a) {
  history.pushState(null, '', manifestLink(a.dataset.id));
  loadManifest(a.dataset.id);
}

// The nearest image before (-1) or after (1) the current one that matches the filters.
function neighbour(direction) {
  const all = [...$('items').querySelectorAll('li:not(.heading)')];
  let i = all.findIndex(li => li.firstChild.hasAttribute('aria-current'));
  if (i < 0 && direction < 0) return null;
  do i += direction; while (all[i] && all[i].hidden);
  return all[i] ? all[i].firstChild : null;
}

function updateTurns() {
  $('stage').classList.toggle('turns', !!collection && !!state.card);
  $('prev').disabled = !neighbour(-1);
  $('next').disabled = !neighbour(1);
}

function turn(direction) {
  const a = neighbour(direction);
  if (!a) return;
  openItem(a);
  a.scrollIntoView({ block: 'nearest' });
}

$('prev').addEventListener('click', () => turn(-1));
$('next').addEventListener('click', () => turn(1));
addEventListener('keydown', e => {
  if (!$('stage').classList.contains('turns') || isMapped() || e.ctrlKey || e.metaKey || e.altKey || e.target.closest('input, select')) return;
  if (e.key === 'ArrowLeft') turn(-1);
  else if (e.key === 'ArrowRight') turn(1);
});
$('search').addEventListener('input', filterList);
for (const id in FACETS) $(id).addEventListener('change', filterItems);
$('clear').addEventListener('click', () => chooseFacets());
$('fold').addEventListener('click', () => {
  $('facets').hidden = !$('facets').hidden;
  $('fold').setAttribute('aria-expanded', !$('facets').hidden);
});
$('order').addEventListener('change', () => {
  saveSettings();
  listItems();
  showCurrent();
});
$('browse').addEventListener('click', () => {
  openBrowser(true);
  showCurrent();
});
$('close').addEventListener('click', () => openBrowser(false));
addEventListener('popstate', () => {
  const query = new URLSearchParams(location.search);
  if (query.get('manifest')) {
    showTab(false);
    loadManifest(query.get('manifest'), Number(query.get('page')) || 1);
  } else if (collection && collection.map && !query.get('src')) showMap(query.get('place'));
});

// --- Map of the places ---

let places = [], townMap = null, mapReady = null;
const isMapped = () => !$('plan').hidden;

function shortName({ name, area }) {
  const end = area ? name.indexOf(`, ${area}`) : -1;
  return end > 0 ? name.slice(0, end) : name;
}

const comparePlaces = (a, b) => !a.map - !b.map || a.area.localeCompare(b.area) || shortName(a).localeCompare(shortName(b));

// The places with their images, by area. Areas that are not on the map come last.
function listPlaces() {
  const found = new Map();
  for (const item of collection.items.filter(i => i.place)) {
    const { name } = item.place;
    if (!found.has(name)) found.set(name, { ...item.place, short: shortName(item.place), items: [] });
    found.get(name).items.push(item);
  }
  places = [...found.values()].sort(comparePlaces);
  let area = null;
  for (const place of places) {
    if (place.area !== area) $('spots').append(Object.assign(document.createElement('li'), { className: 'heading', textContent: area = place.area }));
    place.li = $('spots').appendChild(document.createElement('li'));
    place.button = addText(place.li, 'button', '');
    addText(place.button, 'span', place.short);
    addText(place.button, 'small', place.items.length);
    place.button.addEventListener('click', () => {
      if (isNarrow()) openBrowser(false);
      openMap(place);
    });
  }
}

function filterPlaces() {
  const words = $('search').value.toLowerCase().split(/\s+/).filter(Boolean);
  for (const { li, name, area, note } of places) li.hidden = !words.every(w => `${name} ${area} ${note}`.toLowerCase().includes(w));
  let heading = null;
  for (const li of $('spots').children) {
    if (li.className === 'heading') (heading = li).hidden = true;
    else if (!li.hidden && heading) heading.hidden = false;
  }
  const shown = places.filter(p => !p.li.hidden);
  $('count').textContent = `${shown.length} places, ${shown.reduce((sum, p) => sum + p.items.length, 0)} images`;
}

function filterList() {
  if ($('browser').classList.contains('placing')) filterPlaces();
  else filterItems();
}

// The list shows the places or the images.
function showTab(map) {
  if (map === $('browser').classList.contains('placing')) return;
  $('browser').classList.toggle('placing', map);
  $('images').setAttribute('aria-pressed', !map);
  $('places').setAttribute('aria-pressed', map);
  filterList();
}

// An address without a manifest shows the map.
function mapLink(place) {
  const query = new URLSearchParams(location.search);
  for (const key of ['src', 'page', 'manifest', 'place', 'kind']) query.delete(key);
  if (place) query.set('place', place.name);
  return `?${query}`;
}

async function loadMap() {
  const map = createPlaceMap($('chart'), $('spot'), openMap);
  map.load(await (await get(collection.map, { cache: 'no-cache' })).text(), places);
  townMap = map;
}

async function showMap(name = null) {
  const ticket = ++latest;
  stopComputing();
  busy(null);
  $('plan').hidden = false;
  $('page').classList.add('mapped');
  hint('Choose a place on the map or in the list. The numbers count the images.');
  try {
    await (mapReady = mapReady || loadMap());
  } catch (error) {
    mapReady = null;
    if (ticket === latest) hint('Could not load the map.');
  }
  if (ticket !== latest) return;
  const place = places.find(p => p.name === name) || null;
  showSpot(place);
  if (!townMap) return;
  townMap.choose(place);
  const source = $('chart').querySelector('.legend a');
  if (!source) return;
  const link = Object.assign(document.createElement('a'), { textContent: source.textContent, href: source.getAttribute('href'), target: '_blank', rel: 'noopener' });
  hint('Choose a place on the map or in the list. The numbers count the images. ');
  $('hint').append(link, '.');
}

function hideMap() {
  $('plan').hidden = true;
  $('page').classList.remove('mapped');
}

// Opens the map at a place, or as a whole. From an image, Back returns to it.
function openMap(place = null) {
  history[isMapped() ? 'replaceState' : 'pushState'](null, '', mapLink(place));
  showMap(place && place.name);
}

function showSpot(place) {
  const box = $('spot');
  for (const p of places) {
    if (p === place) p.button.setAttribute('aria-current', 'true');
    else p.button.removeAttribute('aria-current');
  }
  box.hidden = !place;
  box.replaceChildren();
  if (!place) return;
  place.button.scrollIntoView({ block: 'nearest' });
  const add = (parent, tag, className) => parent.appendChild(Object.assign(document.createElement(tag), { className }));
  const header = add(box, 'header', ''), about = add(box, 'div', 'place');
  addText(header, 'strong', place.short);
  const close = Object.assign(addText(header, 'button', '\u00d7'), { className: 'close' });
  close.setAttribute('aria-label', 'Close the place');
  close.addEventListener('click', () => openMap());
  if (!place.map) about.append(drawMap(place.point));
  if (place.note) addText(about, 'p', place.note);
  if (place.map && townMap && townMap.isBeyond(place.map)) addText(about, 'p', 'Beyond the edge of the map.');
  else if (place.within) addText(about, 'p', `Estimated place on the map, within about ${place.within} m.`);
  addInfobox(about, place.infobox);
  add(box, 'ul', 'cards').append(...place.items.map(showItem));
  addLinks(add(box, 'div', 'place'), place.links);
  box.scrollTop = 0;
}

$('images').addEventListener('click', () => {
  showTab(false);
  showCurrent();
});
// From an image, the map opens at its place.
for (const id of ['places', 'tomap']) $(id).addEventListener('click', () => {
  showTab(true);
  if (!isMapped()) openMap(state.place);
  if (isNarrow()) openBrowser(false);
});
$('nearer').addEventListener('click', () => { if (townMap) townMap.zoom(0.6); });
$('farther').addEventListener('click', () => { if (townMap) townMap.zoom(1 / 0.6); });
$('whole').addEventListener('click', () => openMap());
addEventListener('keydown', e => { if (e.key === 'Escape' && isMapped() && !$('spot').hidden) openMap(); });

// --- Interface ---

function hint(text) { $('hint').textContent = text; }

// Smooth needs no instructions, the others do.
const showHint = () => hint(state.mode === 'smooth' ? '' : HINTS[state.mode]);
const modeButtons = document.querySelectorAll('[data-mode]');
for (const b of modeButtons) b.title = HINTS[b.dataset.mode];

// Shows what the page is waiting for, null when it is done.
function busy(step, fraction = null) {
  $('busy').hidden = step === null;
  if (step === null) return;
  if ($('step').textContent !== step) $('step').textContent = step;
  $('percent').textContent = fraction === null ? '' : `${Math.round(fraction * 100)}%`;
  $('progress').classList.toggle('waiting', fraction === null);
  $('progress').style.transform = fraction === null ? '' : `scaleX(${fraction})`;
}

function setMode(mode) {
  state.mode = mode;
  state.dirty = true;
  if (mode !== 'crop') state.view = mode;
  for (const b of modeButtons) b.setAttribute('aria-pressed', b.dataset.mode === mode);
  for (const l of document.querySelectorAll('[data-for]')) l.hidden = !l.dataset.for.split(' ').includes(mode);
  if (state.speed[mode]) $('speed').value = state.speed[mode];
  $('png').hidden = mode === 'crop';
  $('gif').hidden = mode !== 'wiggle' && mode !== 'smooth' && mode !== 'tilt';
  view.hidden = mode === 'crop';
  if (mode === 'crop') for (const mark of document.querySelectorAll('.mark')) mark.hidden = true;
  cardCanvas.hidden = mode !== 'crop';
  view.classList.toggle('drag', mode === 'tilt');
  if (mode === 'tilt') startTilt();
  showHint();
  showColor();
  layout();
}

// Space for a picture of this ratio. The buttons stand beside it if they fit, else above it.
function findRoom(ratio, limit) {
  const box = $('stage'), pad = getComputedStyle(box), side = name => parseFloat(pad[`padding${name}`]);
  const measure = () => ({
    maxW: box.clientWidth - side('Left') - side('Right'),
    maxH: Math.max(200, box.clientHeight - side('Top') - side('Bottom')),
  });
  box.classList.remove('topped');
  const { maxW, maxH } = measure(), free = (maxW - Math.min(maxW, limit, maxH * ratio)) / 2;
  const logo = document.fullscreenElement === box ? box.querySelector('.logo').offsetWidth : 0;
  const fits = side('Right') + free >= $('tools').offsetWidth + 24 && (!logo || side('Left') + free >= logo + 24);
  box.classList.toggle('topped', !fits);
  return fits ? { maxW, maxH } : measure();
}

function layout() {
  const box = $('stage');
  if (!state.card) return;
  if (state.mode === 'crop') {
    const { maxW, maxH } = findRoom(state.card.width / state.card.height, Infinity);
    placeMap(0, 0);
    const s = Math.min(maxW / state.card.width, maxH / state.card.height);
    cardCanvas.width = state.card.width * s;
    cardCanvas.height = state.card.height * s;
    return drawCrop();
  }
  if (!state.w) return;
  const pair = isPair(state.mode), fillable = document.fullscreenElement === box && !pair, filled = fillable && state.fill;
  $('fill').hidden = !fillable;
  $('fill').setAttribute('aria-pressed', state.fill);
  box.classList.toggle('filled', filled);
  if (pair) state.zoom = 1;
  view.style.height = 0; // the old size must not stretch the stage
  const w = pair ? state.w * 2 / 0.98 : state.w;
  if (filled) {
    const k = Math.max(box.clientWidth / w, box.clientHeight / state.h);
    box.classList.remove('topped');
    state.size = [w * k, state.h * k];
  } else {
    const wide = wantsMap() && !document.fullscreenElement && box.clientWidth >= WIDE;
    const limit = Math.min(pair ? +$('size').value : Infinity, wide ? box.clientWidth - 2 * MAP_SPACE : Infinity);
    const { maxW, maxH } = findRoom(w / state.h, limit), shown = Math.min(maxW, limit, maxH * w / state.h);
    state.size = [shown, shown * state.h / w];
  }
  placeMap(...state.size);
  place();
  sharpen();
}

// Sets the number of pixels to draw: about what the screen shows, or all for a picture to save.
function sharpen(all = false) {
  if (!state.w) return;
  const w = isPair(state.mode) ? state.w * 2 / 0.98 : state.w, most = Math.min(1, 2048 / w);
  const s = all ? most : Math.min(most, state.size[0] * state.zoom * Math.max(2, devicePixelRatio) / w) * state.quality;
  const [width, height] = [w, state.h].map(v => Math.max(1, Math.round(v * s)));
  if (view.width === width && view.height === height) return;
  view.width = width;
  view.height = height;
  if (state.mode !== 'crop') draw(state.t);
}

// Shows the picture at its zoom, with the point state.pan in the middle. A zoomed or filled picture may reach
// over the edges of the stage, but leaves no space open that it can cover.
function place() {
  const box = $('stage'), size = state.size.map(v => v * state.zoom), loose = state.zoom > 1 || box.classList.contains('filled');
  box.classList.toggle('zoomed', state.zoom > 1);
  view.style.width = size[0] + 'px';
  view.style.height = size[1] + 'px';
  view.style.left = view.style.top = '';
  state.dirty = true;
  if (!loose) {
    state.pan = [0.5, 0.5];
    return;
  }
  const middle = middleOfStage();
  const corner = [box.clientWidth, box.clientHeight].map((room, i) => {
    const wanted = middle[i] - state.pan[i] * size[i];
    return Math.max(Math.min(0, room - size[i]), Math.min(Math.max(0, room - size[i]), wanted));
  });
  state.pan = corner.map((v, i) => (middle[i] - v) / size[i]);
  view.style.left = corner[0] + 'px';
  view.style.top = corner[1] + 'px';
}

function middleOfStage() {
  const box = $('stage');
  if (box.classList.contains('filled')) return [box.clientWidth / 2, box.clientHeight / 2];
  const pad = getComputedStyle(box), side = name => parseFloat(pad[`padding${name}`]);
  return [(side('Left') + box.clientWidth - side('Right')) / 2, (side('Top') + box.clientHeight - side('Bottom')) / 2];
}

// Zooms by a factor, and brings the point of the picture at from to the point to, both in pixels of the window.
function zoomView(factor, from, to = from) {
  if (!state.w || isPair(state.mode) || state.mode === 'crop') return;
  const zoom = Math.max(1, Math.min(MOST, state.zoom * factor)), old = view.getBoundingClientRect(), box = $('stage').getBoundingClientRect();
  const point = [(from[0] - old.left) / old.width, (from[1] - old.top) / old.height], middle = middleOfStage();
  state.zoom = zoom;
  state.pan = point.map((p, i) => p + (middle[i] - (to[i] - [box.left, box.top][i])) / (state.size[i] * zoom));
  place();
}

// The buttons on a filled screen fade when nothing moves.
let idle = 0;
function wake() {
  clearTimeout(idle);
  $('stage').classList.remove('idle');
  idle = setTimeout(() => $('stage').classList.add('idle'), 2500);
}
for (const type of ['pointermove', 'pointerdown', 'keydown']) addEventListener(type, wake);

function drawCrop() {
  const ctx = cardCanvas.getContext('2d'), s = cardCanvas.width / state.card.width;
  ctx.drawImage(state.card, 0, 0, cardCanvas.width, cardCanvas.height);
  ctx.lineWidth = 3;
  ctx.strokeStyle = ctx.fillStyle = '#ff7a2f';
  for (const r of [state.rects.left, state.rects.right]) {
    ctx.strokeRect(r.x * s, r.y * s, r.w * s, r.h * s);
    ctx.fillRect((r.x + r.w) * s - 14, (r.y + r.h) * s - 14, 14, 14);
  }
}

let grab = null;
cardCanvas.addEventListener('pointerdown', e => {
  const s = state.card.width / cardCanvas.clientWidth;
  const x = e.offsetX * s, y = e.offsetY * s, near = 28 * s;
  for (const r of [state.rects.left, state.rects.right]) {
    if (Math.hypot(x - r.x - r.w, y - r.y - r.h) < near) grab = { r, resize: true, x, y };
    else if (!grab && x > r.x && x < r.x + r.w && y > r.y && y < r.y + r.h) grab = { r, x, y };
  }
  if (grab) cardCanvas.setPointerCapture(e.pointerId);
});
cardCanvas.addEventListener('pointermove', e => {
  if (!grab) return;
  const s = state.card.width / cardCanvas.clientWidth;
  const x = e.offsetX * s, y = e.offsetY * s, { left, right } = state.rects;
  if (grab.resize) {
    const maxW = state.card.width - Math.max(left.x, right.x), maxH = state.card.height - Math.max(left.y, right.y);
    left.w = right.w = Math.max(60, Math.min(maxW, left.w + x - grab.x));
    left.h = right.h = Math.max(60, Math.min(maxH, left.h + y - grab.y));
  } else {
    grab.r.x = Math.max(0, Math.min(state.card.width - grab.r.w, grab.r.x + x - grab.x));
    grab.r.y = Math.max(0, Math.min(state.card.height - grab.r.h, grab.r.y + y - grab.y));
  }
  grab.x = x;
  grab.y = y;
  state.cropped = true;
  drawCrop();
});
for (const type of ['pointerup', 'pointercancel']) cardCanvas.addEventListener(type, () => { grab = null; });

followHands(view, {
  move: zoomView,
  end: () => sharpen(),
  tap2(point) {
    zoomView(state.zoom > 1 ? 0 : 2.5, point);
    sharpen();
  },
});
let wheeled = 0;
// Outside full screen the wheel scrolls the page. A pinch on a trackpad comes as a wheel with Ctrl.
view.addEventListener('wheel', e => {
  if (!e.ctrlKey && !document.fullscreenElement) return;
  e.preventDefault();
  const pixels = e.deltaY * (e.deltaMode === 1 ? 30 : 1) * (e.ctrlKey ? 4 : 1);
  zoomView(Math.exp(-pixels * 0.0012), [e.clientX, e.clientY]);
  clearTimeout(wheeled);
  wheeled = setTimeout(sharpen, 150);
}, { passive: false });
view.addEventListener('pointermove', e => {
  if (state.mode === 'tilt') state.target = Math.max(-1, Math.min(1, 2 * e.offsetX / view.clientWidth - 1));
});

let rest = null;
function onTilt(e) {
  if (state.mode !== 'tilt' || e.gamma === null) return;
  const turned = screen.orientation ? screen.orientation.angle : window.orientation || 0;
  const angle = turned === 90 ? e.beta : turned === 270 || turned === -90 ? -e.beta : e.gamma;
  if (rest === null || Math.abs(angle - rest) > 60) rest = angle;
  rest += (angle - rest) * 0.01;
  state.target = Math.max(-1, Math.min(1, (angle - rest) / 12));
}

async function startTilt() {
  if (!window.DeviceOrientationEvent) return;
  try {
    if (DeviceOrientationEvent.requestPermission && await DeviceOrientationEvent.requestPermission() !== 'granted') return;
  } catch (error) { return; }
  rest = null;
  window.addEventListener('deviceorientation', onTilt);
}

function foldControls(folded) {
  $('panel').classList.toggle('folded', folded);
  $('dock').setAttribute('aria-expanded', !folded);
}

$('dock').addEventListener('click', () => {
  foldControls(!$('panel').classList.contains('folded'));
  saveSettings();
});

$('controls').addEventListener('click', async e => {
  const mode = e.target.dataset.mode;
  if (!mode) return;
  if (state.cropped && mode !== 'crop') {
    state.cropped = false;
    state.view = mode;
    await refresh();
  } else setMode(mode);
  saveSettings();
});
$('speed').addEventListener('input', e => { state.speed[state.mode] = +e.target.value; });
for (const id of ['focus', 'ghost']) $(id).addEventListener('input', () => { state.dirty = true; });
$('size').addEventListener('input', layout);
for (const id of ['speed', ...SLIDERS]) $(id).addEventListener('change', saveSettings);
$('more').addEventListener('click', e => { if (e.target.closest('button')) $('more').open = false; });
addEventListener('pointerdown', e => { if (!e.target.closest('#more')) $('more').open = false; });
addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !$('more').open) return;
  $('more').open = false;
  $('more').firstElementChild.focus();
});
$('fill').addEventListener('click', () => {
  state.fill = !state.fill;
  layout();
  wake();
  saveSettings();
});
$('glasses').addEventListener('change', () => {
  state.dirty = true;
  saveSettings();
});
$('swap').addEventListener('click', () => {
  state.swap = !state.swap;
  refresh();
});
$('color').addEventListener('click', () => {
  state.color = !state.color;
  showColor();
  saveSettings();
});
for (const [panel, button] of Object.entries(PANELS)) $(button).addEventListener('click', () => {
  state.panel = state.panel === panel ? null : panel;
  showPanel();
  layout();
  saveSettings();
});
$('where').addEventListener('click', () => {
  state.mapped = !state.mapped;
  $('where').setAttribute('aria-pressed', state.mapped);
  layout();
  saveSettings();
});
$('mirror').addEventListener('click', () => {
  state.mirror = !state.mirror;
  refresh();
});
$('full').addEventListener('click', () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else $('stage').requestFullscreen();
});
$('full').hidden = !document.fullscreenEnabled;
document.addEventListener('fullscreenchange', () => {
  const full = !!document.fullscreenElement;
  $('full').textContent = full ? 'Exit' : 'Full screen';
  $('full').setAttribute('aria-label', full ? 'Exit full screen' : 'Full screen');
  layout();
});

function save(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

$('png').addEventListener('click', () => {
  sharpen(true);
  const c = makeCanvas(view.width, view.height), ctx = c.getContext('2d');
  ctx.drawImage(view, 0, 0);
  sharpen();
  c.toBlob(blob => save(blob, `iiif-stereoviewer-${state.mode}.png`));
});

$('gif').addEventListener('click', async () => {
  hint('Writing the GIF...');
  await nextPaint();
  const s = Math.min(1, 640 / state.w);
  const c = makeCanvas(state.w * s, state.h * s), ctx = c.getContext('2d', { willReadFrequently: true });
  const wiggle = state.mode === 'wiggle';
  const count = wiggle ? 2 : 16;
  const delay = wiggle ? 500 / state.speed.wiggle : Math.max(20, 1000 / state.speed.smooth / count);
  const frames = [];
  for (let i = 0; i < count; i++) {
    draw(wiggle ? i : viewpoint(Math.sin(2 * Math.PI * i / count)));
    ctx.drawImage(view, 0, 0, c.width, c.height);
    frames.push(ctx.getImageData(0, 0, c.width, c.height).data);
  }
  save(new Blob([encodeGif(frames, c.width, c.height, delay, isColored())], { type: 'image/gif' }), 'iiif-stereoviewer.gif');
  showHint();
});

$('iiif').addEventListener('submit', e => {
  e.preventDefault();
  const ref = $('ref').value.trim();
  history.pushState(null, '', manifestLink(ref));
  loadManifest(ref);
});
$('open').addEventListener('click', () => $('file').click());
$('file').addEventListener('change', e => {
  openFile(e.target.files[0]);
  e.target.value = '';
});
addEventListener('dragover', e => { e.preventDefault(); if (!isClosed()) document.body.classList.add('over'); });
addEventListener('dragleave', () => document.body.classList.remove('over'));
addEventListener('drop', e => {
  e.preventDefault();
  document.body.classList.remove('over');
  openFile(e.dataTransfer.files[0]);
});
new ResizeObserver(layout).observe($('stage'));

restoreSettings();
if (gl) {
  setupGl();
  requestAnimationFrame(frame);
  const query = new URLSearchParams(location.search), src = query.get('src');
  // The default collection is optional: pages opened as a file cannot read it.
  const shelf = query.get('collection');
  $('start').hidden = true;
  collectionReady = (shelf === 'none' ? Promise.resolve() : loadCollection(shelf || 'collections/china.json'))
    .catch(() => { if (shelf) hint('Could not open the collection.'); })
    .then(() => {
      $('start').hidden = isClosed() || !!state.card;
      $('open').hidden = isClosed();
      if (!isClosed() || state.card) return;
      if (collection.map && !query.get('manifest') && !src) {
        showTab(!!query.get('place'));
        showMap(query.get('place'));
      } else hint('Choose an image from the collection.');
    });
  if (query.get('manifest')) loadManifest(query.get('manifest'), Number(query.get('page')) || 1);
  else if (src) loadUrl(src);
} else {
  hint('This browser does not support WebGL.');
}
