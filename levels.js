// One plan per level (UI-SPEC-BUILDING 3.1): which level's plan shows, and its drawing. `levels` is levels.json (tools/make_levels.py).
// Pure functions: tools/levels.test.mjs runs them in node.
import { isStairs } from './floors.js';

export const ORDER = ['e', 'pb', '1', '2'];   // bottom to top
const SLACK = 0.15;                            // metres of height a visitor on the stairs goes past halfway before the plan changes
const levelOf = (f) => f.level ?? (isStairs(f) ? null : 'pb');   // the street entrance is drawn on the ground-floor plan

// The visitor's level: on a flight, the nearer of the two levels it joins, by height. me = { floor, z }; `shown` = the level that shows now.
export function planLevel(net, me, shown) {
  const f = net.floors.get(me.floor);
  if (levelOf(f)) return levelOf(f);
  const ends = new Set(), seen = new Set([f]), queue = [f];
  for (const g of queue) for (const l of g.links) {
    const h = l.pair[l.pair[0] === g ? 1 : 0];
    if (seen.has(h)) continue;
    seen.add(h);
    if (isStairs(h)) queue.push(h); else ends.add(h);
  }
  const [low, high] = [...ends].sort((a, b) => a.z - b.z);
  if (!high) return low ? levelOf(low) : shown;
  const mid = (low.z + high.z) / 2, [a, b] = [levelOf(low), levelOf(high)];
  if ((shown === a || shown === b) && Math.abs(me.z - mid) < SLACK) return shown;
  return me.z < mid ? a : b;
}

// The drawing of one level. here: the visitor is on it; floor: the floor they stand on; flat: the flat they are in (its rooms are lighter);
// picked: the flat marked with the travertine line (3.1).
export function planSvg(levels, level, { here = false, flat = null, floor = null, room = null, picked = null } = {}) {
  const [x0, y0, w, h] = levels.view, top = y0 + h, d = levels.levels[level];
  const path = (p, close = true) => (!p.length ? '' : `M${p.map(([x, y]) => `${x} ${+(top - y).toFixed(2)}`).join('L')}${close ? 'Z' : ''}`);   // an empty outline (101's, 01-trace has none) draws nothing
  const all = (list, close) => list.map((p) => path(p, close)).join('');
  const flats = Object.entries(d.flats).map(([id, f]) => `<g class="${id === flat ? 'mine' : 'far'}${id === picked ? ' picked' : ''}" data-flat="${id}"><path class="o" d="${path(f.outline)}"/>`
    + `${f.rooms.map((r) => `<path class="r${r.id === room ? ' cur' : ''}" data-room="${r.id}" d="${path(r.polygon)}"/>`).join('')}<path class="w" d="${all(f.walls)}"/><path class="wl" d="${all(f.lines, false)}"/></g>`).join('');
  return `<svg class="plan tall${here ? '' : ' away'}" viewBox="${x0} 0 ${w} ${h}" preserveAspectRatio="xMidYMid meet" aria-hidden="true">`
    + d.regions.map((r) => `<path class="r a${here && r.floor === floor ? ' cur' : ''}" data-floor="${r.floor}" d="${path(r.polygon)}"/>`).join('')
    + `${flats}<path class="t" d="${all(d.outlines)}"/><path class="w" d="${all(d.walls)}"/><path class="wl" d="${all(d.lines, false)}"/>`
    + '<g class="me"><path class="cone" d="M0 0L2.165 -1.25A2.5 2.5 0 0 1 2.165 1.25Z"/><circle r="0.27"/></g></svg>';
}
// Where each flat's number goes, as a part of the plan's width and height (its size on screen never changes, so it isn't in the drawing).
export function flatLabels(levels, level) {   // in the middle of the flat's living room, where it reads best (Aubin, 2 Dec)
  const [x0, y0, w, h] = levels.view;
  return Object.entries(levels.levels[level].flats).map(([id, f]) => {
    const room = f.rooms.find((r) => r.id === 'sala_comedor_cocina') ?? f.rooms[0], [x, y] = centre(room?.polygon ?? f.outline);
    return { id, x, y, left: (x - x0) / w, top: 1 - (y - y0) / h };
  });
}
export function inside(p, x, y) {
  let hit = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) if ((p[i][1] > y) !== (p[j][1] > y) && x < ((p[j][0] - p[i][0]) * (y - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) hit = !hit;
  return hit;
}
export function centre(p) {   // the polygon's centroid, or the middle of its box when that falls outside (an L-shaped room)
  let a = 0, cx = 0, cy = 0;
  p.forEach(([x0, y0], i) => { const [x1, y1] = p[(i + 1) % p.length], k = x0 * y1 - x1 * y0; a += k; cx += (x0 + x1) * k; cy += (y0 + y1) * k; });
  const mid = (k) => (Math.min(...p.map((q) => q[k])) + Math.max(...p.map((q) => q[k]))) / 2, c = a ? [cx / (3 * a), cy / (3 * a)] : [mid(0), mid(1)];
  return inside(p, ...c) ? c : [mid(0), mid(1)];
}
