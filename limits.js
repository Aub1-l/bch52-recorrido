// The messages where the tour ends (UI-SPEC-BUILDING 2.4). `limits` comes from the area files: { floor, line, message }. They block nothing:
// the outline of the floor does. Pure functions: tools/limits.test.mjs runs them in node.
import { distance } from './floors.js';

const PUSH = 600, MOVED = 0.05, REACH = 0.6, TOWARD = Math.cos(Math.PI / 3);   // ms of pushing, the progress that ends it, how near the line, and how straight at it
export const AGAIN = 10000;   // ms before the same limit says so again

const nearest = ([ax, ay], [bx, by], x, y) => {
  const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)));
  return [ax + (bx - ax) * t - x, ay + (by - ay) * t - y];
};
// The limit a visitor at (x, y) is walking at, with a step (dx, dy), or null.
export function faced(limits, floor, x, y, dx, dy) {
  const v = Math.hypot(dx, dy);
  if (v < 1e-9) return null;
  let best = null;
  for (const l of limits) {
    if (l.floor !== floor) continue;
    const [ex, ey] = nearest(...l.line, x, y), far = Math.hypot(ex, ey);
    if (far < REACH && (ex * dx + ey * dy) / (v * Math.max(far, 1e-9)) >= TOWARD && (!best || far < best.far)) best = { l, far };
  }
  return best?.l ?? null;
}
// The limit a tap meets: the straight line from the visitor to the tapped point crosses it, or ends within 0.15 m of it.
export function tapped(limits, floor, from, to) {
  const side = ([ax, ay], [bx, by], [px, py]) => (bx - ax) * (py - ay) - (by - ay) * (px - ax);
  return limits.find((l) => l.floor === floor && (distance(...l.line, ...to) < 0.15
    || (side(...l.line, from) * side(...l.line, to) < 0 && side(from, to, l.line[0]) * side(from, to, l.line[1]) < 0))) ?? null;
}
// Pushing: call it every frame with the step the visitor asked for (or null). Returns the limit once it has been pushed for 600 ms with
// less than 0.05 m of progress, and then only after a new push.
export function makePush() {
  let at = null;
  return (now, limits, me, want) => {
    const l = want && faced(limits, me.floor, me.x, me.y, ...want);
    if (!l) { at = null; return null; }
    if (at?.l !== l || Math.hypot(me.x - at.x, me.y - at.y) >= MOVED) at = { l, x: me.x, y: me.y, t: now, said: at?.l === l && at.said };
    if (at.said || now - at.t < PUSH) return null;
    at.said = true;
    return l;
  };
}
// Once per place every 10 s: `place` is the message and where its line is. Returns true when it may show.
export function makeOnce() {
  const last = new Map();
  return (l, now) => {
    const place = `${l.message} ${l.line}`;
    if (now - (last.get(place) ?? -Infinity) < AGAIN) return false;
    last.set(place, now);
    return true;
  };
}
