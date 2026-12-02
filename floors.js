// Floors with heights (building contract): which floor the visitor is on, the only ways from one floor to the next, how high each
// floor is and what a tap may reach. Each floor alone is a plan for walk.js, so floors may lie above each other; they meet only where
// a link says so. Pure functions: tools/building.test.mjs runs them in node.
import { inPolygon, route, walk, walkable } from './walk.js';

const REACH = 0.15;   // floor added on both sides of a link's edge, so a wall's thickness needs no floor of its own
const SIDE = 0.25;    // free room kept round the end of the rods: a turn tighter than shoulder width would lift the eye too fast
const RISER = 0.6;    // a single step (half landing, car park, patio) is spread over this much of the way
const EASE = { stairs: 0.4, ramp: 0.5 };   // how much of the way a slope takes to begin or end
const LOW = -0.35, HIGH = 1.2;   // how far under or over a floor a tapped point may be: the foot of a table or a wall, or a tread beside its slope

export const turn = (from, to) => ((to - from + 540) % 360 + 360) % 360 - 180;   // degrees, the shortest way round
export const smooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
export function distance([ax, ay], [bx, by], x, y) {   // from (x, y) to the segment a-b
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
}
export const holds = (f, x, y) => f.rooms.some((r) => inPolygon(r.polygon, x, y) || (r.openings ?? []).some(([x0, y0, x1, y1]) => x >= x0 && x <= x1 && y >= y0 && y <= y1));

// `flats`: id -> { z, level, rooms }, where rooms is the viewer's own list of loaded _room.json, so a room that arrives later counts at once.
export function makeNet(areas, flats) {
  const net = { floors: new Map(), links: [], doors: new Map(), shut: new Set() };   // doors.js fills `doors`; building.js puts the areas that aren't drawn yet in `shut`
  for (const [id, f] of Object.entries(flats)) net.floors.set(id, { ...f, id, space: id, area: id, grad: [0, 0], links: [] });
  for (const f of areas.flatMap((a) => (a.floors ?? []).map((f) => ({ ...f, area: a.area })))) {
    const m = f.slope ? (f.slope[1][1] - f.slope[0][1]) / (f.slope[1][0] - f.slope[0][0]) : 0;
    net.floors.set(f.id, { ...f, rooms: [f], grad: f.along === 'y' ? [0, m] : [m, 0], links: [] });
  }
  for (const l of areas.flatMap((a) => a.links ?? [])) {
    const pair = l.floors.map((id) => net.floors.get(id));
    if (!pair[0] || !pair[1]) continue;   // a floor that is not loaded: the edge stays a wall
    const link = { ...l, pair };
    net.links.push(link);
    for (const f of pair) f.links.push(link);
  }
  for (const l of net.links) prepare(l);
  return net;
}

export function plane(f, x, y) {   // the height as drawn, before any smoothing
  return f.slope ? f.slope[0][1] + (f.along === 'y' ? f.grad[1] * (y - f.slope[0][0]) : f.grad[0] * (x - f.slope[0][0])) : f.z;
}
const other = (l, f) => l.pair[l.pair[0] === f ? 1 : 0];
export const isStairs = (f) => f?.kind === 'stairs';

// n = metres past the edge, from the first floor of the link toward the second; u = metres along it from a.
const past = (l, x, y) => (x - l.a[0]) * l.n[0] + (y - l.a[1]) * l.n[1];
const along = (l, x, y) => (x - l.a[0]) * l.t[0] + (y - l.a[1]) * l.t[1];

