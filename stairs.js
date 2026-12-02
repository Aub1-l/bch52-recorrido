// Moving on the stairs (UI-SPEC-BUILDING 2.3): speeds, and walks the visitor doesn't steer (a tap on a step, or a label such as
// "Subir al nivel 2"). The eye height comes from floors.js height(). Pure functions: tools/building.test.mjs runs them in node.
import { climbing, follow, height, isOpen, isStairs, smooth, turn, way, world } from './floors.js';
import { walkable } from './walk.js';

const FLAT = 1.4, STAIRS = 1.1, TURNING = 0.7;   // metres a second along the plan: level floor, stairs, half landing until the view has turned (was 0.8 and 0.5: Aubin, 2 Dec)
const CHANGE = 300;                              // ms a change of speed takes
const TURN = 60, TILT = 10, AHEAD = 0.5;         // degrees a second the view may turn and tilt; it looks this many metres along the way
const PITCH = { up: 4, down: -8 };
const DEG = Math.PI / 180;

// A number that goes to its new value over 300 ms. Start with still().
export const still = (v = 0) => ({ from: v, to: v, t0: -1e9 });
export function settle(s, to, now) {
  const value = () => s.from + (s.to - s.from) * smooth((now - s.t0) / CHANGE);
  if (to !== s.to) Object.assign(s, { from: value(), to, t0: now });
  return value();
}
// How much of a step of `d` metres in `dt` seconds is left (0 to 1), however it is made (keys, Shift, stick, wheel). k = settle(gait, climbing() ? 1 : 0, now).
export function slower(d, dt, k) {
  const v = d / dt;
  return v > STAIRS && v < Infinity ? (v + (STAIRS - v) * k) / v : 1;   // Infinity: a frame of 0 ms
}

// --- walks ----------------------------------------------------------------------------------
const landing = (f) => isStairs(f) && !f.slope;
function point(w, m) {   // the point m metres along the walk
  let i = 1;
  while (i < w.pts.length - 1 && m > w.along[i]) m -= w.along[i++];
  const a = w.pts[i - 1], b = w.pts[i], k = w.along[i] ? Math.min(1, m / w.along[i]) : 1;
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
}
function heading(w, p, m) {
  const q = point(w, Math.min(w.total, m));
  return Math.hypot(q[0] - p[0], q[1] - p[1]) > 0.05 ? Math.atan2(q[1] - p[1], q[0] - p[0]) / DEG : null;
}

// `to`: a list of points from floors.js way(). `look`: the view follows the way (stair labels); without it only the visitor turns it.
export function startWalk(net, from, to, look = false) {
  const pts = [from, ...to].map((p) => [p.x, p.y]), along = pts.map((p, i) => (i ? Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0));
  const w = { pts, along, total: along.reduce((a, b) => a + b), m: 0, good: 0, speed: still(), look, exits: [] };
  const end = to.at(-1);
  w.pitch = height(net, end.floor, end.x, end.y) > height(net, from.floor, from.x, from.y) ? PITCH.up : PITCH.down;
  for (let m = 0, id = from.floor; look && m < w.total; m += 0.04) {   // where the way leaves each half landing, and which way it then goes
    const next = follow(net, id, point(w, m), point(w, m + 0.04), true);
    if (landing(net.floors.get(id)) && !landing(net.floors.get(next))) w.exits.push([m, heading(w, point(w, m + 0.1), m + 0.4)]);
    id = next;
  }
  return w;
}

