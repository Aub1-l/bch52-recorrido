// Front doors (UI-SPEC-BUILDING 2.2): a door opens when the visitor walks toward it or taps it, never passes through the camera, and
// shuts behind them. Pure functions: the viewer turns the leaf by angle() and fades it to `shown`. tools/building.test.mjs runs them in node.
import { distance, turn } from './floors.js';

const NEAR = 1.2, TOWARD = Math.cos(Math.PI / 3);   // opens within this many metres of the middle of the doorway, heading within 60 degrees of it
const LEAVE = 2, WAIT = 0.35, BEYOND = 0.8;         // shuts this far away; the visitor waits this far short of it; a tap goes this far beyond
const SWING = 0.5, FADE = 0.2;                      // seconds
const BODY = 0.12, CLEAR = 0.3;                     // the leaf keeps this far from the camera; a hidden leaf comes back once the visitor is this clear of it
const DEG = Math.PI / 180;
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

// One door for each link that names one. `old`: the doors of the net this one replaces, so a door that is open stays open.
export function addDoors(net, areas, old = new Map()) {
  for (const d of areas.flatMap((a) => a.doors ?? [])) {
    const link = net.links.find((l) => l.door === d.id);
    if (!link) continue;   // one of its two floors is not loaded: the door stays shut
    const bearing = ([x, y]) => Math.atan2(y - d.hinge[1], x - d.hinge[0]) / DEG;
    const from = bearing(d.shut), was = old.get(d.id);
    net.doors.set(d.id, { ...d, link, from, swing: turn(from, bearing(d.open)), state: was?.state ?? 'shut', k: was?.k ?? 0, shown: was?.shown ?? 1, fading: false, asked: false, wanted: false });
  }
}

export const angle = (d) => d.swing * ease(d.k);   // degrees the leaf has turned from shut
const middle = ({ link: { a, b } }) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

// Is (x, y) in the part of the swing between two angles from shut? The leaf would pass through the camera there.
function inSwing(d, x, y, lo, hi) {
  const dx = x - d.hinge[0], dy = y - d.hinge[1], r = Math.hypot(dx, dy);
  if (r > d.leaf + BODY) return false;
  if (r < BODY) return true;
  const at = turn(d.from, Math.atan2(dy, dx) / DEG) * Math.sign(d.swing), margin = Math.asin(BODY / r) / DEG;
  return at > lo - margin && at < hi + margin;
}

// One frame of every door. me = { floor, x, y, z, dx, dy }: z is the floor's height, dx and dy the last step (0 when standing still, so
// turning never opens a door). ready(d): what lies behind the door can be shown. seen(d): the visitor could see it move. instant: reduced motion.
export function updateDoors(net, me, dt, { ready = () => true, seen = () => true, instant = false } = {}) {
  for (const d of net.doors.values()) {
    const [cx, cy] = middle(d), all = Math.abs(d.swing), now = Math.abs(angle(d));
    const z = d.link.pair[0].z, far = Math.hypot(cx - me.x, cy - me.y, z - me.z), v = Math.hypot(me.dx, me.dy);   // z, because other floors lie above and below
    const at = d.link.pair.some((f) => f.id === me.floor), flat = Math.hypot(cx - me.x, cy - me.y);
    const toward = at && v > 1e-6 && far <= NEAR && (flat < 1e-6 || ((cx - me.x) * me.dx + (cy - me.y) * me.dy) / (v * flat) >= TOWARD);
    d.wanted = toward || d.asked || (d.wanted && far < LEAVE);
    if ((d.state === 'shut' || d.state === 'closing') && (toward || d.asked || (d.state === 'shut' && d.wanted)) && ready(d)) {
      d.state = 'opening';
      net.lastDoor = d.id;
    }
    if (d.state === 'opening') {
      d.fading ||= inSwing(d, me.x, me.y, now, all);
      if (instant) { d.k = 1; if (d.fading) d.shown = 0; }
      else if (d.fading) d.shown = Math.max(0, d.shown - dt / FADE);   // fades out where it is, and comes back open
      else d.k = Math.min(1, d.k + dt / SWING);
      if (d.fading ? d.shown === 0 : d.k === 1) Object.assign(d, { k: 1, state: 'open', fading: false });
    } else if (d.state === 'open') {
      if (d.shown < 1 && (d.shown > 0 || distance(d.hinge, d.open, me.x, me.y) >= CLEAR)) d.shown = instant ? 1 : Math.min(1, d.shown + dt / FADE);
      if (!d.asked && (far >= LEAVE || (net.lastDoor && net.lastDoor !== d.id)) && !(at && inSwing(d, me.x, me.y, 0, all))) {
        d.state = 'closing';
        d.wanted = false;
        d.shown = 1;
      }
    }
    if (d.state === 'closing') {
      d.k = instant || !seen(d) ? 0 : Math.max(0, d.k - dt / SWING);
      if (d.k === 0) d.state = 'shut';
    }
  }
}

// True while the visitor must wait: the step from p to q would bring them closer than 0.35 m to a doorway that is about to open.
export function waits(net, floor, p, q) {
  for (const d of net.doors.values()) {
    if (d.state === 'open' || !d.wanted || !d.link.pair.some((f) => f.id === floor)) continue;
    const to = distance(d.link.a, d.link.b, ...q);
    if (to < WAIT && to < distance(d.link.a, d.link.b, ...p)) return true;
  }
  return false;
}

// Where a tap on the door or its label leads: the floor on the other side, a little past the doorway.
export function beyond(d, floor) {
  const [cx, cy] = middle(d), { pair, n } = d.link, s = pair[0].id === floor ? BEYOND : -BEYOND;
  return { floor: pair[s > 0 ? 1 : 0].id, x: cx + n[0] * s, y: cy + n[1] * s };
}