function prepare(l) {
  const [A, B] = l.pair;
  let [a, b] = l.edge;
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]), t = [(b[0] - a[0]) / len, (b[1] - a[1]) / len], mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  let n = [-t[1], t[0]];
  const off = (s) => [mid[0] + n[0] * s, mid[1] + n[1] * s];
  if (!holds(B, ...off(REACH + 0.1)) && !holds(A, ...off(-REACH - 0.1))) n = [-n[0], -n[1]];
  const grad = (f) => f.grad[0] * n[0] + f.grad[1] * n[1], bend = grad(B) - grad(A);
  const stairs = isStairs(A) || isStairs(B);
  Object.assign(l, { n, t, bend: Math.abs(bend) > 1e-6 ? bend : 0, rise: plane(B, ...mid) - plane(A, ...mid), ease: stairs ? EASE.stairs : EASE.ramp, side: stairs ? SIDE : 0 });
  l.knee = l.bend ? -l.rise / l.bend : 0;   // where the two heights, carried on, meet: for a flight, one tread before its first step
  // An end of the edge is open where floor goes on beside it (the turn round the rods), closed where a wall stands.
  const near = new Set([A, B].flatMap((f) => [f, ...f.links.map((k) => other(k, f))]));
  const isOpenEnd = (p, s) => [0.05, -0.05].some((d) => [...near].some((f) => holds(f, p[0] + t[0] * s * 0.1 + n[0] * d, p[1] + t[1] * s * 0.1 + n[1] * d)));
  l.free = [isOpenEnd(a, -1), isOpenEnd(b, 1)];
  l.spurs = [];
  l.back = [0, 0];
  if (stairs && l.bend) {   // keep the visitor SIDE away from the end of the rods, on the level floor
    const s = B.slope ? -l.side : l.side;
    [a, b].forEach((p, i) => { if (l.free[i]) l.spurs.push([p, [p[0] + n[0] * s, p[1] + n[1] * s]]); });
  } else if (stairs && l.rise) {
    if (l.free[0]) a = [a[0] + t[0] * SIDE, a[1] + t[1] * SIDE];
    if (l.free[1]) b = [b[0] - t[0] * SIDE, b[1] - t[1] * SIDE];
    l.back = l.free.map((open) => (open ? SIDE / 2 : 0));   // the height turns round a point this much nearer the rods, so it changes more slowly beside them
  }
  Object.assign(l, { a, b, len: Math.hypot(b[0] - a[0], b[1] - a[1]) });
  const corner = (p, s) => [p[0] + n[0] * s, p[1] + n[1] * s];
  const post = (p) => [p, [p[0] + 1e-4, p[1]]];   // both floors keep the body the same distance from the ends of the edge, so a step across it fits on both
  l.strip = { polygon: [corner(a, -REACH), corner(b, -REACH), corner(b, REACH), corner(a, REACH)], barriers: [post(a), post(b)] };
  const xs = l.strip.polygon.map((p) => p[0]), ys = l.strip.polygon.map((p) => p[1]);
  l.box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

// `doors`: count every door that can open as open (to plan a walk through one).
// A link to an area that isn't drawn yet is a wall, whatever its door does: nobody walks onto nothing.
export const drawn = (net, l) => !l.pair.some((f) => net.shut.has(f.area));
export const isOpen = (net, l, doors = false) => drawn(net, l) && (!l.door || (net.doors.has(l.door) && (doors || net.doors.get(l.door).state === 'open')));

// A flat's walk map was made with its front door shut: while the door is open, what it blocks in the doorway is cut out.
const memo = new WeakMap();   // list of boxes -> link -> the same list without the doorway: asked for at every step
function carve(boxes, l) {
  const done = memo.get(boxes) ?? memo.set(boxes, new Map()).get(boxes);
  if (!done.has(l)) {
    const [x0, y0, x1, y1] = l.box;
    done.set(l, boxes.flatMap((b) => (b[2] <= x0 || b[0] >= x1 || b[3] <= y0 || b[1] >= y1 ? [b] : [
      [b[0], b[1], x0, b[3]], [x1, b[1], b[2], b[3]],
      [Math.max(b[0], x0), b[1], Math.min(b[2], x1), y0], [Math.max(b[0], x0), y1, Math.min(b[2], x1), b[3]],
    ].filter((c) => c[2] - c[0] > 1e-9 && c[3] - c[1] > 1e-9))));
  }
  return done.get(l);
}
function cleared(net, f, doors) {
  const ways = f.links.filter((l) => l.door && isOpen(net, l, doors));
  return ways.length ? f.rooms.map((r) => ({ ...r, blocked: ways.reduce(carve, r.blocked ?? []) })) : f.rooms;
}

// What walk.js needs for a visitor on one floor: that floor and a strip across each open edge, with everything that blocks on the far
// side. `wide` adds the whole floors across those edges, for the search round a door jamb (they never overlap: contract).
export function world(net, id, { wide = false, doors = false } = {}) {
  const f = net.floors.get(id), ways = f.links.filter((l) => isOpen(net, l, doors));
  if (!ways.length) return f.rooms;
  const out = [...cleared(net, f, doors)];
  for (const l of ways) {
    const far = cleared(net, other(l, f), doors), d = net.doors.get(l.door);
    out.push(l.strip, ...(wide ? far : far.map((r) => ({ ...r, polygon: [], openings: [] }))), { polygon: [], barriers: l.spurs });
    if (d && (doors || d.shown > 0)) out.push({ polygon: [], barriers: [[d.hinge, d.open]] });   // nobody walks through the open leaf
  }
  return out;
}