// One frame of a walk: moves `pose` ({ floor, x, y, yaw, pitch }). Returns 'walking', 'waiting' (at a door that is opening: `hold`
// says so), 'done', or 'blocked'. Speed comes from dt, so a tab that was away never jumps ahead.
export function stepWalk(net, w, pose, dt, now, hold = () => false) {
  const f = net.floors.get(pose.floor), exit = landing(f) ? w.exits.find(([m]) => m >= w.m)?.[1] : null;
  const turning = exit != null && w.look && Math.abs(turn(pose.yaw, exit)) > 5;
  const pace = settle(w.speed, turning ? TURNING : climbing(net, pose) ? STAIRS : FLAT, now);
  const stop = Math.min(w.total, w.m + dt * Math.min(pace, Math.sqrt(2 * STAIRS / (CHANGE / 1000) * (w.total - w.m)) + 0.02));   // slows down over the last centimetres
  for (let m = w.m; ;) {
    m = Math.min(stop, m + 0.04);
    const q = point(w, m), p = [pose.x, pose.y];
    if (hold(p, q)) { w.speed = still(); w.m = w.good; return 'waiting'; }
    const id = follow(net, pose.floor, p, q);
    if (walkable(world(net, id), ...q)) { pose.floor = id; [pose.x, pose.y] = q; w.good = m; }
    else if (m - w.good > 0.1) return 'blocked';   // a planned way may clip a door jamb by a centimetre or two (viewer.js step())
    w.m = m;
    if (m >= stop) break;
  }
  if (w.look) {
    const to = heading(w, [pose.x, pose.y], w.m + AHEAD);
    if (to != null) pose.yaw += Math.max(-TURN * dt, Math.min(TURN * dt, turn(pose.yaw, to)));
    pose.pitch += Math.max(-TILT * dt, Math.min(TILT * dt, w.pitch - pose.pitch));
  }
  return w.m >= w.total ? 'done' : 'walking';
}

// --- whole legs, for the labels at the foot and head of each flight ---------------------------
// The legs that start on a level floor, each as far as the next level floor: { to, up, at, end }, where `at` is the middle of its
// first edge (the label) and `end` is where the walk stops. A flight that leads nowhere has none.
export function legs(net, id) {
  const start = net.floors.get(id), out = [];
  if (isStairs(start)) return out;
  for (const first of start.links.filter((l) => isOpen(net, l) && l.pair.some(isStairs))) {
    let l = first, f = start;
    do {
      f = l.pair.find((g) => g !== f);
      if (!isStairs(f)) break;
      l = f.links.find((k) => k !== l && isOpen(net, k));
    } while (l);
    if (!l) continue;
    const s = (l.pair[0] === f ? -1 : 1) * 0.55, mid = [(l.a[0] + l.b[0]) / 2, (l.a[1] + l.b[1]) / 2], z = height(net, f.id, mid[0] + l.n[0] * s, mid[1] + l.n[1] * s);
    out.push({ to: f.id, up: z > start.z, at: [(first.a[0] + first.b[0]) / 2, (first.a[1] + first.b[1]) / 2, start.z], end: { floor: f.id, x: mid[0] + l.n[0] * s, y: mid[1] + l.n[1] * s } });
  }
  return out;
}

// The walk for a leg, with its corners rounded so the body doesn't change direction all at once. null when there is no way.
export function walkLeg(net, from, leg) {
  const pts = way(net, from, leg.end);
  if (!pts) return null;
  let round = [from, ...pts];
  for (let i = 0; i < 3; i++) {
    round = [round[0], ...round.slice(1).flatMap((b, k) => {
      const a = round[k], mix = (t) => ({ floor: b.floor, x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      return [mix(0.25), mix(0.75)];
    }), round.at(-1)];
  }
  const test = startWalk(net, from, round.slice(1)), at = { floor: from.floor, x: from.x, y: from.y };
  for (let m = 0.04; m < test.total + 0.04; m += 0.04) {   // rounding a corner may touch something: then the way as planned is used
    const q = point(test, Math.min(m, test.total));
    at.floor = follow(net, at.floor, [at.x, at.y], q);
    [at.x, at.y] = q;
    if (!walkable(world(net, at.floor), ...q)) return startWalk(net, from, pts, true);
  }
  return startWalk(net, from, round.slice(1), true);
}
