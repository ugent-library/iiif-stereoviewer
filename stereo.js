// Image analysis for stereo cards. Pure functions, no DOM.
// Gray images are {data: Float32Array, w, h}.
(function (root) {
  'use strict';

  function toGray(rgba, w, h) {
    const data = new Float32Array(w * h);
    for (let i = 0, j = 0; i < data.length; i++, j += 4) {
      data[i] = 0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2];
    }
    return { data, w, h };
  }

  function median(values) {
    const s = Array.from(values).sort((a, b) => a - b);
    return s.length ? s[s.length >> 1] : 0;
  }

  function percentile(values, p) {
    const s = Array.from(values).sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))];
  }

  // --- Finding the two photos on the card ---

  // Bounding boxes of connected regions that differ from the mount tone.
  function regions(gray, tone, tolerance) {
    const { data, w, h } = gray;
    const seen = new Uint8Array(w * h);
    const stack = new Int32Array(w * h);
    const found = [];
    const differs = i => Math.abs(data[i] - tone) > tolerance;
    for (let start = 0; start < seen.length; start++) {
      if (seen[start] || !differs(start)) continue;
      let top = 0, count = 0;
      let x0 = w, x1 = 0, y0 = h, y1 = 0;
      const members = [];
      stack[top++] = start;
      seen[start] = 1;
      while (top) {
        const i = stack[--top];
        const x = i % w, y = (i / w) | 0;
        members.push(i);
        count++;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
        if (x > 0 && !seen[i - 1] && differs(i - 1)) { seen[i - 1] = 1; stack[top++] = i - 1; }
        if (x < w - 1 && !seen[i + 1] && differs(i + 1)) { seen[i + 1] = 1; stack[top++] = i + 1; }
        if (y > 0 && !seen[i - w] && differs(i - w)) { seen[i - w] = 1; stack[top++] = i - w; }
        if (y < h - 1 && !seen[i + w] && differs(i + w)) { seen[i + w] = 1; stack[top++] = i + w; }
      }
      const touchesEdge = x0 === 0 || y0 === 0 || x1 === w - 1 || y1 === h - 1;
      if (!touchesEdge && count > w * h * 0.03) found.push(trim(members, w, x0, y0, x1, y1));
    }
    return found;
  }

  // Drop thin outliers such as pencil lines that stick out of a region.
  function trim(members, w, x0, y0, x1, y1) {
    const cols = new Int32Array(x1 - x0 + 1), rows = new Int32Array(y1 - y0 + 1);
    for (const i of members) { cols[i % w - x0]++; rows[((i / w) | 0) - y0]++; }
    const minCol = rows.length * 0.35, minRow = cols.length * 0.35;
    let a = 0, b = cols.length - 1, c = 0, d = rows.length - 1;
    while (a < b && cols[a] < minCol) a++;
    while (b > a && cols[b] < minCol) b--;
    while (c < d && rows[c] < minRow) c++;
    while (d > c && rows[d] < minRow) d--;
    return { x: x0 + a, y: y0 + c, w: b - a + 1, h: d - c + 1 };
  }

  // On a card the mount continues above and below the photos.
  function isMounted(gray) {
    const { data, w, h } = gray;
    const share = (from, to) => {
      const band = [];
      for (let y = Math.round(h * from); y < h * to; y++) {
        for (let x = Math.round(w * 0.1); x < w * 0.9; x++) band.push(data[y * w + x]);
      }
      const tone = median(band);
      return { tone, even: band.filter(v => Math.abs(v - tone) < 20).length / band.length };
    };
    const above = share(0.08, 0.12);
    // Some photos sit low on the card.
    return above.even > 0.9 && [share(0.88, 0.92), share(0.935, 0.965)]
      .some(below => below.even > 0.9 && Math.abs(above.tone - below.tone) < 30);
  }

  // Glass plates: an even strip separates two photos that run up to the edge of the plate.
  function splitAtStrip(gray) {
    const { data, w, h } = gray;
    const top = Math.round(h * 0.08), bottom = Math.round(h * 0.92);
    // Tone of the strip per row, as old plates are often unevenly fogged.
    const tone = new Float32Array(h);
    for (let y = top; y < bottom; y++) tone[y] = median(data.subarray(y * w + Math.round(w * 0.48), y * w + Math.round(w * 0.52)));
    const stripWithin = tolerance => {
      const even = x => {
        let n = 0;
        for (let y = top; y < bottom; y++) if (Math.abs(data[y * w + x] - tone[y]) < tolerance) n++;
        return n / (bottom - top) > 0.8;
      };
      let a = w >> 1, b = a;
      while (a > 1 && (even(a - 1) || even(a - 2))) a--;
      while (b < w - 2 && (even(b + 1) || even(b + 2))) b++;
      const size = (b - a) / w;
      return size > 0.07 && size < 0.3 && Math.abs(a + b - w) < w * 0.1 ? [a, b] : null;
    };
    // The tightest tolerance wins, as dark subjects may touch a dark strip.
    let strip = stripWithin(5) || stripWithin(8) || stripWithin(12) || stripWithin(18) || stripWithin(26);
    // White paper with notes and shadows on it gives a strip that is too narrow or off center.
    const isPart = ([a, b]) => b - a < w * 0.14 || Math.abs(a + b - w) > w * 0.028;
    if (strip && isPart(strip) && median(tone.slice(top, bottom)) > 150) strip = stripWithin(40) || strip;
    if (!strip) return null;
    const [a, b] = strip;

    const inset = w * 0.012, edge = h * 0.035;
    const pw = Math.min(a, w - b) - 2 * inset;
    return [a - inset - pw, b + inset].map(x => ({ x, y: edge, w: pw, h: h - 2 * edge }));
  }

  // A pale sky may have the tone of the mount, which leaves the photo without its top.
  // Compares the part above the photos with the mount between them.
  function addSky(gray, pair) {
    const { data, w } = gray;
    const [a, b] = pair, lack = Math.round(a.w * 0.9 - a.h), top = Math.round(Math.min(a.y, b.y) - lack);
    if (a.h > a.w * 0.83 || top < gray.h * 0.05) return pair;
    const tone = (x0, x1) => {
      const values = [];
      for (let y = Math.round(top + lack * 0.2); y < top + lack * 0.9; y++) {
        for (let x = Math.round(x0); x < x1; x++) values.push(data[y * w + x]);
      }
      return values.reduce((sum, v) => sum + v, 0) / values.length;
    };
    const gap = b.x - a.x - a.w, mount = tone(a.x + a.w + gap * 0.3, b.x - gap * 0.3);
    const isSky = r => Math.abs(tone(r.x + r.w * 0.1, r.x + r.w * 0.9) - mount) > 3;
    if (!isSky(a) || !isSky(b)) return pair;
    // When only one photo lost its top, the frames start at different heights but the photos end together.
    const uneven = Math.abs(a.y - b.y) > a.h * 0.05, bottom = Math.max(a.y, b.y) + a.h;
    return pair.map(r => ({ ...r, y: (uneven ? bottom : r.y + r.h) - r.h - lack, h: r.h + lack }));
  }

  // Returns {left, right, detected, plate}: equally sized rectangles in pixels of `gray`.
  // plate tells that this is a glass plate, where the photos fill the full height.
  function findPhotos(gray) {
    const found = locate(gray);
    return { ...found, plate: found.left.h > gray.h * 0.8 && !isMounted(gray) && !!splitAtStrip(gray) };
  }

  function locate(gray) {
    const { data, w, h } = gray;
    const hist = new Float32Array(32);
    for (const v of data) hist[Math.min(31, v >> 3)]++;
    const tones = Array.from(hist.keys()).sort((a, b) => hist[b] - hist[a]).slice(0, 6);

    const mounted = isMounted(gray);
    let best = null, bestScore = 0, single = null;
    for (const bin of tones) {
      for (const tolerance of [10, 18, 30, 45]) {
        const boxes = regions(gray, bin * 8 + 4, tolerance);
        for (const a of boxes) {
          const aspect = a.w / a.h, area = a.w * a.h / (w * h);
          if (aspect > 1.5 && aspect < 2.6 && area > 0.3 && (!single || a.w * a.h < single.w * single.h)) single = a;
          for (const b of boxes) {
            if (b.x < a.x + a.w * 0.9) continue;
            // Without a mount, smaller pairs are details inside the photos.
            if (!mounted && (Math.min(a.w, b.w) < w * 0.2 || Math.min(a.h, b.h) < h * 0.6)) continue;
            const sameW = Math.min(a.w, b.w) / Math.max(a.w, b.w);
            const sameH = Math.min(a.h, b.h) / Math.max(a.h, b.h);
            const level = 1 - Math.abs(a.y - b.y) / Math.max(a.h, b.h);
            if (sameW < 0.85 || sameH < 0.85 || level < 0.85) continue;
            const score = sameW * sameH * level * Math.sqrt((a.w * a.h + b.w * b.h) / (w * h));
            if (score > bestScore) { bestScore = score; best = [a, b]; }
          }
        }
      }
    }

    if (!best && !mounted) {
      const plate = splitAtStrip(gray);
      if (plate) return { left: plate[0], right: plate[1], detected: true };
    }

    let detected = true;
    if (!best) {
      detected = !!single;
      const s = single || { x: 0, y: 0, w, h };
      best = [{ x: s.x, y: s.y, w: s.w / 2, h: s.h }, { x: s.x + s.w / 2, y: s.y, w: s.w / 2, h: s.h }];
    }
    const inset = Math.max(1, best[0].w * 0.006);
    const pw = Math.min(best[0].w, best[1].w) - 2 * inset;
    const ph = Math.min(best[0].h, best[1].h) - 2 * inset;
    let photos = best.map(r => ({ x: r.x + inset, y: r.y + inset, w: pw, h: ph }));
    if (mounted && detected) photos = addSky(gray, photos);
    return { left: photos[0], right: photos[1], detected };
  }

  // --- Alignment ---

  function shrink(g, factor) {
    if (factor <= 1) return g;
    const w = Math.floor(g.w / factor), h = Math.floor(g.h / factor);
    const data = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const ya = Math.floor(y * factor), yb = Math.max(ya + 1, Math.floor((y + 1) * factor));
      for (let x = 0; x < w; x++) {
        const xa = Math.floor(x * factor), xb = Math.max(xa + 1, Math.floor((x + 1) * factor));
        let sum = 0;
        for (let v = ya; v < yb; v++) for (let u = xa; u < xb; u++) sum += g.data[v * g.w + u];
        data[y * w + x] = sum / ((yb - ya) * (xb - xa));
      }
    }
    return { data, w, h };
  }

  // Best normalised cross-correlation of the patch of L at (cx, cy) within R.
  function matchPatch(L, R, cx, cy, r, gx, gy, sx, sy) {
    const n = (2 * r + 1) ** 2;
    const patch = new Float32Array(n);
    let mean = 0, k = 0;
    for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) mean += patch[k++] = L.data[(cy + y) * L.w + cx + x];
    mean /= n;
    let norm = 0;
    for (k = 0; k < n; k++) { patch[k] -= mean; norm += patch[k] ** 2; }
    if (norm / n < 30) return null;

    const at = (dx, dy) => {
      const px = cx + dx, py = cy + dy;
      if (px < r || py < r || px >= R.w - r || py >= R.h - r) return -1;
      let s = 0, ss = 0, c = 0, i = 0;
      for (let y = -r; y <= r; y++) {
        let j = (py + y) * R.w + px - r;
        for (let x = -r; x <= r; x++, j++, i++) {
          const v = R.data[j];
          s += v; ss += v * v; c += v * patch[i];
        }
      }
      const variance = ss - s * s / n;
      return variance > n ? c / Math.sqrt(variance * norm) : -1;
    };

    let best = { score: -1 };
    for (let dy = gy - sy; dy <= gy + sy; dy++) {
      for (let dx = gx - sx; dx <= gx + sx; dx++) {
        const score = at(dx, dy);
        if (score > best.score) best = { score, dx, dy };
      }
    }
    if (best.score < 0) return null;
    const vertex = (a, b, c) => {
      const q = a - 2 * b + c;
      return q < 0 && a > -1 && c > -1 ? Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / q)) : 0;
    };
    const { dx, dy, score } = best;
    return {
      score,
      dx: dx + vertex(at(dx - 1, dy), score, at(dx + 1, dy)),
      dy: dy + vertex(at(dx, dy - 1), score, at(dx, dy + 1)),
    };
  }

  // Least squares for dy = a + b*x + c*y.
  function fitPlane(points) {
    const m = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
    for (const p of points) {
      const row = [1, p.x, p.y];
      for (let i = 0; i < 3; i++) {
        for (let j = 0; j < 3; j++) m[i][j] += row[i] * row[j];
        m[i][3] += row[i] * p.dy;
      }
    }
    for (let i = 0; i < 3; i++) {
      let pivot = i;
      for (let k = i + 1; k < 3; k++) if (Math.abs(m[k][i]) > Math.abs(m[pivot][i])) pivot = k;
      [m[i], m[pivot]] = [m[pivot], m[i]];
      if (Math.abs(m[i][i]) < 1e-9) return null;
      for (let k = 0; k < 3; k++) {
        if (k === i) continue;
        const f = m[k][i] / m[i][i];
        for (let j = i; j < 4; j++) m[k][j] -= f * m[i][j];
      }
    }
    return [m[0][3] / m[0][0], m[1][3] / m[1][1], m[2][3] / m[2][2]];
  }

  // Evens out broad stains and fog: each pixel relative to the mean and contrast around it.
  function flatten(g) {
    const { data, w, h } = g, r = Math.max(2, Math.round(w / 50)), W = w + 1;
    const sum = new Float64Array(W * (h + 1)), squares = new Float64Array(W * (h + 1));
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const v = data[y * w + x], i = (y + 1) * W + x + 1;
        sum[i] = v + sum[i - 1] + sum[i - W] - sum[i - W - 1];
        squares[i] = v * v + squares[i - 1] + squares[i - W] - squares[i - W - 1];
      }
    }
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const a = Math.max(0, y - r) * W, b = Math.min(h, y + r + 1) * W;
      for (let x = 0; x < w; x++) {
        const c = Math.max(0, x - r), d = Math.min(w, x + r + 1), n = (b - a) / W * (d - c);
        const mean = (sum[b + d] - sum[a + d] - sum[b + c] + sum[a + c]) / n;
        const spread = Math.sqrt(Math.max(0, (squares[b + d] - squares[a + d] - squares[b + c] + squares[a + c]) / n - mean * mean));
        out[y * w + x] = 128 + 40 * (data[y * w + x] - mean) / (spread + 4);
      }
    }
    return { data: out, w, h };
  }

  // Finds the similarity transform that maps left to right coordinates:
  //   xr = x + tx + scale*x - angle*y,  yr = y + ty + angle*x + scale*y
  // Only vertical offsets drive angle and scale; horizontal ones carry the depth.
  // near and far are the disparity limits left after the transform.
  // reversed tells that the photos seem to be in the wrong order.
  // All lengths are in units of the image width.
  function align(L, R) {
    const found = alignWithin(L, R, { reach: 0.16, score: 0.75, fine: 10 });
    // Stains hide what the photos share, and some plates have photos that are shifted more.
    if (found.matches >= 12) return found;
    const retry = alignWithin(flatten(L), flatten(R), { reach: 0.25, score: 0.55, fine: 16, loose: true });
    return retry.matches > found.matches ? retry : found;
  }

  function alignWithin(L, R, { reach, score, fine, loose }) {
    const none = { tx: 0, ty: 0, angle: 0, scale: 0, reversed: false, near: 0.02, far: -0.02, matches: 0 };
    const factor = Math.max(1, L.w / 200);
    const Ls = shrink(L, factor), Rs = shrink(R, factor);
    const r = 7;
    const sx = Math.round(Ls.w * reach), sy = Math.round(Ls.h * 0.05);
    const coarse = [];
    for (let j = 0; j < 14; j++) {
      for (let i = 0; i < 18; i++) {
        const cx = Math.round(r + (Ls.w - 2 * r - 1) * i / 17);
        const cy = Math.round(r + (Ls.h - 2 * r - 1) * j / 13);
        const m = matchPatch(Ls, Rs, cx, cy, r, 0, 0, sx, sy);
        if (m && m.score > score) coarse.push({ cx, cy, ...m });
      }
    }
    if (coarse.length < 8) return none;
    let mx = median(coarse.map(p => p.dx)), my = median(coarse.map(p => p.dy));
    if (loose) {
      // Weak matches are often wrong: start from the shift that most of them agree on.
      const near = p => coarse.filter(q => Math.abs(q.dx - p.dx) < Ls.w * 0.02 && Math.abs(q.dy - p.dy) < Ls.h * 0.015);
      const group = coarse.map(near).reduce((a, b) => b.length > a.length ? b : a);
      if (group.length < 8 || group.length < coarse.length * 0.2) return none;
      mx = median(group.map(p => p.dx));
      my = median(group.map(p => p.dy));
    }

    const points = [];
    for (const p of coarse) {
      if (Math.abs(p.dx - mx) > Ls.w * (loose ? 0.02 : 0.06) || Math.abs(p.dy - my) > Ls.h * 0.03) continue;
      const cx = Math.round(p.cx * factor), cy = Math.round(p.cy * factor);
      if (cx < fine || cy < fine || cx >= L.w - fine || cy >= L.h - fine) continue;
      const s = Math.ceil(factor) + 1;
      const m = matchPatch(L, R, cx, cy, fine, Math.round(p.dx * factor), Math.round(p.dy * factor), s, s);
      if (m && m.score > score) points.push({ x: cx / L.w, y: cy / L.w, dx: m.dx / L.w, dy: m.dy / L.w });
    }
    if (points.length < 8) return none;

    let inliers = points, plane = null;
    for (let round = 0; round < 6; round++) {
      plane = fitPlane(inliers) || [median(points.map(p => p.dy)), 0, 0];
      const residual = p => Math.abs(p.dy - plane[0] - plane[1] * p.x - plane[2] * p.y);
      const limit = Math.max(1 / L.w, 2.5 * median(points.map(residual)));
      const kept = points.filter(p => residual(p) <= limit);
      if (kept.length < 8) break;
      inliers = kept;
    }
    const [ty, angle, scale] = plane;
    const shifts = inliers.map(p => p.dx - scale * p.x + angle * p.y);
    const tx = median(shifts);
    // Correlation between depth and height in the photo: the ground at the bottom is normally nearest.
    const mean = values => values.reduce((t, v) => t + v, 0) / values.length;
    const middle = mean(inliers.map(p => p.y)), shift = mean(shifts);
    let cov = 0, vy = 0, vs = 0;
    inliers.forEach((p, i) => { const u = p.y - middle, v = shift - shifts[i]; cov += u * v; vy += u * u; vs += v * v; });
    const trend = vy && vs ? cov / Math.sqrt(vy * vs) : 0;
    // In the usual order the scene sits further left in the right photo.
    const reversed = Math.abs(tx) > 0.03 ? tx > 0 : trend < -0.5;
    const pad = 3 / L.w;
    return {
      tx, ty, angle, scale, reversed,
      near: tx - percentile(shifts, 0.02) + pad,
      far: tx - percentile(shifts, 0.98) - pad,
      matches: inliers.length,
    };
  }

  // --- Depth ---

  // Tone differences up to GRAIN count as flat, so dark areas inherit depth from their surroundings.
  const GRAIN = 5;

  function census(g) {
    const { data, w, h } = g;
    const out = new Int32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const c = data[y * w + x];
        let bits = 0;
        for (let v = -2; v <= 2; v++) {
          const yy = Math.min(h - 1, Math.max(0, y + v)) * w;
          for (let u = -2; u <= 2; u++) {
            if (!u && !v) continue;
            bits = (bits << 1) | (data[yy + Math.min(w - 1, Math.max(0, x + u))] > c + GRAIN ? 1 : 0);
          }
        }
        out[y * w + x] = bits;
      }
    }
    return out;
  }

  function popcount(v) {
    v -= (v >>> 1) & 0x55555555;
    v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
    return Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
  }

  // Semi-global matching. Disparity d means L(x) corresponds to R(x - d).
  // near and far are in pixels. Returns a Float32Array of disparities for L.
  function disparity(L, R, near, far) {
    const { w, h } = L;
    const min = Math.floor(far), D = Math.max(3, Math.ceil(near) - min + 1);
    const cl = census(L), cr = census(R);
    const cost = new Uint8Array(w * h * D);
    for (let y = 0, k = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        for (let d = 0; d < D; d++, k++) {
          const xr = x - d - min;
          cost[k] = xr < 0 || xr >= w ? 12 : popcount(cl[y * w + x] ^ cr[y * w + xr]);
        }
      }
    }

    const total = new Uint16Array(cost.length);
    const P1 = 4, P2 = 26;
    const walk = (start, step, length) => {
      let prev = new Int32Array(D), cur = new Int32Array(D), prevMin = 0;
      for (let n = 0, p = start; n < length; n++, p += step) {
        const base = p * D;
        let curMin = 1 << 30;
        for (let d = 0; d < D; d++) {
          let v = Math.min(prev[d], prevMin + P2);
          if (d > 0) v = Math.min(v, prev[d - 1] + P1);
          if (d < D - 1) v = Math.min(v, prev[d + 1] + P1);
          v += cost[base + d] - prevMin;
          cur[d] = v;
          total[base + d] += v;
          if (v < curMin) curMin = v;
        }
        [prev, cur] = [cur, prev];
        prevMin = curMin;
      }
    };
    for (let y = 0; y < h; y++) { walk(y * w, 1, w); walk(y * w + w - 1, -1, w); }
    for (let x = 0; x < w; x++) { walk(x, w, h); walk((h - 1) * w + x, -w, h); }

    const out = new Float32Array(w * h);
    const right = new Int16Array(w);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let best = 1 << 30;
        for (let d = 0; d < D; d++) {
          const xl = x + d + min;
          if (xl < 0 || xl >= w) continue;
          const v = total[(y * w + xl) * D + d];
          if (v < best) { best = v; right[x] = d; }
        }
      }
      for (let x = 0; x < w; x++) {
        const base = (y * w + x) * D;
        let d = 0;
        for (let k = 1; k < D; k++) if (total[base + k] < total[base + d]) d = k;
        const xr = x - d - min;
        if (xr < 0 || xr >= w || Math.abs(right[xr] - d) > 1) { out[y * w + x] = NaN; continue; }
        let sub = 0;
        if (d > 0 && d < D - 1) {
          const a = total[base + d - 1], b = total[base + d], c = total[base + d + 1];
          if (a + c > 2 * b) sub = 0.5 * (a - c) / (a - 2 * b + c);
        }
        out[y * w + x] = d + sub + min;
      }
      fillRow(out, y * w, w);
    }
    return smooth(widen(guidedMedian(out, L.data, w, h), w, h), w, h);
  }

  // Hidden areas belong to the background, so take the farther neighbour.
  function fillRow(a, start, w) {
    for (let x = 0; x < w; x++) {
      if (!Number.isNaN(a[start + x])) continue;
      let end = x;
      while (end < w && Number.isNaN(a[start + end])) end++;
      const before = x > 0 ? a[start + x - 1] : Infinity;
      const after = end < w ? a[start + end] : Infinity;
      const v = Math.min(before, after);
      a.fill(v === Infinity ? 0 : v, start + x, start + end);
      x = end;
    }
  }

  // Median of the surroundings where similar tones count most, so depth follows the outlines.
  // The values around a pixel stay sorted while moving along the row: one column leaves and one enters.
  function guidedMedian(a, guide, w, h) {
    const r = 3, side = 2 * r + 1, n = side ** 2, out = new Float32Array(a.length);
    const similar = Float32Array.from({ length: 256 }, (_, i) => Math.exp(-i / 12) + 1e-3);
    const rows = new Int32Array(side), values = new Float32Array(side), points = new Int32Array(side); // the column that enters
    // The window in two copies, that take turns: values in order, where they are and the column they came with.
    const sorted = [0, 1].map(() => new Float32Array(n)), at = [0, 1].map(() => new Int32Array(n)), column = [0, 1].map(() => new Int32Array(n));
    const step = (from, fromAt, fromColumn, to, toAt, toColumn, count, c) => {
      let k = 0, i = 0;
      const gone = c - side;
      for (let j = 0; j < count; j++) {
        if (fromColumn[j] === gone) continue;
        const value = from[j];
        while (i < side && values[i] < value) {
          to[k] = values[i];
          toAt[k] = points[i++];
          toColumn[k++] = c;
        }
        to[k] = value;
        toAt[k] = fromAt[j];
        toColumn[k++] = fromColumn[j];
      }
      while (i < side) {
        to[k] = values[i];
        toAt[k] = points[i++];
        toColumn[k++] = c;
      }
      return k;
    };
    const middle = (from, fromAt, tone) => {
      // Walk from both ends, always on the lighter side, until they meet.
      let i = 0, j = n - 1;
      if (from[0] === from[j]) return from[0];
      let low = similar[Math.abs(guide[fromAt[0]] - tone) | 0], high = similar[Math.abs(guide[fromAt[j]] - tone) | 0];
      while (i < j) {
        if (low < high) low += similar[Math.abs(guide[fromAt[++i]] - tone) | 0];
        else high += similar[Math.abs(guide[fromAt[--j]] - tone) | 0];
      }
      return from[i];
    };
    for (let y = 0; y < h; y++) {
      for (let v = -r; v <= r; v++) rows[v + r] = Math.min(h - 1, Math.max(0, y + v)) * w;
      let count = 0;
      for (let c = -r; c < w + r; c++) {
        const cx = Math.min(w - 1, Math.max(0, c));
        for (let i = 0; i < side; i++) {
          const p = rows[i] + cx, value = a[p];
          let j = i;
          for (; j > 0 && values[j - 1] > value; j--) {
            values[j] = values[j - 1];
            points[j] = points[j - 1];
          }
          values[j] = value;
          points[j] = p;
        }
        const from = c & 1, to = 1 - from, x = c - r;
        count = step(sorted[from], at[from], column[from], sorted[to], at[to], column[to], count, c);
        if (x >= 0) out[y * w + x] = middle(sorted[to], at[to], guide[y * w + x]);
      }
    }
    return out;
  }

  // Widens near things by a pixel, so their outline moves along with them.
  function widen(a, w, h) {
    const out = a.slice();
    for (let y = 0; y < h; y++) {
      for (let x = 1, i = y * w + 1; x < w - 1; x++, i++) out[i] = Math.max(a[i - 1], a[i], a[i + 1]);
    }
    return out;
  }

  function smooth(a, w, h) {
    const r = 1;
    for (const [n, m, step, line] of [[h, w, 1, w], [w, h, w, 1]]) {
      const tmp = new Float32Array(m);
      for (let i = 0; i < n; i++) {
        for (let k = 0; k < m; k++) {
          let s = 0;
          for (let u = -r; u <= r; u++) s += a[i * line + Math.min(m - 1, Math.max(0, k + u)) * step];
          tmp[k] = s / (2 * r + 1);
        }
        for (let k = 0; k < m; k++) a[i * line + k * step] = tmp[k];
      }
    }
    return a;
  }

  const api = { toGray, findPhotos, align, disparity, median, percentile };
  if (typeof module !== 'undefined') module.exports = api;
  else root.Stereo = api;
})(this);