// Is (x, y) part of this floor? Its outline, or its own half of the strip at an open edge.
export function belongs(net, id, x, y, doors = false) {
  const f = net.floors.get(id);
  return holds(f, x, y) || f.links.some((l) => {
    const n = past(l, x, y) * (l.pair[0] === f ? 1 : -1), u = along(l, x, y);
    return n <= 0 && n >= -REACH && u >= 0 && u <= l.len && isOpen(net, l, doors);
  });
}
export const stands = (net, p) => net.floors.has(p.floor) && belongs(net, p.floor, p.x, p.y) && walkable(world(net, p.floor), p.x, p.y);

// The floor after going straight from p to q, starting on floor `id`: it changes only where the line crosses an open edge.
export function follow(net, id, p, q, doors = false) {
  for (let done = 0; ;) {
    const f = net.floors.get(id);
    let next = null;
    for (const l of f.links) {
      const s = l.pair[0] === f ? 1 : -1, n0 = s * past(l, ...p), n1 = s * past(l, ...q);
      if (n1 <= 0 || n1 <= n0 || !isOpen(net, l, doors)) continue;
      const at = n0 / (n0 - n1), u = along(l, p[0] + (q[0] - p[0]) * at, p[1] + (q[1] - p[1]) * at);
      if (at >= done - 1e-9 && u >= 0 && u <= l.len && (!next || at < next.at)) next = { at, l };
    }
    if (!next) return id;
    id = other(next.l, f).id;
    done = next.at;
  }
}

// One step of a visitor at the keys: walk.js on their floor, then onto the next floor if the step crossed an open edge. `v` is walk.js's
// { x, y, side, nap, way } plus `floor`.
export function step(net, v, dx, dy, now) {
  const from = [v.x, v.y];
  walk(world(net, v.floor, { wide: true }), v, dx, dy, now);
  const id = follow(net, v.floor, from, [v.x, v.y]);
  if (!belongs(net, id, v.x, v.y) || !walkable(world(net, id), v.x, v.y)) { [v.x, v.y] = from; v.way = null; }
  else if (id !== v.floor) { v.floor = id; v.way = null; }
}

// --- heights --------------------------------------------------------------------------------
// The smooth height people walk at; the eye is a fixed distance above it. Flat floors stay exactly level except just beside an edge
// where a slope or a step begins. There, both floors give the same height, so it never jumps.
const knee = (u, w) => (u <= -w / 2 ? 0 : u >= w / 2 ? u : (u + w / 2) ** 2 / (2 * w));   // max(0, u) with its corner rounded over w metres
export function height(net, id, x, y) {
  const f = net.floors.get(id);
  let z = plane(f, x, y);
  for (const l of f.links) {
    if (!l.bend && !l.rise) continue;
    const first = l.pair[0] === f, n = past(l, x, y), u = along(l, x, y);
    if (l.bend) {
      let lift = l.bend * knee(first ? n - l.knee : l.knee - n, l.ease);
      if (lift && !f.slope) {   // beside an open end the level floor stays level: the lift fades as one goes round that end
        for (const [i, e] of [u, l.len - u].entries()) {
          if (l.free[i]) lift *= e <= 0 ? 0 : smooth(1 - Math.atan2(Math.max(0, Math.abs(n) - l.side), e) / (Math.PI / 2));
          else if (e < 0) lift *= smooth(1 + e / l.ease);   // past a closed end too: a floor may reach round the line of its edge (the car park)
        }
      }
      z += lift;
    } else {   // a step: spread over RISER, and near an end of the edge over the turn round that end
      const e = Math.min(u + l.back[0], l.len - u + l.back[1]), r = Math.hypot(n, e);
      const t = e <= 0 ? +!first : smooth(0.5 + Math.atan2(n, e) / 2 * Math.hypot(2 / Math.PI, 2 * r / RISER));   // the turn near the end, RISER further out, with no kink between the two
      z += l.rise * (first ? t : t - 1);
    }
  }
  return z;
}

// On the stairs, or on the level floor just beside them where the eye already rises or sinks: the slower speed begins there.
export function climbing(net, p) {
  const f = net.floors.get(p.floor);
  return isStairs(f) || (!f.slope && f.links.some((l) => l.pair.some(isStairs)) && Math.abs(height(net, f.id, p.x, p.y) - f.z) > 1e-4);
}

