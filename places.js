// Map of a town, with a dot for each place and the number of its images.
(function (root) {
  'use strict';

  const SVG = 'http://www.w3.org/2000/svg';
  const SHAPES = ['g', 'path', 'rect', 'text'];
  const ATTRIBUTES = ['class', 'd', 'x', 'y', 'width', 'height', 'rx', 'transform', 'opacity', 'text-anchor'];
  const CLOSEST = 0.15, FARTHEST = 5, NEAR = 0.6, APART = 0.3; // map units per pixel
  const MARGIN = 12;

  function draw(parent, tag, attributes = {}, text = '') {
    const e = parent.appendChild(document.createElementNS(SVG, tag));
    for (const name in attributes) e.setAttribute(name, attributes[name]);
    e.textContent = text;
    return e;
  }

  // Drawings may come from elsewhere: only shapes, texts and links to https are taken over, no scripts.
  function copy(from, to) {
    for (const e of from.children) {
      if (e.localName === 'a' && /^https:\/\//.test(e.getAttribute('href'))) {
        copy(e, draw(to, 'a', { href: e.getAttribute('href'), target: '_blank', rel: 'noopener' }));
        continue;
      }
      if (!SHAPES.includes(e.localName)) continue;
      const shape = draw(to, e.localName, {}, e.localName === 'text' ? e.textContent : '');
      for (const name of ATTRIBUTES) if (e.hasAttribute(name)) shape.setAttribute(name, e.getAttribute(name));
      copy(e, shape);
    }
  }

  // svg: element for the map, it fills its parent. panel: element that covers a part of it when shown.
  // onChoose: called with the place of a dot.
  function createPlaceMap(svg, panel, onChoose) {
    const box = svg.parentElement, calm = matchMedia('(prefers-reduced-motion: reduce)');
    const pen = document.createElement('canvas').getContext('2d');
    let frame = null, meter = 0, dots = [], heads = [], names = [], sights = [], around = null, chosen = null, flight = 0;
    let goal = whole; // the view to keep when the size changes, null after moving by hand
    let size = []; // of the box, when last drawn
    let view = { x: 0, y: 0, scale: 1 }; // point in the middle, map units per pixel

    function load(text, places) {
      const drawing = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement;
      frame = (drawing.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
      if (frame.length !== 4 || !frame.every(Number.isFinite)) throw new Error('the map has no viewBox');
      meter = Number(drawing.dataset.meter) || 0;
      svg.replaceChildren();
      copy(drawing, draw(svg, 'g'));
      names = svg.querySelectorAll('.town, .water, .legend');
      sights = svg.querySelectorAll('.sight');
      around = draw(svg, 'circle', { class: 'around' });
      const group = draw(svg, 'g');
      pen.font = `600 13px ${getComputedStyle(svg).fontFamily}`;
      dots = places.filter(p => p.map).sort((a, b) => b.items.length - a.items.length).map(place => {
        const g = draw(group, 'g', { class: 'dot' }), dot = { place, g, x: place.map[0], y: place.map[1], size: place.items.length };
        Object.assign(dot, {
          ring: draw(g, 'circle', { class: 'ring' }), disc: draw(g, 'circle'), number: draw(g, 'text', { class: 'number', y: 4 }),
          label: draw(g, 'text', { class: 'label', y: 4 }, place.short), title: draw(g, 'title'), width: pen.measureText(place.short).width,
        });
        g.addEventListener('click', () => { if (dot.group.length > 1) approach(dot.group); else onChoose(place); });
        return dot;
      });
      show(whole());
      settle();
    }

    const isBeyond = ([x, y]) => x < frame[0] || y < frame[1] || x > frame[0] + frame[2] || y > frame[1] + frame[3];

    // The part of the box beside or above the panel, and how far its middle is from that of the box.
    function room() {
      const w = box.clientWidth, h = box.clientHeight;
      if (panel.hidden) return { w, h, dx: 0, dy: 0 };
      const { offsetWidth: pw, offsetHeight: ph } = panel;
      return pw > w * 0.6 ? { w, h: h - ph - MARGIN, dx: 0, dy: (ph + MARGIN) / 2 } : { w: w - pw - MARGIN, h, dx: (pw + MARGIN) / 2, dy: 0 };
    }

    function fit(x0, y0, x1, y1, margin, closest) {
      const { w, h, dx, dy } = room();
      const scale = Math.max((x1 - x0) / Math.max(50, w - 2 * margin), (y1 - y0) / Math.max(50, h - 2 * margin), closest);
      return { x: (x0 + x1) / 2 + dx * scale, y: (y0 + y1) / 2 + dy * scale, scale };
    }
    function whole() { return fit(frame[0], frame[1], frame[0] + frame[2], frame[1] + frame[3], MARGIN, CLOSEST); }

    const radius = images => 7.5 + 1.1 * Math.sqrt(images);

    // Dots that would overlap become one dot, but the chosen place keeps its own.
    function show(next) {
      view = next;
      size = [box.clientWidth, box.clientHeight];
      const { x, y, scale } = view, [w, h] = size.map(v => v * scale);
      svg.setAttribute('viewBox', `${x - w / 2} ${y - h / 2} ${w} ${h}`);
      svg.style.setProperty('--scale', scale);
      heads = [];
      const first = dots.find(d => d.place === chosen);
      for (const dot of first ? [first, ...dots.filter(d => d !== first)] : dots) {
        const r = radius(dot.size);
        const head = heads.find(o => o !== first && Math.hypot(o.cx - dot.x, o.cy - dot.y) / scale < o.r + r - 2);
        dot.g.style.display = head ? 'none' : '';
        if (!head) {
          heads.push(Object.assign(dot, { group: [dot], cx: dot.x, cy: dot.y, r }));
          continue;
        }
        head.group.push(dot);
        head.cx = head.group.reduce((sum, d) => sum + d.x, 0) / head.group.length;
        head.cy = head.group.reduce((sum, d) => sum + d.y, 0) / head.group.length;
        head.r = radius(head.group.reduce((sum, d) => sum + d.size, 0));
      }
      for (const dot of heads) {
        dot.g.setAttribute('transform', `translate(${dot.cx} ${dot.cy}) scale(${scale})`);
        dot.g.classList.toggle('chosen', dot === first);
        dot.disc.setAttribute('r', dot.r);
        dot.ring.setAttribute('r', dot.r + 4);
        dot.number.textContent = dot.group.reduce((sum, d) => sum + d.size, 0);
        dot.title.textContent = dot.group.map(d => d.place.name).join('\n');
        if (dot.group.length > 1) dot.label.style.display = 'none';
      }
    }

    // Writes the names for which there is room, right or left of the dot, and then the sights without images.
    function settle() {
      const { left, top, width, height } = box.getBoundingClientRect();
      const edges = r => [r.left - left, r.top - top, r.right - left, r.bottom - top];
      const at = dot => [(dot.cx - view.x) / view.scale + width / 2, (dot.cy - view.y) / view.scale + height / 2];
      const taken = [[-1e6, -1e6, 4, 1e6], [width - 4, -1e6, 1e6, 1e6], ...[...names, ...box.querySelectorAll('.over:not([hidden])')].map(e => edges(e.getBoundingClientRect()))];
      for (const dot of heads) {
        const [x, y] = at(dot);
        taken.push([x - dot.r, y - dot.r, x + dot.r, y + dot.r]);
      }
      for (const dot of heads) {
        if (dot.group.length > 1) continue;
        const [x, y] = at(dot), gap = dot.r + (dot.place === chosen ? 11 : 6);
        const spots = [[x + gap, y - 9, x + gap + dot.width, y + 9], [x - gap - dot.width, y - 9, x - gap, y + 9]];
        let side = spots.findIndex(s => !taken.some(t => t[0] < s[2] && t[2] > s[0] && t[1] < s[3] && t[3] > s[1]));
        if (side < 0 && dot.place === chosen) side = 0;
        dot.label.style.display = side < 0 ? 'none' : '';
        if (side < 0) continue;
        dot.label.setAttribute('x', side ? -gap : gap);
        dot.label.setAttribute('text-anchor', side ? 'end' : 'start');
        taken.push(spots[side]);
      }
      for (const sight of sights) {
        sight.style.display = '';
        const s = edges(sight.getBoundingClientRect());
        if (taken.some(t => t[0] < s[2] && t[2] > s[0] && t[1] < s[3] && t[3] > s[1])) sight.style.display = 'none';
        else taken.push(s);
      }
    }

    async function fly(to) {
      const id = ++flight, from = view, start = performance.now();
      const steps = Math.abs(Math.log(to.scale / from.scale)) + Math.hypot(to.x - from.x, to.y - from.y) / to.scale / 1500;
      const time = calm.matches || !box.clientWidth ? 0 : Math.min(900, 300 + 300 * steps);
      svg.classList.add('moving');
      for (let t = 0; t < 1;) {
        const now = time ? await new Promise(requestAnimationFrame) : start;
        if (id !== flight) return;
        t = time ? Math.min(1, Math.max(0, now - start) / time) : 1;
        const e = t * t * (3 - 2 * t), scale = from.scale * (to.scale / from.scale) ** e;
        // The movement follows the scale, so that the goal stays in sight.
        const k = Math.abs(to.scale - from.scale) < 1e-3 ? e : (scale - from.scale) / (to.scale - from.scale);
        show(t === 1 ? to : { x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k, scale });
      }
      svg.classList.remove('moving');
      settle();
    }

    function approach(group) {
      goal = null;
      const xs = group.map(d => d.x), ys = group.map(d => d.y);
      fly(fit(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), 90, APART));
    }

    // Goes to a place, or to the whole map. Places that are not on the map only change the view.
    function choose(place) {
      chosen = place;
      const dot = dots.find(d => d.place === place);
      around.setAttribute('r', dot && place.within ? place.within * meter : 0);
      goal = whole;
      if (!dot) return fly(goal());
      around.setAttribute('cx', dot.x);
      around.setAttribute('cy', dot.y);
      dot.g.parentNode.append(dot.g);
      const scale = Math.min(NEAR, view.scale);
      goal = () => {
        const { dx, dy } = room();
        return { x: dot.x + dx * scale, y: dot.y + dy * scale, scale };
      };
      return fly(goal());
    }

    function refit() {
      if (!frame || !box.clientWidth || (size[0] === box.clientWidth && size[1] === box.clientHeight)) return;
      flight++;
      svg.classList.remove('moving');
      show(goal ? goal() : view);
      settle();
    }

    // Zooms around a point of the box, by default the middle of the free part.
    function zoomed(factor, x, y) {
      const { dx, dy } = room(), px = x === undefined ? -dx : x - box.clientWidth / 2, py = y === undefined ? -dy : y - box.clientHeight / 2;
      const scale = Math.min(FARTHEST, Math.max(CLOSEST, view.scale * factor)), change = view.scale - scale;
      return { x: view.x + px * change, y: view.y + py * change, scale };
    }
    function zoom(factor) {
      goal = null;
      fly(zoomed(factor));
    }

    let wheeled = 0;
    svg.addEventListener('wheel', e => {
      e.preventDefault();
      goal = null;
      flight++;
      svg.classList.add('moving');
      const { left, top } = box.getBoundingClientRect(), pixels = e.deltaY * (e.deltaMode === 1 ? 30 : 1);
      show(zoomed(Math.exp(pixels * 0.0012), e.clientX - left, e.clientY - top));
      clearTimeout(wheeled);
      wheeled = setTimeout(() => { svg.classList.remove('moving'); settle(); }, 150);
    }, { passive: false });

    const held = new Map();
    svg.addEventListener('pointerdown', e => {
      if (e.target.closest('.dot, a')) return;
      goal = null;
      flight++;
      svg.classList.remove('moving');
      held.set(e.pointerId, [e.clientX, e.clientY]);
      svg.setPointerCapture(e.pointerId);
      svg.classList.add('held');
    });
    svg.addEventListener('pointermove', e => {
      const old = held.get(e.pointerId);
      if (!old) return;
      const now = [e.clientX, e.clientY], other = [...held].find(([id]) => id !== e.pointerId);
      held.set(e.pointerId, now);
      view = { ...view, x: view.x - (now[0] - old[0]) * view.scale / held.size, y: view.y - (now[1] - old[1]) * view.scale / held.size };
      if (!other) return show(view);
      const [ox, oy] = other[1], { left, top } = box.getBoundingClientRect(), spread = p => Math.max(1, Math.hypot(p[0] - ox, p[1] - oy));
      show(zoomed(spread(old) / spread(now), (now[0] + ox) / 2 - left, (now[1] + oy) / 2 - top));
    });
    for (const type of ['pointerup', 'pointercancel']) svg.addEventListener(type, e => {
      if (!held.delete(e.pointerId) || held.size) return;
      svg.classList.remove('held');
      settle();
    });
    new ResizeObserver(refit).observe(box);

    return { load, choose, zoom, isBeyond };
  }

  root.createPlaceMap = createPlaceMap;
})(this);
