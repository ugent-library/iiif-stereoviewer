// Minimal animated GIF encoder.
(function (root) {
  'use strict';

  // Monochrome prints get a 256 step tone ramp in their own tint, colored ones an adaptive palette.
  function palette(rgba, colored) {
    if (colored) return medianCut(rgba);
    const sum = new Float64Array(256 * 3), count = new Float64Array(256);
    const luma = (d, i) => (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
    for (let i = 0; i < rgba.length; i += 4) {
      const y = luma(rgba, i);
      count[y]++;
      for (let c = 0; c < 3; c++) sum[y * 3 + c] += rgba[i + c];
    }
    let spread = 0;
    for (let i = 0; i < rgba.length; i += 4) {
      const y = luma(rgba, i);
      for (let c = 0; c < 3; c++) spread += Math.abs(rgba[i + c] - sum[y * 3 + c] / count[y]);
    }
    if (spread / (rgba.length / 4) > 8) return medianCut(rgba);

    const table = new Uint8Array(768);
    let last = null;
    for (let y = 0; y < 256; y++) {
      for (let c = 0; c < 3; c++) {
        table[y * 3 + c] = count[y] ? sum[y * 3 + c] / count[y] : last ? Math.min(255, last[c] + 1) : y;
      }
      last = table.slice(y * 3, y * 3 + 3);
    }
    return { table, index: luma };
  }

  // Splits the box of colors with the largest squared error until there are 256.
  function medianCut(rgba) {
    const cell = (d, i) => (d[i] >> 2) << 12 | (d[i + 1] >> 2) << 6 | d[i + 2] >> 2;
    const count = new Uint32Array(1 << 18);
    for (let i = 0; i < rgba.length; i += 4) count[cell(rgba, i)]++;
    const channel = (key, c) => key >> (12 - 6 * c) & 63;
    const measure = keys => {
      const box = { keys, mean: [], error: -1, axis: 0 };
      for (let c = 0; c < 3; c++) {
        let n = 0, s = 0, ss = 0;
        for (const k of keys) { const v = channel(k, c); n += count[k]; s += count[k] * v; ss += count[k] * v * v; }
        box.mean.push(s / n);
        if (keys.length > 1 && ss - s * s / n > box.error) { box.error = ss - s * s / n; box.axis = c; }
      }
      return box;
    };
    const used = [];
    for (let k = 0; k < count.length; k++) if (count[k]) used.push(k);
    const boxes = [measure(used)];
    while (boxes.length < 256) {
      const box = boxes.reduce((a, b) => b.error > a.error ? b : a);
      if (box.error <= 0) break;
      const above = k => channel(k, box.axis) > box.mean[box.axis];
      boxes.splice(boxes.indexOf(box), 1, measure(box.keys.filter(above)), measure(box.keys.filter(k => !above(k))));
    }
    const table = new Uint8Array(768);
    boxes.forEach((box, i) => box.mean.forEach((v, c) => { table[i * 3 + c] = Math.min(255, v * 4 + 2); }));

    const nearest = new Int16Array(1 << 18).fill(-1);
    return {
      table,
      index: (d, i) => {
        const key = cell(d, i);
        if (nearest[key] < 0) {
          let best = Infinity;
          for (let k = 0; k < boxes.length; k++) {
            const e = (d[i] - table[k * 3]) ** 2 + (d[i + 1] - table[k * 3 + 1]) ** 2 + (d[i + 2] - table[k * 3 + 2]) ** 2;
            if (e < best) { best = e; nearest[key] = k; }
          }
        }
        return nearest[key];
      },
    };
  }

  function lzw(pixels, out) {
    const CLEAR = 256, END = 257;
    let size = 9, next = 258, dict = new Map();
    let acc = 0, bits = 0, block = [];
    const flush = () => { if (block.length) { out.push(block.length, ...block); block = []; } };
    const emit = code => {
      acc |= code << bits;
      bits += size;
      while (bits >= 8) {
        block.push(acc & 255);
        acc >>>= 8;
        bits -= 8;
        if (block.length === 255) flush();
      }
    };
    out.push(8);
    emit(CLEAR);
    let prefix = pixels[0];
    for (let i = 1; i < pixels.length; i++) {
      const key = prefix << 8 | pixels[i];
      const code = dict.get(key);
      if (code !== undefined) { prefix = code; continue; }
      emit(prefix);
      if (next < 4096) {
        dict.set(key, next);
        if (next === 1 << size) size++;
        next++;
      } else {
        emit(CLEAR);
        dict = new Map();
        size = 9;
        next = 258;
      }
      prefix = pixels[i];
    }
    emit(prefix);
    emit(END);
    if (bits) block.push(acc & 255);
    flush();
    out.push(0);
  }

  // frames: array of RGBA pixel arrays; delay in ms; colored: keep faint colors. Returns a Uint8Array.
  function encodeGif(frames, w, h, delay, colored) {
    const { table, index } = palette(frames[0], colored);
    const parts = [];
    const word = v => [v & 255, v >> 8 & 255];
    parts.push([71, 73, 70, 56, 57, 97, ...word(w), ...word(h), 0xf7, 0, 0], table);
    parts.push([0x21, 0xff, 11, ...Array.from('NETSCAPE2.0', c => c.charCodeAt(0)), 3, 1, 0, 0, 0]);
    const pixels = new Uint8Array(w * h);
    for (const frame of frames) {
      for (let i = 0; i < pixels.length; i++) pixels[i] = index(frame, i * 4);
      const out = [0x21, 0xf9, 4, 4, ...word(Math.round(delay / 10)), 0, 0, 0x2c, 0, 0, 0, 0, ...word(w), ...word(h), 0];
      lzw(pixels, out);
      parts.push(out);
    }
    parts.push([0x3b]);
    const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { bytes.set(p, at); at += p.length; }
    return bytes;
  }

  if (typeof module !== 'undefined') module.exports = { encodeGif };
  else root.encodeGif = encodeGif;
})(this);
