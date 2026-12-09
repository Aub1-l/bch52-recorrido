// The interface of the building: the plans and places sheet, the arrows in the shared areas, jumps with the travel card, Back, the address,
// the lift panel, and the messages where the tour ends or is loading (UI-SPEC-BUILDING 2.4 to 2.7, 3, 5.3 and 6). ui.js makes one when
// manifest.json lists areas, and lends it what is already there (`ui`). The rules it uses are tested in node; this file is the page.
import { atOf, nearestStop, spaceOf } from './address.js';
import { isStairs } from './floors.js';
import { makeJournal } from './journal.js';
import { flatLabels, inside, ORDER, planLevel, planSvg } from './levels.js';
import { makeOnce } from './limits.js';
import { placeText } from './places.js';
import { makeTravel } from './travel.js';

const $ = (id) => document.getElementById(id);
const NAMES = { core: 'stop.vestibulo', parking: 'level.e' };   // what "Cargando: {room}" calls an area

// ui: { V, t, esc, common, flat, store, stopName, current(), setCurrent(stop), room() -> the flat's room on the plan, started(), render(), open() -> open panels, openIt, closeIt,
//       message(text, options), hideMessage(), url(), getJson }
export function makePlaces(ui) {
  const { V, t, esc, common } = ui, floor = (id) => V.network().floors.get(id);
  const spaceHere = () => floor(V.pose.floor).space, levelOf = (s) => (s.area ? s.level : floor(spaceOf(s)).level);
  const once = makeOnce();
  let picked = null;   // the flat marked on the plan (3.2): tapped there, or the visitor's own
  let opening = false;  // the travel card is crossing a door: its wait says so
  let named = false;    // the card showed where the visitor goes: then the place pill doesn't say it again
  let levels = null, level = null, chosen = null, walked = 0, drawn = '', target = null, waiting = '', told = '', hushed = -Infinity, liftFloor = null, journal = null, quiet = false, liftShown = false;

  // --- which stop, which level ---------------------------------------------------------------
  const where = (s) => ({ x: s.pos[0], y: s.pos[1], z: V.altitude({ floor: s.floor, x: s.pos[0], y: s.pos[1] }) });
  const list = () => (ui.current()?.area ? common : ui.flat);   // the arrows never cross from the shared areas into a flat, or back
  const label = (s) => (s.name === 'vestibulo' ? t('room.atLevel', { room: ui.stopName(s), level: t(`level.inline.${s.level}`) }) : ui.stopName(s));   // all four halls share a name; read mid-sentence ("Siguiente: Vestíbulo, nivel 2")
  function tick() {
    if (!V.built()) return;
    const f = floor(V.pose.floor);
    if (f.space === 'comun' && !target) {
      const s = nearestStop(common, { floor: f.id, x: V.pose.x, y: V.pose.y, z: V.altitude() }, where, isStairs(f));
      if (s && s !== ui.current()) ui.setCurrent(s);
    }
    const now = planLevel(V.network(), { floor: f.id, z: V.altitude() }, level);
    if (now !== level || V.state.walked - walked > 1) { if (now !== level || chosen) chosen = null; level = now; walked = V.state.walked; }
    if (ui.open().includes($('lift')) && (f.id !== liftFloor || V.liftState()?.to === 0)) ui.closeIt($('lift'));   // another level, or walked away: its doors shut
    draw();
    if (!ui.started()) return;
    journal.save();
    if (!target) { const url = ui.url(); if (url !== tick.url) { tick.url = url; journal.address(); } }
    loading();
    hallNudge(f);
  }

  // --- plans ---------------------------------------------------------------------------------
  const shown = () => (levels && chosen && levels.levels[chosen] ? chosen : level);
  const offered = () => ORDER.filter((l) => levels?.levels[l]);
  function draw() {
    if (!levels || !level) return;
    const flat = spaceHere() === 'comun' ? null : spaceHere(), view = shown(), key = [level, view, V.pose.floor, flat, picked, document.documentElement.lang].join();
    if (key === drawn) return;
    drawn = key;
    const svg = (l, mark = null) => planSvg(levels, l, { here: l === level, flat, floor: V.pose.floor, room: ui.room(), picked: mark });
    // In the sheet a flat's number or a tap on the flat goes there (Aubin, 2 Dec). On the wide mini-map ui.js reads the click by its place on the
    // plan (flatAt), so its numbers let clicks through. On the visitor's level, data-x/y let ui.js hide a number the marker passes under.
    const full = (l, go) => `<div class="planbox">${svg(l, picked)}${flatLabels(levels, l).map((f) => `<b${go && f.id !== flat && ui.flatStops(f.id).length ? ` data-goflat="${f.id}"` : ''} ${l === level ? ` data-x="${f.x.toFixed(2)}" data-y="${f.y.toFixed(2)}"` : ''} style="left:${(f.left * 100).toFixed(1)}%;top:${(f.top * 100).toFixed(1)}%">${f.id}</b>`).join('')}</div>`;
    $('chip').innerHTML = svg(level);
    $('mapplan').innerHTML = full(view, false);
    $('roomsPlan').innerHTML = full(view, true);
    $('planName').textContent = t(`level.${view}`);
    for (const b of document.querySelectorAll('[data-level]')) {
      const l = b.dataset.level, on = l === view;
      b.setAttribute('aria-checked', on); b.tabIndex = on ? 0 : -1;
      b.setAttribute('aria-label', l === level ? t('level.here', { level: t(`level.${l}`) }) : t(`level.${l}`));
      b.classList.toggle('here', l === level);
      b.textContent = t(`level.code.${l}`);
    }
    ui.render();
  }
  function setUp() {   // the plan and the level switchers, once levels.json is here
    const option = (l) => `<button role="radio" data-level="${l}"></button>`;
    $('map').removeAttribute('role'); $('map').removeAttribute('tabindex');
    $('map').innerHTML = `<div class="levels" role="radiogroup" data-aria="level.label">${[...offered()].reverse().map(option).join('')}</div><div id="mapplan" role="button" tabindex="0"></div>`;
    $('levelSwitch').innerHTML = offered().map(option).join('');
    for (const el of [$('map').firstElementChild, $('levelSwitch')]) el.setAttribute('aria-label', t('level.label'));
    $('levelSwitch').hidden = $('planName').hidden = offered().length < 2;
    document.documentElement.classList.add('building');
  }
  const choose = (l) => { chosen = l === level ? null : l; walked = V.state.walked; drawn = ''; draw(); };

  // --- the places sheet: the stops of the level shown, the current space first ----------------
  function rows(row) {
    const view = shown(), here = ui.current(), groups = new Map();
    const flats = [...new Set(['201', ...[...V.network().floors.values()].filter((f) => f.space !== 'comun').map((f) => f.space)])].flatMap((id) => (ui.flatStops?.(id) ?? (id === '201' ? ui.flat : [])));
    for (const s of [...flats, ...common]) if (levelOf(s) === view) (groups.get(spaceOf(s)) ?? groups.set(spaceOf(s), []).get(spaceOf(s))).push(s);
    const first = spaceOf(here), order = [...groups.keys()].sort((a, b) => (b === first) - (a === first) || (a === 'comun') - (b === 'comun'));
    return order.map((space) => {
      const stops = groups.get(space), n = space === first ? list().indexOf(here) + 1 : 0;
      return `<h3 class="sec" id="sec-${space}">${esc(space === 'comun' ? t('common.title') : t('place.flat.only', { flat: space }))}${n ? `<span>${esc(t('stepper.count', { n, total: list().length }))}</span>` : ''}</h3>${stops.map(row).join('').replace('class="rrow cur"', 'class="rrow cur" aria-current="location"')}`;
    }).join('');
  }

  // --- jumps (3.4) ---------------------------------------------------------------------------
  const card = {
    open({ name, line, shift }, zone = false) {
      const el = $('travel');
      el.classList.toggle('zone', zone);
      named = false;
      el.querySelector('h2').textContent = name; el.querySelector('p').textContent = line;
      el.dataset.shift = shift; el.classList.remove('text'); el.hidden = false;
      void el.offsetWidth;
      el.classList.add('on');
      V.state.covered = true;
    },
    text() { $('travel').classList.add('text'); named = true; },
    ask(kind, stay = false) {
      const el = $('travel'), say = el.querySelector('span');
      el.classList.toggle('asks', !!kind);
      say.textContent = kind ? t(kind === 'failed' ? 'load.failed' : opening ? 'door.opening' : 'load.space', { room: el.querySelector('h2').textContent }) : '';   // a door: "Abriendo la puerta"
      $('travelRetry').hidden = kind !== 'failed';
      $('travelCancel').hidden = stay;   // nothing drawn behind the card: Retry only
      if (kind) (kind === 'failed' ? $('travelRetry') : $('travelCancel')).focus();
    },
    close() {
      const el = $('travel');
      el.classList.remove('on', 'asks');
      V.state.covered = false;
      setTimeout(() => { if (!el.classList.contains('on')) el.hidden = true; }, 240);
    },
  };
  const travel = makeTravel(card);
  function words(p, s) {
    const f = floor(p.floor), flat = f.space !== 'comun', text = placeText(f, t, { stop: s?.name ?? s?.id ?? f.room });
    const up = V.altitude(p) - V.altitude();
    return { name: flat ? t('place.flat.only', { flat: f.space }) : text.room, line: flat ? t(`level.${f.level}`) : text.place, shift: Math.abs(up) < 0.5 ? '' : up > 0 ? 'up' : 'down' };
  }
  const isFar = (p) => { const a = floor(p.floor), b = floor(V.pose.floor); return a.area !== b.area || a.space !== b.space || (a.space === 'comun' && planLevel(V.network(), { floor: a.id, z: V.altitude(p) }, null) !== level); };
  const loaded = (id) => V.status(id) === 'ready';
  // Every jump, Back, link and door button goes here. Another zone is entered behind the black (building.js enter(): the one left is taken out).
  async function trip(p, s, { panel = false, done, door = false, stay = false, landed } = {}) {   // landed: behind the black, once there
    const id = V.zoneOf(p.floor), room = s?.sid ? s.room : null;   // a stop in another flat needs its own room too, not only the flat's first
    const ready = () => V.current() === id && loaded(id) && (!room || V.state.rooms.has(room));
    const load = () => (V.current() === id && loaded(id) ? Promise.resolve(true) : V.enter(id)).then((ok) => ok && (!room || V.loadRoom(room).then(() => true, () => false)));
    opening = door;
    const ended = await travel.go({ words: words(p, s), ready, load, stay, zone: door || V.current() !== id, arrive: () => { quiet = named; V.place(p); if (s) ui.setCurrent(s); landed?.(); } });
    if (ended !== 'arrived') return ended;
    target = null;
    tick(); ui.render();
    quiet = false;
    if (panel || $('travel').contains(document.activeElement)) $('room').focus({ preventScroll: true });   // 6.3
    done?.();
    return ended;
  }
  // A zone's door button (building.js ways): across, with Back to return. Cancel goes back to where the visitor was, in the zone they left.
  function cross(p) {
    target = {};
    for (const el of [...ui.open()].reverse()) ui.closeIt(el);
    const panel = journal.jump();
    trip(p, null, { panel, door: true }).then((ended) => { target = null; if (ended === 'cancelled') journal.back(); });
  }
  // To another flat (3.2): the same stop there, or its entrance when it has none or the visitor is in a common area. The current flat only
  // closes the sheet.
  function goFlat(id) {
    const f = floor(V.pose.floor), here = ui.current(), list = ui.flatStops(id);
    if (f.space === id) { ui.closeIt($('rooms')); return; }
    const sid = f.space !== 'comun' ? here?.sid ?? here?.id : null, own = (o) => o.sid ?? o.id;
    const s = (sid && list.find((o) => own(o) === sid)) ?? list.find((o) => own(o) === 'entrada') ?? list[0];
    if (s) jump(s);
  }
  // To a stop: as always within a flat or on one level of the shared areas, else with the travel card. lift: a ride's own arrival, { at, landed }.
  function jump(s, photo = false, lift = null) {
    const p = { floor: s.floor ?? '201', x: s.pos[0], y: s.pos[1], yaw: s.yaw, pitch: s.pitch ?? 0, ...lift?.at };
    if (!V.built() || (!isFar(p) && loaded(V.areaOf(p.floor)) && !target)) { V.goToStop(s, photo); return; }
    const from = ui.current();
    target = s;
    for (const el of [...ui.open()].reverse()) ui.closeIt(el);
    const panel = journal.jump();
    return trip(p, s, { panel, done: () => photo && V.goToStop(s, true), landed: lift?.landed }).then((ended) => { if (ended === 'cancelled') { target = null; ui.setCurrent(from); journal.back(); } return ended; });
  }
  // A level of the lift (Aubin, 7 Dec 2026): its doors stay open behind the black; the new level's are open on arrival, and slide shut.
  // It ends where core.json's `lifts` says (V.liftArrival), else at the hall's stop as before.
  function ride(s) {
    const going = jump(s, false, { at: V.liftArrival(s.floor), landed: () => V.liftArrived(s.floor) });
    if (going) going.then((ended) => { if (ended !== 'arrived') V.liftShut(); });
    else ui.closeIt($('lift'));
  }
  function goBack(p) {   // Back or Forward to a place
    travel.stop();
    target = null;
    if (!floor(p.floor)) return;
    const near = () => (V.walkable(p.x, p.y, p.floor) ? p : { ...p, ...V.standing(p) });   // blocked now: the nearest free spot on the same floor
    if (!isFar(p) && loaded(V.areaOf(p.floor))) { const q = near(); V.glideTo({ floor: q.floor, x: q.x, y: q.y, yaw: q.yaw, pitch: q.pitch }); return; }
    target = {};
    trip(p, null, { stay: !loaded(V.current()), done: () => { const q = near(); if (q !== p) V.place(q); } }).then((ended) => { if (ended === 'cancelled') { target = null; journal.address(); } });
  }

  // --- the lift panel (2.7) ------------------------------------------------------------------
  function openLift() {
    const stops = V.lifts().map((l) => ({ ...l, stop: common.find((s) => s.floor === l.floor) })).filter((l) => l.stop).sort((a, b) => ORDER.indexOf(b.level) - ORDER.indexOf(a.level));
    liftFloor = V.pose.floor;
    $('liftRows').innerHTML = stops.map((l) => {
      const flats = [...V.network().floors.values()].filter((f) => f.space !== 'comun' && f.level === l.level).map((f) => f.space), here = l.floor === liftFloor;
      return `<button class="rrow lrow${here ? ' cur' : ''}" data-lift="${l.stop.id}"${here ? ' aria-current="location"' : ''}><kbd>${esc(t(`level.code.${l.level}`))}</kbd><span>${esc(t(`level.${l.level}`))}
        <small>${esc(flats.length === 2 ? t('level.flats', { a: flats[0], b: flats[1] }) : flats.length ? t('level.flat', { a: flats[0] }) : '')}</small></span>${here ? `<small>${esc(t('rooms.here'))}</small>` : ''}</button>`;
    }).join('');
    ui.openIt($('lift'));
  }

  // --- loading and limits --------------------------------------------------------------------
  // An open doorway to an area that isn't there yet: its name, until it comes. If it failed, a button to try again (5.3).
  function loading() {
    const w = V.waitingFor(), status = w && V.status(w.id), key = w ? `${w.id} ${status}` : '';
    if (!w) told = '';
    if (w && status === 'failed') { if (told !== w.id) { told = w.id; failed(w.id); } return; }   // once for each visit
    if (w && !w.door && status !== 'ready') { if (!ui.open().length && !ui.busy()) { waiting = key;   /* again after a panel or another message */ ui.message(t('load.space', { room: t(NAMES[w.id]) }), { act: null, ms: Infinity, busy: true }); } return; }
    if (waiting && !w) { waiting = ''; ui.hideMessage(); }
  }
  function failed(id, now = performance.now()) {
    if (ui.open().length || now - hushed < 10000) return;
    hushed = now; waiting = '';
    ui.message(t('load.failed', { room: t(NAMES[id]) }), { act: () => { hushed = -Infinity; V.load(id); } });
  }
  const limit = (l) => { if (l && !ui.open().length && once(l, performance.now())) { waiting = ''; ui.message(t(l.message), { act: null, ms: 2500 }); } };
  function hallNudge(f) {   // once, in the first hall (2.6)
    if (f.room !== 'vestibulo' || f.space !== 'comun' || ui.store.get('hallSeen') || ui.open().length || ui.busy() || travel.asking) return;
    ui.store.set('hallSeen', '1');
    ui.message(t(V.lifts().some((l) => l.floor === f.id) ? 'nudge.hall' : 'nudge.hall.stairs'), { act: null, ms: 4000 });
  }
  V.state.onLift = () => V.liftOpen(openLift);   // the doors open first (building.js); without `lifts` in core.json, the list at once
  V.state.onCross = cross;
  V.state.onEdge = (hit) => { if (hit) limit(V.edgeAt(hit.point.x, -hit.point.z)); };
  V.state.onLimit = limit;
  V.state.onArea = (id, what, waited) => {
    if (what === 'failed' && waited && ui.started() && !travel.asking && !V.state.covered) failed(id);
    if (what === 'ready') { if (waiting.startsWith(id)) { waiting = ''; ui.hideMessage(); } ui.render(); }
  };

  // --- events --------------------------------------------------------------------------------
  document.addEventListener('click', (e) => {
    const on = (sel) => e.target.closest?.(sel);
    let b;
    if ((b = on('[data-level]'))) choose(b.dataset.level);
    else if ((b = on('[data-goflat]'))) goFlat(b.dataset.goflat);
    else if ((b = on('#roomsPlan [data-flat]'))) {   // a flat on the sheet's plan: there, with the zone fade (Aubin, 2 Dec); the visitor's own is marked (3.2)
      const id = b.dataset.flat;
      if (id !== spaceHere() && ui.flatStops(id).length) goFlat(id);
      else { picked = id; drawn = ''; draw(); document.getElementById(`sec-${picked}`)?.scrollIntoView({ block: 'start' }); }
    } else if ((b = on('#roomsPlan [data-floor]'))) {   // a hall, the stairs or the car park on it: its stop, if that floor has one
      const s = common.find((o) => o.floor === b.dataset.floor);
      if (s && s.floor !== V.pose.floor) jump(s);
    }
    else if ((b = on('[data-lift]'))) { const s = common.find((o) => o.id === b.dataset.lift); if (s.floor !== V.pose.floor) ride(s); else ui.closeIt($('lift')); }   // ride() closes it
  });
  $('levb').addEventListener('click', () => ui.openIt($('rooms')));
  $('travelCancel').addEventListener('click', () => travel.press('cancel'));
  $('travelRetry').addEventListener('click', () => travel.press('retry'));
  $('travel').addEventListener('keydown', (e) => {   // focus stays with the card's buttons
    if (e.key !== 'Tab' || !travel.asking) return;
    const list = [$('travelRetry'), $('travelCancel')].filter((b) => !b.hidden);
    e.preventDefault(); list[(list.indexOf(document.activeElement) + 1) % list.length].focus();
  });
  addEventListener('popstate', (e) => journal?.moved(e.state));

  return {
    tick, rows, jump, choose, label, list, limit, goFlat,
    get quiet() { return quiet; },
    mapName() {   // what a screen reader calls the mini-map
      if (!level) return null;
      const { room, place } = placeText(floor(V.where().id), t, { room: ui.stopName(ui.current()), stop: ui.current().name ?? ui.current().id }), view = shown();
      return t(view === level ? 'map.aria.level' : 'map.aria.other', { level: t(`level.inline.${view}`), room, place });
    },
    get flip() { return levels ? levels.view[1] + levels.view[3] : null; },   // the plan's top edge, in metres
    at: () => { const s = target?.id ? target : ui.current(); return s && atOf(s); },
    async load() { levels = await ui.getJson('levels.json').catch(() => null); if (levels) { setUp(); level ??= planLevel(V.network(), { floor: V.pose.floor, z: V.altitude() }, null); draw(); } },
    began(words) {   // the start button: a tour that starts elsewhere shows the travel card instead of the crossfade (6.1)
      journal = makeJournal({ history, where: () => ({ floor: V.pose.floor, x: V.pose.x, y: V.pose.y, yaw: V.pose.yaw, pitch: V.pose.pitch }), url: ui.url, go: goBack,
        panels: () => ui.open().length, close: () => ui.closeIt(ui.open().at(-1)),
        store: { get: () => ui.keep.get(), set: (v) => ui.keep.set(v) } });
      if (words) travel.go({ words: wordsHere(), ready: () => true, load: async () => true, arrive() {} });
      ui.render();
    },
    panel: () => {
      const lift = ui.open().includes($('lift'));
      if (liftShown && !lift && !target) V.liftShut();   // the list closed without a level (a ride sets target first): the doors shut
      liftShown = lift;
      document.documentElement.classList.toggle('lift-open', lift); journal?.sync();
    },
    reopened: () => { chosen = null; picked = null; drawn = ''; draw(); },
    flatAt(x, y) {   // the flat on the shown level's plan at a point in metres: its outline or one of its rooms
      const d = levels?.levels[shown()];
      return Object.entries(d?.flats ?? {}).find(([, f]) => (f.outline.length && inside(f.outline, x, y)) || f.rooms.some((r) => inside(r.polygon, x, y)))?.[0] ?? null;
    },
    stopAt(id, x, y) {   // that flat's stop nearest the point, in the room it falls in if that room has one
      const r = levels?.levels[shown()]?.flats[id]?.rooms.find((q) => inside(q.polygon, x, y)), d = (s) => Math.hypot(s.pos[0] - x, s.pos[1] - y);
      const near = (l) => l.reduce((a, s) => (!a || d(s) < d(a) ? s : a), null), list = ui.flatStops(id);
      return near(list.filter((s) => r && s.plan === r.id)) ?? near(list);
    },
    levelKey() { ui.openIt($('rooms')); document.querySelector('#levelSwitch [aria-checked="true"]')?.focus(); },
    escape() { if (!travel.asking) return false; travel.press('cancel'); return true; },
    address: () => (journal ? journal.address() : history.replaceState(history.state, '', ui.url())),
    mapStop: (id, x, y) => (id === 'ramp' ? common.filter((s) => s.floor === 'parking') : common.filter((s) => s.floor === id)).sort((a, b) => Math.hypot(a.pos[0] - x, a.pos[1] - y) - Math.hypot(b.pos[0] - x, b.pos[1] - y))[0],
  };
  function wordsHere() { return { ...words(V.pose, ui.current()), shift: '' }; }
}
