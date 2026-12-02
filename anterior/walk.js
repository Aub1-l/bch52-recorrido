// Where the camera may stand and how it gets about, from the `_room.json` of every loaded room (SCENE-CONTRACT.md).
// Pure functions, so tools/walk.test.mjs can run them in node.
// Body clearance to walls and furniture, metres. Small on purpose: a 0.75 m doorway leaves a lane about 0.6 m wide for the
// camera (Aubin, 30 Nov 2026: every room must be reached on foot). The camera's near plane (0.03 m, viewer.js) is well inside it.
export const RADIUS = 0.08;

// Two rings of probe points: the inner one catches thin partitions between two rooms.
const RING = [0.5, 1].flatMap((r) => Array.from({ length: 8 }, (_, i) => [r * Math.cos(i * Math.PI / 4), r * Math.sin(i * Math.PI / 4)]));

export function inPolygon(p, x, y) {
  let inside = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    if ((p[i][1] > y) !== (p[j][1] > y) && x < (p[j][0] - p[i][0]) * (y - p[i][1]) / (p[j][1] - p[i][1]) + p[i][0]) inside = !inside;
  }
  return inside;
}

const inBox = ([x0, y0, x1, y1], x, y, pad = 0) => x > x0 - pad && x < x1 + pad && y > y0 - pad && y < y1 + pad;

function edgeDistance(x, y, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
}

// Floor = the room outlines plus the door openings between them; the body must fit on it and clear the furniture.
// `radius` is only passed by the tests, to measure how wide the way is.
export function walkable(rooms, x, y, radius = RADIUS) {
  const floor = (px, py) => rooms.some((r) => inPolygon(r.polygon, px, py) || (r.openings ?? []).some((o) => inBox(o, px, py, 1e-9)));  // 1e-9: a point exactly on the line where room and doorway meet is floor
  return floor(x, y) && RING.every(([dx, dy]) => floor(x + dx * radius, y + dy * radius))
    && !rooms.some((r) => (r.barriers ?? []).some(([a, b]) => edgeDistance(x, y, a, b) < radius) || (r.blocked ?? []).some((b) => inBox(b, x, y, radius)));
}

// One step of walking by (dx, dy). Straight on if the body fits; otherwise along the wall: the part of the step that runs with
// a plan axis, or (for walls at an angle) the nearest heading that fits, up to 75 degrees to either side and slower the more it
// turns. A visitor who walks straight at the middle of a wall stops. `side` (1 or -1) is the way the last step turned, tried
// first so the slide does not flip.
const TURNS = [15, 30, 45, 60, 75].map((d) => [Math.cos(d * Math.PI / 180), Math.sin(d * Math.PI / 180)]);
export function advance(rooms, x, y, dx, dy, side = 1) {
  if (walkable(rooms, x + dx, y + dy)) return [x + dx, y + dy, side];
  for (const [ex, ey] of Math.abs(dx) > Math.abs(dy) ? [[dx, 0], [0, dy]] : [[0, dy], [dx, 0]]) if ((ex || ey) && walkable(rooms, x + ex, y + ey)) return [x + ex, y + ey, side];
  for (const [c, n] of TURNS) for (const s of [side, -side]) {
    const ex = (dx * c - dy * n * s) * c, ey = (dx * n * s + dy * c) * c;
    if (walkable(rooms, x + ex, y + ey)) return [x + ex, y + ey, s];
  }
  return [x, y, side];
}

export function clear(rooms, a, b) {  // can the body go straight from a to b?
  const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.04);
  for (let i = 1; i <= n; i++) if (!walkable(rooms, a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n)) return false;
  return true;
}

// For a visitor who is stuck while heading along the unit vector (ux, uy): a way round (a list of points) to the floor half a
// metre or so ahead that never strays more than 0.35 m to the side (through the doorway beside a jamb, round the corner of a
// bed), or null. Someone walking at a wall with the door further off than that stays where they are.
// `beside`: look next to the heading line as well, nearest first. In a door recess the wall goes on behind the jamb, so straight
// ahead there is never floor, only beside it (BCH52, baño 2 door, 1 Dec 2026).
const LANE = 0.35, BESIDE = [0.1, -0.1, 0.2, -0.2, 0.3, -0.3];
export function detour(rooms, x, y, ux, uy, beside = false) {
  const here = rooms.map((r) => ({ ...r, blocked: (r.blocked ?? []).filter((b) => inBox(b, x, y, 1.2)) }));   // only what is within reach: the search runs on a phone
  for (const off of beside ? BESIDE : [0]) for (const ahead of beside ? [0.3, 0.5, 0.8] : [0.5, 0.8]) {
    const to = [x + ux * ahead - uy * off, y + uy * ahead + ux * off];
    const lane = (px, py) => { const f = (px - x) * ux + (py - y) * uy; return Math.abs((px - x) * uy - (py - y) * ux) <= LANE && f > -0.3 && f < ahead + 0.2; };
    const way = walkable(here, ...to) && route(here, [x, y], to, 250, lane);
    if (way && way.every((p) => lane(...p))) return way;
  }
  return null;
}

