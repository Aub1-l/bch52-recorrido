// Where the visitor is, as the interface names it (UI-SPEC-BUILDING 2.1 and 2.6). It comes only from the floor they stand on, and changes
// 0.2 m past the edge between two places, both ways, so it doesn't flicker. Pure functions: tools/building.test.mjs runs them in node.
import { distance } from './floors.js';

const SLACK = 0.2;
export const placeKey = (f) => [f.space, f.level ?? f.between.join('-'), f.space === 'comun' ? f.room : ''].join(' ');

// `shown`: the id of the floor whose place shows now, or null. Returns the id of the floor whose place should show.
export function placeAt(net, at, shown) {
  const now = net.floors.get(at.floor), old = net.floors.get(shown);
  if (!old || placeKey(old) === placeKey(now)) return now.id;
  const near = now.links.some((l) => l.pair.some((f) => f !== now && placeKey(f) === placeKey(old)) && distance(...l.edge, at.x, at.y) < SLACK);
  return near ? old.id : now.id;
}

// The stop that names line 1 on a shared floor: the nearest one of that same floor, and only if it has several. null: the floor's own name
// (its `room`). nearestStop() in address.js can't serve here: for the address and the arrows, it also takes stops of other floors.
export function stopOn(common, f, { x, y }) {
  const own = common.filter((s) => s.floor === f.id), far = (s) => Math.hypot(s.pos[0] - x, s.pos[1] - y);
  return own.length > 1 ? own.sort((a, b) => far(a) - far(b))[0] : null;
}

// The two lines of the bottom bar and the name for screen readers. `t` = ui.js t(); `room` = the name of the room, in a flat.
export function placeText(f, t, { short = false, room = '', stop = f.room } = {}) {   // `stop`: the name stopOn() gives, if any
  if (f.space !== 'comun') {
    const words = { flat: f.space, level: t(`level.inline.${f.level}`) };
    return { room, place: t(short ? 'place.short' : 'place.flat', words), aria: t('place.flat.aria', words) };
  }
  const name = t(f.room === 'escalera' ? 'room.escalera' : `stop.${stop}`);
  if (f.level) return { room: name, place: t(`level.${f.level}`), aria: t(`level.inline.${f.level}`) };   // aria goes mid-sentence: "Estás en Vestíbulo, nivel 2."
  const ends = (key) => { const [lower, upper] = f.between.map((l) => t(`level.${key}.${l}`)); return { lower, upper }; };
  return { room: name, place: t('place.between', ends('code')), aria: t('place.between.aria', ends('inline')), ends: ends('inline') };
}
