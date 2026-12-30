// Draws the frames of a film inside the viewer page. bin/make-film.js loads it.
(function () {
  'use strict';

  const FPS = 30, W = 1920, H = 1080;
  const GOLD = '#d9a45b', INK = '#f3ebe0', DARK = '#1b1714';
  // Moments in the opening, and the length of a dissolve and of a map, in frames.
  const PAIR = 125, MERGE = 195, FIRST = 270, DISSOLVE = 30, MAP = 66, MAP_OUT = 22;

  // Casts a ray per pixel into the depth map, for a camera that moves sideways (T)
  // and forward (F). Gaps behind near objects are filled from the right photo.
  const FRAGMENT = `
    precision highp float;
    varying vec2 uv;
    uniform sampler2D L, R, D, LT, RT;
    uniform vec2 range, pivot, view;
    uniform float T, F, zoom, asp, wash;
    float disp(vec2 p) { return mix(range.x, range.y, texture2D(D, p).r); }
    float luma(vec3 k) { return dot(k, vec3(.299, .587, .114)); }
    vec3 tint(vec3 k, vec3 t, float m) {
      return mix(k, clamp(vec3(luma(k)) + (t - 128. / 255.) * 1.15, 0., 1.), m);
    }
    // Is this point of the background hidden in the right photo?
    bool blocked(float x, float y, float e, float span) {
      for (int i = 0; i < 9; i++) {
        float z = mix(range.y, e + .12 * span, float(i) / 8.);
        if (z <= e) return false;
        if (disp(vec2(x + z, y)) >= z - .03 * span) return true;
      }
      return false;
    }
    void main() {
      vec2 o = (uv - .5) / zoom;
      o.y /= ${(W / H).toFixed(5)};
      float span = range.y - range.x, inf = range.x - .35 * span;
      vec2 c = vec2(pivot.x, pivot.y / asp), v = vec2(view.x, view.y / asp) + o - c, side = vec2(T, 0.);
      float hi = range.y + .02 * span, lo = range.x - .02 * span, before = hi, a = hi, b = lo;
      vec2 s;
      bool hit = false;
      for (int i = 0; i < 60; i++) {
        float e = mix(hi, lo, float(i) / 59.), q = e - inf;
        s = c + side * q + v * (1. - F * q);
        if (disp(vec2(s.x, s.y * asp)) >= e) { a = before; b = e; hit = true; break; }
        before = e;
      }
      if (hit) for (int i = 0; i < 6; i++) {
        float e = (a + b) * .5, q = e - inf;
        s = c + side * q + v * (1. - F * q);
        if (disp(vec2(s.x, s.y * asp)) >= e) b = e; else a = e;
      }
      float d = b, q = d - inf;
      s = c + side * q + v * (1. - F * q);
      vec2 t = vec2(s.x, s.y * asp), r = vec2(t.x - d, t.y);
      float m = smoothstep(0., .16, wash * 1.32 - .08 - uv.x + .05 * sin(uv.y * 9.));
      vec3 col = mix(tint(texture2D(L, t).rgb, texture2D(LT, t).rgb, m),
                     tint(texture2D(R, r).rgb, texture2D(RT, r).rgb, m), clamp(T, 0., 1.));
      float mn = 9., mx = -9.;
      for (int i = -5; i <= 5; i++) {
        float z = disp(t + vec2(float(i) * .0022, 0.));
        mn = min(mn, z);
        mx = max(mx, z);
      }
      float steep = abs(disp(t + vec2(.0022, 0.)) - disp(t - vec2(.0022, 0.))) / span;
      float gap = smoothstep(.10, .22, steep) * (1. - smoothstep(.55, .85, (d - mn) / max(mx - mn, .0001))) * smoothstep(0., .3, T);
      if (gap > .01) {
        float z = mn - inf;
        vec2 p = c + side * z + v * (1. - F * z);
        float y = p.y * asp, x = p.x - mn;
        for (int i = 0; i < 9; i++) { if (!blocked(x, y, mn, span)) break; x += .005; }
        col = mix(col, tint(texture2D(R, vec2(x, y)).rgb, texture2D(RT, vec2(x, y)).rgb, m), gap);
      }
      col += vec3(.85, .64, .36) * m * (1. - m) * 1.4 * step(.001, wash) * step(wash, .999);
      vec2 g = uv - .5;
      gl_FragColor = vec4(col * (1. - .55 * dot(g, g)), 1.);
    }`;
  const TEXTURES = { left: 'L', right: 'R', depth: 'D', leftTint: 'LT', rightTint: 'RT' };

  const clamp = t => Math.max(0, Math.min(1, t));
  const ease = t => { t = clamp(t); return t * t * (3 - 2 * t); };
  const mix = (a, b, t) => a + (b - a) * t;
  const part = (i, a, b) => clamp((i - a) / (b - a));
  // Visible from a to b, with soft ends
  const between = (i, a, b, fadeIn, fadeOut) => Math.min(ease(part(i, a, a + fadeIn)), 1 - ease(part(i, b - fadeOut, b)));
  // Constant speed with a soft start and stop
  const drift = t => {
    const r = 0.2, k = 2 * r * (1 - r);
    t = clamp(t);
    return t < r ? t * t / k : t > 1 - r ? 1 - (1 - t) * (1 - t) / k : (t - r / 2) / (1 - r);
  };

  function newCanvas(w, h) {
    return Object.assign(document.createElement('canvas'), { width: w, height: h });
  }

  const sources = {}, loaded = {};
  const page = newCanvas(W, H), ctx = page.getContext('2d');
  const screen = newCanvas(W, H), g = screen.getContext('webgl', { preserveDrawingBuffer: true });
  const program = g.createProgram(), uniform = name => g.getUniformLocation(program, name);
  const land = new Path2D(ChinaMap.land), rivers = new Path2D(ChinaMap.rivers);
  let film, scenes, places, last, end, wall, focus, logo;

  function setup() {
    for (const [type, source] of [[g.VERTEX_SHADER, VERTEX], [g.FRAGMENT_SHADER, FRAGMENT]]) {
      const shader = g.createShader(type);
      g.shaderSource(shader, source);
      g.compileShader(shader);
      if (!g.getShaderParameter(shader, g.COMPILE_STATUS)) throw new Error(g.getShaderInfoLog(shader));
      g.attachShader(program, shader);
    }
    g.linkProgram(program);
    g.useProgram(program);
    g.bindBuffer(g.ARRAY_BUFFER, g.createBuffer());
    g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), g.STATIC_DRAW);
    const corner = g.getAttribLocation(program, 'p');
    g.enableVertexAttribArray(corner);
    g.vertexAttribPointer(corner, 2, g.FLOAT, false, 0, 0);
    g.pixelStorei(g.UNPACK_ALIGNMENT, 1);
    Object.values(TEXTURES).forEach((name, i) => g.uniform1i(uniform(name), i));
    // Keep what the viewer sends to its own textures
    const send = window.upload;
    window.upload = (name, ...image) => { sources[name] = image; send(name, ...image); };
    window.release = () => {}; // the film still needs the pictures
  }

  // --- Scenes ---

  async function start(script, music) {
    film = script;
    places = Object.fromEntries(Object.entries(film.places).map(([name, at]) => [name, ChinaMap.project(at)]));
    let at = FIRST;
    scenes = film.scenes.map(scene => {
      const from = at;
      at += Math.round(scene.seconds * FPS);
      return { ...scene, start: from, end: at };
    });
    last = at;
    end = last + Math.round(film.closing.seconds * FPS);
    film.credit = music ? film.music.credit : [];
    await makeWall();
    return end;
  }

  // The scenes that must be loaded for frame i, as [number, image].
  function needed(i) {
    if (i < PAIR) return [];
    return scenes.map((s, n) => [n, s.image]).filter(([n]) => i >= (n ? scenes[n].start : PAIR) && i < scenes[n].end + MAP);
  }

  // Take over the pair that the viewer has open.
  async function add(n) {
    await process();
    const textures = Object.keys(TEXTURES).map((name, i) => {
      const [source, w, h] = sources[name], texture = g.createTexture();
      g.activeTexture(g.TEXTURE0 + i);
      g.bindTexture(g.TEXTURE_2D, texture);
      for (const key of [g.TEXTURE_WRAP_S, g.TEXTURE_WRAP_T]) g.texParameteri(g.TEXTURE_2D, key, g.CLAMP_TO_EDGE);
      for (const key of [g.TEXTURE_MIN_FILTER, g.TEXTURE_MAG_FILTER]) g.texParameteri(g.TEXTURE_2D, key, g.LINEAR);
      if (w) g.texImage2D(g.TEXTURE_2D, 0, g.LUMINANCE, w, h, 0, g.LUMINANCE, g.UNSIGNED_BYTE, source);
      else g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, source);
      return texture;
    });
    loaded[n] = { textures, left: sources.left[0], right: sources.right[0], near: state.near, far: state.far, asp: state.w / state.h };
    return Boolean(state.layer);
  }

  function drop(n) {
    loaded[n].textures.forEach(texture => g.deleteTexture(texture));
    delete loaded[n];
  }

  function camera(n, i) {
    const s = scenes[n], from = s.start + (s.map ? MAP - MAP_OUT : 0);
    const t = drift((i - from) / (s.end + DISSOLVE - from));
    const [x, y, zoom] = s.from.map((v, k) => mix(v, s.to[k], t));
    return { side: 0.6 * t, push: s.push * t, x, y, zoom };
  }

  function drawScene(n, i, alpha = 1) {
    const s = scenes[n], pic = loaded[n], cam = camera(n, i), shown = opened(n);
    pic.textures.forEach((texture, k) => {
      g.activeTexture(g.TEXTURE0 + k);
      g.bindTexture(g.TEXTURE_2D, texture);
    });
    g.uniform2f(uniform('range'), pic.far, pic.near);
    g.uniform2f(uniform('pivot'), ...s.pivot);
    g.uniform2f(uniform('view'), cam.x, cam.y);
    g.uniform1f(uniform('T'), cam.side);
    g.uniform1f(uniform('F'), cam.push / ((pic.near - pic.far) * 1.35));
    g.uniform1f(uniform('zoom'), cam.zoom);
    g.uniform1f(uniform('asp'), pic.asp);
    g.uniform1f(uniform('wash'), s.title ? ease(part(i, shown + 15, shown + 80)) : 1);
    g.drawArrays(g.TRIANGLE_STRIP, 0, 4);
    ctx.globalAlpha = alpha;
    ctx.drawImage(screen, 0, 0);
    ctx.globalAlpha = 1;
  }

  // The frame where the scene is free of the dissolve or map before it.
  const opened = n => scenes[n].start + (scenes[n].map ? MAP : n ? DISSOLVE : 0);

  // --- Drawing ---

  function cover(alpha) {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = DARK;
    ctx.fillRect(0, 0, W, H);
    ctx.globalAlpha = 1;
  }

  function write(string, x, y, size, color, alpha, align = 'left') {
    if (alpha <= 0) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.font = `${size}px "EB Garamond", serif`;
    ctx.shadowColor = 'rgba(0, 0, 0, .75)';
    ctx.shadowBlur = 18;
    ctx.fillText(string, x, y);
    ctx.restore();
  }

  function drawLabel(i, s, from) {
    const alpha = between(i, from, s.end + 1, 14, 10);
    if (alpha <= 0) return;
    const shade = ctx.createLinearGradient(0, H - 330, 0, H);
    shade.addColorStop(0, 'rgba(15, 12, 10, 0)');
    shade.addColorStop(1, 'rgba(15, 12, 10, .8)');
    ctx.globalAlpha = alpha;
    ctx.fillStyle = shade;
    ctx.fillRect(0, H - 330, W, 330);
    ctx.globalAlpha = 1;
    const x = 30 * Math.pow(1 - part(i, from, from + 20), 3);
    write(s.title, 90 + x, H - 122, 78, INK, alpha);
    write(s.subtitle, 92 + x, H - 70, 38, GOLD, alpha);
  }

  // The map with center (cx, cy), drawn up to `drawn`, with a dot at `at`.
  function drawMap({ x, y, scale, cx, cy, drawn = 1, alpha, at, from, pulse }) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale, scale);
    ctx.translate(-cx, -cy);
    ctx.lineJoin = ctx.lineCap = 'round';
    ctx.strokeStyle = ctx.fillStyle = GOLD;
    ctx.globalAlpha = alpha;
    ctx.setLineDash([1300]);
    ctx.lineDashOffset = 1300 * (1 - drawn);
    ctx.lineWidth = 2.6 / scale + 0.15;
    ctx.stroke(land);
    ctx.globalAlpha = alpha * 0.5;
    ctx.setLineDash([260]);
    ctx.lineDashOffset = 260 * (1 - clamp(drawn * 1.6 - 0.6));
    ctx.lineWidth = 1.4 / scale + 0.1;
    ctx.stroke(rivers);
    ctx.setLineDash([]);
    if (at) {
      const r = Math.max(9 / scale, 1.6), dot = size => { ctx.beginPath(); ctx.arc(...at, size, 0, 7); ctx.fill(); };
      ctx.globalAlpha = alpha;
      if (from) {
        ctx.lineWidth = 2.4 / scale;
        ctx.beginPath();
        ctx.moveTo(...from);
        ctx.lineTo(...at);
        ctx.stroke();
      }
      ctx.globalAlpha = alpha * 0.35 * (1 - pulse % 1);
      dot(r * (1 + 3 * (pulse % 1)));
      ctx.globalAlpha = alpha;
      dot(r);
    }
    ctx.restore();
  }

  function drawTitle(i) {
    const first = places[scenes[0].place];
    drawMap({ x: 1290, y: H / 2, scale: 5.6, cx: 100, cy: 85, drawn: ease(part(i, 0, 80)), alpha: 1 - ease(part(i, PAIR - 10, PAIR + 15)), at: i > 65 && first, pulse: i / 40 });
    const alpha = between(i, 14, PAIR, 30, 22);
    film.title.forEach((line, k) => write(line, 110, 470 + 140 * k, 150, INK, alpha));
    film.subtitle.forEach((line, k) => write(line, 116, 690 + 48 * k, 40, GOLD, alpha));
  }

  // The two photos side by side, that slide into the first scene.
  function drawPair(i, alpha = 1) {
    const pic = loaded[0], cam = camera(0, FIRST), m = ease(part(i, MERGE, FIRST));
    const fw = W * cam.zoom, fh = fw / pic.asp, pw = 860, ph = pw / pic.asp;
    const box = (image, x, a) => {
      ctx.globalAlpha = a * alpha;
      ctx.drawImage(image, mix(x, W / 2 - cam.x * fw, m), mix((H - ph) / 2 - 10, H / 2 - cam.y * fh, m), mix(pw, fw, m), mix(ph, fh, m));
      ctx.globalAlpha = 1;
    };
    const shown = ease(part(i, PAIR, PAIR + 30));
    box(pic.left, W / 2 - pw - 14, shown);
    if (m < 1) box(pic.right, W / 2 + 14, shown * (1 - m) * mix(1, 0.5, clamp(m * 3)));
    write(film.pair, W / 2, H - 36, 40, GOLD, between(i, PAIR + 14, MERGE + 10, 20, 16), 'center');
  }

  function drawJourney(n, i) {
    const s = scenes[n], out = s.start + MAP;
    if (i < out - MAP_OUT) drawScene(n - 1, Math.min(i, s.start + DISSOLVE - 1));
    else drawScene(n, i);
    const alpha = between(i, s.start, out, 20, 20), t = ease(part(i, s.start + 12, s.start + 50));
    const from = places[scenes[n - 1].place], to = places[s.place];
    cover(alpha);
    drawMap({ x: W / 2, y: H / 2, scale: 10, cx: 107, cy: 82, alpha, from, at: from.map((v, k) => mix(v, to[k], t)), pulse: i / 40 });
  }

  function drawNote(i) {
    let from = FIRST + 60, alpha = 0;
    for (const s of [...scenes.filter(s => s.map), { start: last - 7 }]) {
      alpha = Math.max(alpha, between(i, from, s.start + 8, 10, 10));
      from = s.start + MAP;
    }
    write(film.note, W - 60, H - 40, 24, INK, 0.75 * alpha, 'right');
  }

  // --- Closing: all images of the collection ---

  const COLUMNS = 36, CELL_W = 80, CELL_H = 68;

  async function makeWall() {
    const images = [...$('items').querySelectorAll('img')];
    wall = newCanvas(COLUMNS * CELL_W, Math.ceil(images.length / COLUMNS) * CELL_H);
    const c = wall.getContext('2d');
    const read = async src => { const image = new Image(); image.src = src; await image.decode(); return image; };
    await Promise.all(images.map(async ({ src }, k) => {
      const x = k % COLUMNS * CELL_W, y = Math.floor(k / COLUMNS) * CELL_H;
      c.drawImage(await read(src), x, y, CELL_W - 3, CELL_H - 3);
      if (src.includes(scenes.at(-1).image)) focus = [x + CELL_W / 2, y + CELL_H / 2];
    }));
    focus ||= [wall.width / 2, wall.height / 2];
    logo = await read('logo.svg');
  }

  function drawClosing(i) {
    if (i < last + 46) drawScene(scenes.length - 1, Math.min(i, last + DISSOLVE - 1));
    const near = 2.2, fit = W / wall.width, zoom = mix(near, 1, drift((i - last) / 210)), t = (1 / zoom - 1 / near) / (1 - 1 / near);
    const center = [[W, wall.width], [H, wall.height]].map(([size, all], k) => {
      const half = size / 2 / (fit * near);
      return mix(Math.min(Math.max(focus[k], half), all - half), all / 2, t);
    });
    const alpha = ease(part(i, last, last + 45));
    cover(alpha);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.imageSmoothingQuality = 'high';
    ctx.translate(W / 2, H / 2);
    ctx.scale(fit * zoom, fit * zoom);
    ctx.drawImage(wall, -center[0], -center[1]);
    ctx.restore();

    cover(0.72 * ease(part(i, last + 110, last + 160)));
    const shown = ease(part(i, last + 130, last + 170));
    write(film.closing.title, W / 2, H / 2 - 60, 120, INK, shown, 'center');
    write(film.closing.subtitle, W / 2, H / 2 + 30, 48, GOLD, shown, 'center');
    ctx.globalAlpha = shown;
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.roundRect(W / 2 - 125, H / 2 + 100, 250, 142, 16);
    ctx.fill();
    ctx.drawImage(logo, W / 2 - 99, H / 2 + 116, 198, 110);
    ctx.globalAlpha = 1;
    film.credit.forEach((line, k) => write(line, W / 2, H - 88 + 38 * k, 28, INK, 0.9 * shown, 'center'));
    cover(ease(part(i, end - 30, end - 1)));
  }

  // Frame i as a JPEG data URL.
  function frame(i) {
    cover(1);
    if (i < PAIR + 20) drawTitle(i);
    if (i >= PAIR && i < FIRST) drawPair(i);
    const n = scenes.findIndex(s => i >= s.start && i < s.end), s = scenes[n];
    if (s) {
      if (s.map) drawJourney(n, i);
      else {
        if (n && i < s.start + DISSOLVE) drawScene(n - 1, i);
        drawScene(n, i, n ? ease(part(i, s.start, s.start + DISSOLVE)) : 1);
        if (!n && i < FIRST + 24) drawPair(FIRST, 1 - ease(part(i, FIRST - 1, FIRST + 24)));
      }
      if (s.title) drawLabel(i, s, opened(n) + 4);
    }
    drawNote(i);
    if (i >= last) drawClosing(i);
    return page.toDataURL('image/jpeg', 0.94);
  }

  setup();
  window.Film = { FPS, start, needed, add, drop, frame };
})();
