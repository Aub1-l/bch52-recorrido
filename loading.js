// What to load, and when (UI-SPEC-BUILDING 5.2). Pure functions: tools/loading.test.mjs runs them in node.
import { isStairs } from './floors.js';

const NEAR = 2.5, TOWARD = Math.cos(Math.PI / 3);   // metres from the middle of a front door, heading within 60 degrees of it
const GLASS = 'pb_hall';                            // the glass of this hall looks down on the ramp, so its flights count too
const CAR_PARK = ['entrance', 'parking_hall', GLASS];

// Does this flight or half landing lead to floor `to`, without another hall between?
export function leadsTo(net, id, to) {
  const seen = new Set([id]), queue = [net.floors.get(id)];
  if (!isStairs(queue[0])) return false;
  for (const f of queue) for (const l of f.links) {
    const g = l.pair[l.pair[0] === f ? 1 : 0];
    if (g.id === to) return true;
    if (isStairs(g) && !seen.has(g.id)) { seen.add(g.id); queue.push(g); }
  }
  return false;
}

// The areas whose model is needed now, most urgent first. me = { floor, x, y, dx, dy }: where the visitor is and their last step.
export function due(net, me) {
  const f = net.floors.get(me.floor), out = [f.area], v = Math.hypot(me.dx, me.dy);   // their own area: a link or a saved place may start in one
  for (const d of net.doors.values()) if (d.link.pair.includes(f)) {
    const [x, y] = [(d.link.a[0] + d.link.b[0]) / 2 - me.x, (d.link.a[1] + d.link.b[1]) / 2 - me.y], far = Math.hypot(x, y);
    if (d.asked || (v > 1e-6 && far <= NEAR && (far < 1e-6 || (x * me.dx + y * me.dy) / (v * far) >= TOWARD))) out.push(d.link.pair[d.link.pair[0] === f ? 1 : 0].area);
  }
  for (const l of f.links) if (!l.door) out.push(l.pair[l.pair[0] === f ? 1 : 0].area);   // through an open doorway: a visitor who starts in the car park can leave it
  if (CAR_PARK.includes(f.id) || leadsTo(net, f.id, GLASS)) out.push('parking');
  return [...new Set(out)];
}
