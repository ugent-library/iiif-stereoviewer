// One finger or the mouse moves, two fingers also zoom.
(function (root) {
  'use strict';

  const SLACK = 6, TWICE = 350; // pixels a tap may move, milliseconds between two taps

  // start and end: called around a movement. tap2: called with the point of a double tap or click.
  // move: called with the change in size and with the old and the new point, in pixels of the window.
  function followHands(element, { start = () => {}, move, end = () => {}, tap2 = () => {} }) {
    const held = new Map();
    let moved = false, last = null;

    function begin() {
      if (moved) return;
      moved = true;
      for (const id of held.keys()) element.setPointerCapture(id);
      element.classList.add('held');
      start();
    }

    element.addEventListener('pointerdown', e => {
      if (e.button) return;
      if (!held.size) moved = false;
      held.set(e.pointerId, [e.clientX, e.clientY]);
      if (moved) element.setPointerCapture(e.pointerId);
      if (held.size > 1) begin();
    });
    element.addEventListener('pointermove', e => {
      const old = held.get(e.pointerId), now = [e.clientX, e.clientY];
      if (!old) return;
      if (e.pointerType === 'mouse' && !e.buttons) return release(e);
      if (!moved && Math.hypot(now[0] - old[0], now[1] - old[1]) < SLACK) return;
      begin();
      const pair = [...held.keys()].slice(0, 2), other = held.get(pair.find(id => id !== e.pointerId));
      held.set(e.pointerId, now);
      if (!pair.includes(e.pointerId)) return;
      if (!other) return move(1, old, now);
      const spread = p => Math.max(1, Math.hypot(p[0] - other[0], p[1] - other[1])), middle = p => p.map((v, i) => (v + other[i]) / 2);
      move(spread(now) / spread(old), middle(old), middle(now));
    });

    function release(e) {
      if (!held.delete(e.pointerId) || held.size) return;
      element.classList.remove('held');
      if (moved) {
        last = null;
        return end();
      }
      if (e.type !== 'pointerup') return;
      const near = last && e.timeStamp - last.time < TWICE && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 30;
      last = near ? null : { time: e.timeStamp, x: e.clientX, y: e.clientY };
      if (near) tap2([e.clientX, e.clientY]);
    }
    for (const type of ['pointerup', 'pointercancel']) element.addEventListener(type, release);

    // A movement that began on a button is not a click.
    element.addEventListener('click', e => {
      if (!moved || !e.detail) return;
      e.preventDefault();
      e.stopPropagation();
    }, true);
    // Safari has its own gestures for two fingers and for swipes.
    for (const type of ['touchmove', 'gesturestart', 'gesturechange']) element.addEventListener(type, e => { if (e.cancelable) e.preventDefault(); }, { passive: false });
  }

  root.followHands = followHands;
})(this);
