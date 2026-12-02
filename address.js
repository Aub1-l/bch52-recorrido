// Where a link starts, and the `at` of the address (UI-SPEC-BUILDING 6.1). Pure functions: tools/travel.test.mjs runs them in node.
export const spaceOf = (s) => s.space ?? '201';
export const atOf = (s) => `${spaceOf(s)}.${s.sid ?? s.id}`;   // sid: the id in its own flat's stops.json
const ALONE = { comun: 'vestibulo_pb' };   // a space on its own: its entrance (`entrada` in a flat)

// `at` is what the address says; `stops` are the stops of the tour. Returns the stop to start at, or null (201's entrance) when there is
// no `at`, or the space isn't in the tour. `fachada` is not in the tour yet, so its link goes to the street entrance.
export function parseAt(at, stops) {
  if (!at) return null;
  const [space, id] = at.split('.'), list = stops.filter((s) => spaceOf(s) === space);
  if (!list.length) return null;
  if (id === 'fachada' && space === 'comun') return list.find((s) => s.id === 'acceso') ?? null;
  if (!id) return list.find((s) => (s.sid ?? s.id) === (ALONE[space] ?? 'entrada')) ?? list[0];
  return list.find((s) => (s.sid ?? s.id) === id) ?? list[0];
}

// Where the tour starts: the kept position of this tab (a reload), if it is in the space of the address; otherwise the address.
// kept = { floor, x, y, yaw, pitch } or null; an old one has no floor and is in 201. floors: the net's; a flat's floor is its own space.
// Returns { stop, kept }: one of them is null.
export function startAt(at, kept, stops, floors) {
  const stop = parseAt(at, stops);
  if (kept) {
    const floor = kept.floor ?? '201', space = floor === '201' ? '201' : floors.get(floor)?.space ?? 'comun';
    if ((space === '201' || floors.has(floor)) && (!at || (stop && spaceOf(stop) === space))) return { stop: null, kept: { ...kept, floor } };
  }
  return { stop, kept: null };
}

// The stop that names where a visitor is, for `at` and the arrows. In a flat, ui.js knows it already. me = { floor, x, y, z }: z is the
// height; `where(s)` gives a stop's { x, y, z }. On a floor with stops of its own: the nearest of them. On the ramp: the car park's. On
// the stairs: the nearest hall or the street entrance.
export function nearestStop(common, me, where, onStairs) {
  const own = common.filter((s) => s.floor === me.floor), park = common.filter((s) => s.area === 'parking');
  const list = own.length ? own : onStairs || !park.length ? common.filter((s) => s.area !== 'parking') : park;
  const far = (s) => { const p = where(s); return Math.hypot(p.x - me.x, p.y - me.y, p.z - me.z); };
  return [...list].sort((a, b) => far(a) - far(b))[0] ?? null;
}