// One step of a visitor who holds "forward" (the keys, the wheel, the drag stick). `v` = { x, y, side, nap, way } is changed in
// place; `now` in milliseconds. Straight on where the body fits. Blocked: along a way round if there is one, else along the wall;
// and where that gives less than 0.3 of the step (a door jamb met nearly head on) back out beside the heading. A way round is
// followed to its end while the visitor keeps the heading (within 18 degrees): choosing again at every step, they took one step
// along it and one back at the jamb, for ever. After a search that found nothing, the next one waits 0.4 s.
export function walk(rooms, v, dx, dy, now) {
  const len = Math.hypot(dx, dy), ux = dx / len, uy = dy / len;
  const toward = (p) => { const k = len / Math.hypot(p[0] - v.x, p[1] - v.y); return advance(rooms, v.x, v.y, (p[0] - v.x) * k, (p[1] - v.y) * k, v.side); };
  const moved = (n) => (n ? Math.hypot(n[0] - v.x, n[1] - v.y) : 0);
  if (v.way && ux * v.ux + uy * v.uy < 0.95) v.way = null;
  while (v.way?.length && Math.hypot(v.way[0][0] - v.x, v.way[0][1] - v.y) < Math.max(len, 1e-6)) v.way.shift();
  let next = v.way?.length ? toward(v.way[0]) : null;
  if (moved(next) < 1e-4) {
    v.way = null;
    next = advance(rooms, v.x, v.y, dx, dy, v.side);
    if (now > v.nap && !walkable(rooms, v.x + dx, v.y + dy)) {
      for (const beside of moved(next) < 0.3 * len ? [false, true] : [false]) {
        const way = v.way ? null : detour(rooms, v.x, v.y, ux, uy, beside);
        if (way && moved(toward(way[0])) >= 1e-4) { Object.assign(v, { way, ux, uy }); next = toward(way[0]); }
      }
      if (!v.way) v.nap = now + 400;
    }
  }
  [v.x, v.y, v.side] = next;
}

// The way on foot from a to b round walls and furniture, as a list of points ending at b, or null when there is none.
// A* over a 0.1 m grid, eight directions, no cutting of corners; then every point the body can walk straight past is dropped. `lane`: only grid points it accepts (detour()).
const G = 0.1, K = 4096;
export function route(rooms, a, b, limit = 20000, lane = null) {
  if (clear(rooms, a, b)) return [b];
  const ok = new Map();
  const free = (i, j) => { const k = i * K + j; if (!ok.has(k)) ok.set(k, (!lane || lane(i * G, j * G)) && walkable(rooms, i * G, j * G, RADIUS + 0.01)); return ok.get(k); };   // + 1 cm: a way never runs exactly along the clearance, where rounding blocks it
  const near = ([x, y]) => {  // the grid point next to a spot that the body can reach from it
    const i = Math.round(x / G), j = Math.round(y / G);
    for (const [di, dj] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) if (free(i + di, j + dj) && clear(rooms, [x, y], [(i + di) * G, (j + dj) * G])) return [i + di, j + dj];
    return null;
  };
  const s = near(a), e = near(b);
  if (!s || !e) return null;
  const h = (i, j) => { const di = Math.abs(i - e[0]), dj = Math.abs(j - e[1]); return Math.max(di, dj) + 0.4142 * Math.min(di, dj); };
  const cost = new Map([[s[0] * K + s[1], 0]]), from = new Map(), done = new Set();
  const open = [[h(...s), ...s]];
  while (open.length && done.size < limit) {
    let m = 0;
    for (let k = 1; k < open.length; k++) if (open[k][0] < open[m][0]) m = k;
    const [, i, j] = open.splice(m, 1)[0], key = i * K + j;
    if (done.has(key)) continue;
    done.add(key);
    if (i === e[0] && j === e[1]) {
      const cells = [b];
      for (let c = key; c !== undefined; c = from.get(c)) cells.unshift([Math.floor(c / K) * G, (c % K) * G]);
      const pts = [];
      for (let p = a, k = 0; k < cells.length;) {  // from each point, straight to the furthest one in sight
        let far = cells.length - 1;
        while (far > k && !clear(rooms, p, cells[far])) far--;
        pts.push(p = cells[far]); k = far + 1;
      }
      return pts;
    }
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      const ni = i + di, nj = j + dj, nk = ni * K + nj;
      if (done.has(nk) || !free(ni, nj) || (di && dj && !(free(ni, j) && free(i, nj)))) continue;
      const c = cost.get(key) + (di && dj ? 1.4142 : 1);
      if (c < (cost.get(nk) ?? Infinity)) { cost.set(nk, c); from.set(nk, key); open.push([c + h(ni, nj), ni, nj]); }
    }
  }
  return null;
}
