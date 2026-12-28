'use strict';

const $ = id => document.getElementById(id);
const view = $('view'), cardCanvas = $('card');

const HINTS = {
  wiggle: 'Alternates the two photos. Move Focus until your subject stands still.',
  smooth: 'Glides between the two viewpoints using a computed depth map.',
  tilt: 'Drag across the photo, or tilt your phone, to look around.',
  parallel: 'Relax your eyes as if looking far behind the screen until a third, middle image appears.',
  cross: 'Cross your eyes slightly until a third, middle image appears.',
  anaglyph: 'Needs red/cyan glasses, red on the left eye.',
  crop: 'Drag the frames onto the two photos. Drag a bottom right corner to resize both.',
};
const DEFAULT_SPEED = { wiggle: 3, smooth: 0.7 };

const state = {
  card: null, rects: null, detected: true, mode: 'wiggle', swap: false, mirror: false,
  speed: { ...DEFAULT_SPEED }, w: 0, h: 0, near: 0, far: 0, look: 0, target: 0, dirty: false,
};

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
uniform sampler2D left, right, depth;
uniform vec2 range;
uniform float focus, t, zoom, gap;
uniform int kind;
float disparity(vec2 p) { return mix(range.x, range.y, texture2D(depth, p).r); }
vec3 eye(vec2 p, float which) {
  return which < .5 ? texture2D(left, p).rgb : texture2D(right, vec2(p.x - focus, p.y)).rgb;
}
vec3 between(vec2 p) {
  float d = focus;
  for (int i = 0; i < 8; i++) d = mix(d, disparity(vec2(p.x + t * (d - focus), p.y)), .7);
  float u = p.x + t * (d - focus);
  return mix(texture2D(left, vec2(u, p.y)).rgb, texture2D(right, vec2(u - d, p.y)).rgb, clamp(t, 0., 1.));
}
float luma(vec3 c) { return dot(c, vec3(.299, .587, .114)); }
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
    else c = vec3(luma(eye(p, 0.)), vec2(luma(eye(p, 1.))));
  }
  gl_FragColor = vec4(c, 1.);
}`;

const uniforms = {};
const textures = {};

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
  for (const name of ['left', 'right', 'depth', 'range', 'focus', 't', 'zoom', 'gap', 'kind']) {
    uniforms[name] = gl.getUniformLocation(program, name);
  }
  ['left', 'right', 'depth'].forEach((name, unit) => {
    textures[name] = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, textures[name]);
    for (const [key, value] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR]]) gl.texParameteri(gl.TEXTURE_2D, key, value);
    gl.uniform1i(uniforms[name], unit);
  });
}

function upload(name, source, w, h) {
  gl.activeTexture(gl.TEXTURE0 + ['left', 'right', 'depth'].indexOf(name));
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  if (w) gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, w, h, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, source);
  else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
}

const isPair = mode => mode === 'parallel' || mode === 'cross';

function draw(t) {
  const { mode, near, far } = state;
  const focus = far + (near - far) * +$('focus').value;
  const reach = Math.max(near - focus, focus - far);
  const depth = mode === 'smooth' || mode === 'tilt' ? +$('depth').value : 1;
  gl.viewport(0, 0, view.width, view.height);
  gl.uniform2f(uniforms.range, far, near);
  gl.uniform1f(uniforms.focus, focus);
  gl.uniform1f(uniforms.t, mode === 'cross' ? 1 : t);
  gl.uniform1f(uniforms.zoom, 1 - 2 * Math.min(0.1, reach * (0.5 + depth / 2)));
  gl.uniform1f(uniforms.gap, 0.02);
  gl.uniform1i(uniforms.kind, { wiggle: 0, smooth: 1, tilt: 1, parallel: 2, cross: 2, anaglyph: 3 }[mode]);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}

const viewpoint = s => 0.5 + 0.5 * s * +$('depth').value;

function frame(now) {
  requestAnimationFrame(frame);
  if (!state.w || state.mode === 'crop') return;
  const seconds = now / 1000;
  if (state.mode === 'wiggle') draw(Math.floor(seconds * state.speed.wiggle * 2) % 2);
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
  return Stereo.toGray(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
}

function cut(rect) {
  const c = makeCanvas(rect.w, rect.h), ctx = c.getContext('2d');
  if (state.mirror) ctx.setTransform(-1, 0, 0, 1, c.width, 0);
  ctx.drawImage(state.card, rect.x, rect.y, rect.w, rect.h, 0, 0, c.width, c.height);
  return c;
}

function process() {
  // Mirroring also exchanges the eyes, which keeps the depth.
  let a = cut(state.rects.left), b = cut(state.rects.right);
  if (state.swap !== state.mirror) [a, b] = [b, a];
  const w = a.width, h = a.height;

  const matchWidth = Math.min(800, w);
  const m = Stereo.align(grayOf(a, 0, 0, w, h, matchWidth), grayOf(b, 0, 0, w, h, matchWidth));

  if (state.checkOrder) {
    state.checkOrder = false;
    if (m.reversed) {
      state.swap = true;
      return process();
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

  // Fractions of the photo width become fractions of the common area.
  const near = m.near * w / (x1 - x0), far = m.far * w / (x1 - x0);
  let dw = Math.min(800, L.width);
  const volume = dw * dw * L.height / L.width * dw * (near - far);
  if (volume > 2e7) dw = Math.round(dw * Math.cbrt(2e7 / volume));
  const gl_ = grayOf(L, 0, 0, L.width, L.height, dw), gr = grayOf(R, 0, 0, L.width, L.height, dw);
  const disparity = Stereo.disparity(gl_, gr, near * dw, far * dw);
  const bytes = new Uint8Array(disparity.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Math.max(0, Math.min(255, 255 * (disparity[i] / dw - far) / (near - far)));

  upload('left', L);
  upload('right', R);
  upload('depth', bytes, gl_.w, gl_.h);
  Object.assign(state, { w: L.width, h: L.height, near, far, matches: m.matches });
}

const nextPaint = () => new Promise(done => requestAnimationFrame(() => setTimeout(done)));

async function refresh() {
  hint('Aligning the photos and computing depth...');
  await nextPaint();
  process();
  $('swap').setAttribute('aria-pressed', state.swap);
  $('mirror').setAttribute('aria-pressed', state.mirror);
  setMode(state.mode === 'crop' ? 'wiggle' : state.mode);
  if (!state.matches) hint('Could not align the photos. Use Crop to place the frames.');
}

async function load(source, info = null) {
  hint('Reading the scan...');
  try {
    const image = await createImageBitmap(source);
    const s = Math.min(1, 5000 / Math.max(image.width, image.height));
    const card = makeCanvas(image.width * s, image.height * s);
    card.getContext('2d').drawImage(image, 0, 0, card.width, card.height);
    const w = Math.min(700, card.width), up = card.width / w;
    const found = Stereo.findPhotos(grayOf(card, 0, 0, card.width, card.height, w));
    for (const r of [found.left, found.right]) for (const key in r) r[key] *= up;
    Object.assign(state, { card, rects: found, swap: false, mirror: found.plate, checkOrder: true, mode: 'wiggle' });
  } catch (error) {
    hint('This file could not be read as an image.');
    return;
  }
  $('start').hidden = true;
  showSource(info);
  $('controls').hidden = false;
  await refresh();
}

// Manifests may contain markup, only the text is used.
const plain = html => new DOMParser().parseFromString(html.replace(/<br\s*\/?>/gi, '\n'), 'text/html').body.textContent.trim();

function showSource(info) {
  const box = $('source');
  box.replaceChildren();
  box.hidden = !info;
  if (!info) return;
  const add = (parent, tag, content) => {
    const e = document.createElement(tag);
    e.textContent = content;
    return parent.appendChild(e);
  };
  const link = (parent, content, href) => Object.assign(add(parent, 'a', content), { href, target: '_blank', rel: 'noopener' });
  link(box, plain(info.title) || 'Source', info.link);
  const [first, ...rest] = plain(info.rights).split(/\r?\n/);
  if (!first && !info.license) return;
  const details = add(box, 'details', '');
  add(details, 'summary', first && first.length < 80 ? first : 'Rights');
  const body = (first.length < 80 ? rest : [first, ...rest]).join('\n').trim();
  if (body) add(details, 'p', body);
  if (info.license) link(details, info.license, info.license);
}

async function loadManifest(ref, page = 1) {
  hint('Reading the manifest...');
  try {
    const url = Iiif.manifestUrl(ref.trim());
    const get = async address => {
      const response = await fetch(address);
      if (!response.ok) throw new Error(`the server answered ${response.status}`);
      return response;
    };
    const response = await get(url);
    // Each photo is shown at 2048 pixels at most, phones need less.
    const info = Iiif.parse(await response.json(), response.url, page, Math.min(screen.width, screen.height) < 600 ? 3000 : 5000);
    hint('Fetching the image...');
    await load(await (await get(info.image)).blob(), info);
  } catch (error) {
    const reason = error instanceof SyntaxError ? 'this is not a manifest'
      : error instanceof TypeError ? 'it was not found, or the library does not allow other sites to read it'
      : error.message;
    hint(`Could not open the manifest: ${reason}.`);
  }
}

// --- Interface ---

function hint(text) { $('hint').textContent = text; }

function setMode(mode) {
  state.mode = mode;
  state.dirty = true;
  for (const b of $('modes').children) b.setAttribute('aria-pressed', b.dataset.mode === mode);
  for (const l of document.querySelectorAll('[data-for]')) l.hidden = !l.dataset.for.split(' ').includes(mode);
  if (state.speed[mode]) $('speed').value = state.speed[mode];
  $('png').hidden = mode === 'crop';
  $('gif').hidden = mode !== 'wiggle' && mode !== 'smooth' && mode !== 'tilt';
  view.hidden = mode === 'crop';
  cardCanvas.hidden = mode !== 'crop';
  view.classList.toggle('drag', mode === 'tilt');
  hint(HINTS[mode]);
  layout();
}

function layout() {
  const box = $('stage');
  const maxW = box.clientWidth - 24, maxH = Math.max(200, box.clientHeight - 24);
  if (state.mode === 'crop') {
    const s = Math.min(maxW / state.card.width, maxH / state.card.height);
    cardCanvas.width = state.card.width * s;
    cardCanvas.height = state.card.height * s;
    return drawCrop();
  }
  if (!state.w) return;
  const pair = isPair(state.mode);
  const w = pair ? state.w * 2 / 0.98 : state.w;
  let shown = Math.min(maxW, maxH * w / state.h);
  if (pair) shown = Math.min(shown, +$('size').value);
  view.style.width = shown + 'px';
  view.style.height = shown * state.h / w + 'px';
  const s = Math.min(1, 2048 / w);
  view.width = Math.round(w * s);
  view.height = Math.round(state.h * s);
  state.dirty = true;
}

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

$('modes').addEventListener('click', async e => {
  const mode = e.target.dataset.mode;
  if (!mode) return;
  if (mode === 'tilt') startTilt();
  if (state.cropped && mode !== 'crop') {
    state.cropped = false;
    state.mode = mode;
    await refresh();
  } else setMode(mode);
});
$('speed').addEventListener('input', e => { state.speed[state.mode] = +e.target.value; });
$('focus').addEventListener('input', () => { state.dirty = true; });
$('size').addEventListener('input', layout);
$('swap').addEventListener('click', () => {
  state.swap = !state.swap;
  refresh();
});
$('mirror').addEventListener('click', () => {
  state.mirror = !state.mirror;
  refresh();
});
$('full').addEventListener('click', () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else if ($('stage').requestFullscreen) $('stage').requestFullscreen();
  else hint('This browser has no full screen mode for pages.');
});

function save(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

$('png').addEventListener('click', () => view.toBlob(blob => save(blob, `retroviewer-${state.mode}.png`)));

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
  save(new Blob([encodeGif(frames, c.width, c.height, delay)], { type: 'image/gif' }), 'retroviewer.gif');
  hint(HINTS[state.mode]);
});

$('iiif').addEventListener('submit', e => {
  e.preventDefault();
  const ref = $('ref').value.trim();
  history.replaceState(null, '', `?manifest=${encodeURIComponent(ref)}`);
  loadManifest(ref);
});
$('open').addEventListener('click', () => $('file').click());
$('file').addEventListener('change', e => {
  if (e.target.files[0]) load(e.target.files[0]);
  e.target.value = '';
});
addEventListener('dragover', e => { e.preventDefault(); document.body.classList.add('over'); });
addEventListener('dragleave', () => document.body.classList.remove('over'));
addEventListener('drop', e => {
  e.preventDefault();
  document.body.classList.remove('over');
  if (e.dataTransfer.files[0]) load(e.dataTransfer.files[0]);
});
new ResizeObserver(layout).observe($('stage'));

if (gl) {
  setupGl();
  requestAnimationFrame(frame);
  const query = new URLSearchParams(location.search), src = query.get('src');
  if (query.get('manifest')) loadManifest(query.get('manifest'), Number(query.get('page')) || 1);
  else if (src) fetch(src).then(r => r.ok ? r.blob() : Promise.reject()).then(load).catch(() => hint(`Could not load ${src}.`));
} else {
  hint('This browser does not support WebGL.');
}