// --- ways and taps --------------------------------------------------------------------------
// The nearest spot on this floor where a body fits, up to `far` metres away.
export function standing(net, id, x, y, far = 1.25, doors = false) {
  const on = world(net, id, { doors }), ok = (px, py) => belongs(net, id, px, py, doors) && walkable(on, px, py);
  if (ok(x, y)) return { floor: id, x, y };
  for (let r = 0.1; r < far; r += 0.1) for (let i = 0; i < 16; i++) {
    const px = x + r * Math.cos(i * Math.PI / 8), py = y + r * Math.sin(i * Math.PI / 8);
    if (ok(px, py)) return { floor: id, x: px, y: py };
  }
  return null;
}

function chain(net, from, to, doors) {   // the links to cross from one floor to another, fewest first
  const came = new Map([[from, null]]), queue = [from];
  for (const id of queue) {
    if (id === to) break;
    const f = net.floors.get(id);
    for (const l of f.links) {
      const g = other(l, f).id;
      if (!came.has(g) && isOpen(net, l, doors)) { came.set(g, { l, id }); queue.push(g); }
    }
  }
  if (!came.has(to)) return null;
  const out = [];
  for (let c = came.get(to); c; c = came.get(c.id)) out.unshift(c.l);
  return out;
}

// The way on foot from one spot to another, over as many floors as it takes: a list of { floor, x, y } that ends at `to`, or null.
// Narrow edges (a flight, a doorway) are crossed in the middle, wide ones at the nearest point at least 0.45 m from their ends.
export function way(net, from, to, doors = false) {
  const out = [];
  let at = from;
  const go = (p) => {
    const leg = route(world(net, at.floor, { doors }), [at.x, at.y], p);
    leg?.forEach(([x, y]) => out.push({ floor: at.floor, x, y }));
    return leg;
  };
  for (const l of chain(net, from.floor, to.floor, doors) ?? [null]) {
    if (!l) return null;
    const m = Math.min(0.45, l.len / 2), u = Math.max(m, Math.min(l.len - m, along(l, at.x, at.y)));
    const p = [l.a[0] + l.t[0] * u, l.a[1] + l.t[1] * u];
    if (!go(p)) return null;
    at = { floor: other(l, net.floors.get(at.floor)).id, x: p[0], y: p[1] };
  }
  return go([to.x, to.y]) && out;
}

// The floor reached by going straight toward (x, y), or the last one before the line leaves connected floor.
function sight(net, from, x, y, doors) {
  const n = Math.ceil(Math.hypot(x - from.x, y - from.y) / 0.04);
  let id = from.floor, p = [from.x, from.y];
  for (let i = 1; i <= n; i++) {
    const q = [from.x + (x - from.x) * i / n, from.y + (y - from.y) * i / n];
    id = follow(net, id, p, q, doors);
    if (!belongs(net, id, ...q, doors)) break;
    p = q;
  }
  return id;
}

// Where a tap at hit = { x, y, z, down } walks to, as { floor, x, y, z }, or null. z is building height; `down` marks a face that points
// down, such as the underside of a flight. Only the visitor's floor, the floor straight ahead and the stair parts up to two links away
// count, and only if the hit is at that floor's height. So a tap through a gap, the rods or glass never leads to another level.
export function aim(net, from, hit) {
  if (hit.down && net.floors.get(from.floor).space === 'comun') return null;
  const far = new Map([[from.floor, 1.25]]);
  if (!hit.down) {
    far.set(sight(net, from, hit.x, hit.y), 1.25);
    let ring = [net.floors.get(from.floor)];
    for (let i = 0; i < 2; i++) {
      ring = ring.flatMap((f) => f.links.filter((l) => isOpen(net, l)).map((l) => other(l, f))).filter(isStairs);
      for (const f of ring) if (!far.has(f.id)) far.set(f.id, 0.35);
    }
  }
  let best = null;
  for (const [id, reach] of far) {
    const f = net.floors.get(id);
    if (!f.slope && (hit.z - f.z <= LOW || hit.z - f.z >= HIGH)) continue;
    const p = standing(net, id, hit.x, hit.y, reach);
    if (!p) continue;
    const z = height(net, id, p.x, p.y), d = Math.hypot(p.x - hit.x, p.y - hit.y);
    if (hit.z - z > LOW && hit.z - z < HIGH && (!best || d < best.d)) best = { ...p, d, z: isStairs(f) && !d && hit.z - z <= -LOW ? hit.z : z };   // on a step, the ring lies on the step itself
  }
  return best;
}
