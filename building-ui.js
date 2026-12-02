// The place name and its pill, and the labels of doors and flights (UI-SPEC-BUILDING 2.5 and 2.6). ui.js calls these and passes in its
// own `t` and `say`; the 3D side is building.js.
import { placeKey, placeText } from './places.js';

const $ = (id) => document.getElementById(id);
const set = (el, text) => { if (el.textContent !== text) el.textContent = text; };
const ARROW = { true: 'M12 19V5M6 11l6-6 6 6', false: 'M12 5v14M6 13l6 6 6-6' };
let key = null, level = null, listed = [], saying = 0, showing = 0;

// `f`: the floor whose place shows (viewer.js where()); `room`: the name of the room in a flat. True when the visitor has just moved
// to another place.
export function showPlace(f, room, { t, say, short, started, stop, pill = true }) {   // pill: not after a travel card, which has just named the place
  const p = placeText(f, t, { short, room, stop }), common = f.space === 'comun', stairs = f.room === 'escalera';
  const words = t(stairs ? 'live.stairs' : 'live.place', stairs ? p.ends : { room: p.room, place: p.aria });
  set($('roomName'), p.room);
  set($('roomCount'), p.place);
  $('room').setAttribute('aria-label', stairs ? `${words} ${t('stepper.all')}` : t('place.open', { room: p.room, place: p.aria }));
  if (common && document.activeElement?.matches('#price, #finb')) $('room').focus();
  document.documentElement.classList.toggle('common', common);   // no price and no finishes in the shared areas
  const now = placeKey(f), at = f.level ? `${f.space} ${f.level}` : level, changed = key !== null && now !== key, crossed = level !== null && at !== level;
  key = now; level = at;
  if (!changed || !started) return changed;
  clearTimeout(saying);
  saying = setTimeout(say, 500, words);   // said once the place has settled
  if (crossed && pill) {
    set($('place'), common ? p.place : placeText(f, t).place);
    $('place').classList.add('on');
    clearTimeout(showing);
    showing = setTimeout(() => $('place').classList.remove('on'), 1600);
  }
  return true;
}

// The labels follow their spot on screen, like those of the stops. They take no pointer, so a drag across one turns the view.
export function drawWays(V, t, on) {
  const box = $('ways'), list = on ? V.state.ways : [], names = list.map((w) => `${w.up} ${w.busy ?? ''} ${t(w.key, w.vars)}`);
  if (names.join('|') !== box.dataset.names) {
    box.dataset.names = names.join('|');
    box.replaceChildren(...list.map((w) => {
      const b = document.createElement('button'), s = document.createElement('span');
      b.tabIndex = -1;
      if (w.busy) b.setAttribute('aria-busy', 'true');
      if (w.up !== undefined) s.innerHTML = `<svg class="ic s14" viewBox="0 0 24 24" aria-hidden="true"><path d="${ARROW[w.up]}"/></svg>`;
      s.append(t(w.key, w.vars));
      b.append(s);
      return b;
    }));
  }
  listed = list;
  list.forEach((w, i) => {
    const b = box.children[i], p = V.screen(w.x, w.y, w.z);
    b.hidden = !p;
    if (p) b.style.transform = `translate3d(${p.x}px, ${p.y}px, 0)`;
  });
}
export function tapWay(V, x, y) {
  const i = [...$('ways').children].findIndex((el) => { const r = el.getBoundingClientRect(); return !el.hidden && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom; });
  if (!listed[i]) return false;
  V.takeWay(listed[i]);
  return true;
}
