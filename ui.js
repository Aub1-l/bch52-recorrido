// BCH52 tour, the interface (UI-SPEC.md). Text comes from strings.js, prices and finishes from options.json,
// the 3D side from viewer.js, which is fetched together with the data files, behind the first screen.
// Section numbers in the comments are those of UI-SPEC.md.
import { STRINGS } from './strings.js';
import { BUILDING, CHANGED, MANY } from './strings-building.js';
import { atOf, startAt } from './address.js';
import { checkView, CLIP, embedInsets, language, notifier, parseView, siteCovers } from './embed.js';
import { drawWays, showPlace, tapWay } from './building-ui.js';
import { textWidth } from './labels.js';
import { stopOn } from './places.js';
import { makePlaces } from './places-ui.js';
import { inPolygon } from './walk.js';

Object.assign(STRINGS, BUILDING);
const $ = (id) => document.getElementById(id);
const all = (sel, el = document) => [...el.querySelectorAll(sel)];
const root = document.documentElement;
const coarse = matchMedia('(pointer: coarse)');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const mode = () => ['portrait', 'wide', 'compact'].find((m) => root.classList.contains(m));
const store = {  // section 9: the viewer works the same when storage throws
  get(k) { try { return localStorage.getItem(`bch52.${k}`); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(`bch52.${k}`, v); } catch { /* private mode */ } },
};
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const query = new URLSearchParams(location.search);
const hash = new URLSearchParams(location.hash.slice(1));
const STEPPER_PHOTO = true;  // UI-SPEC-BUILDING OPEN 8, not decided by Aubin: do the stepper arrows open a stop's photo too? (the Designer's recommendation)
const bare = query.has('bare');  // scene only, no first screen and no interface: for critic screenshots
const embed = !bare && hash.get('embed') === '1', tell = embed ? notifier() : null;  // inside the LMB website (embed.js): without it nothing changes
root.classList.toggle('embed', embed);  // index.html marks it before the first paint, by the same test
function clearOfSite() { for (const [k, v] of Object.entries(embedInsets(innerWidth))) root.style.setProperty?.(`--embed-${k}`, `${v}px`); }  // for ui.css .embed
if (embed) { clearOfSite(); addEventListener('resize', clearOfSite); }
let told = false, opened = null, booted = false;  // the first frame after the start was reported; the stop it opened at; boot() ran once

const speech = language(hash.get('lang'), embed, store);  // embed.js: inside the website the kept language is neither read nor written
let lang = speech.lang;
let controls = store.get('controls') === 'alt' ? 'alt' : 'default';
let V, manifest, options, stops, plan;  // viewer.js and the four data files
let eye = 1.6, EXTRA = {};  // from stops.json: eye height, and the plan rooms that have no stop of their own
let current = null, currentRoom = null, started = false, busy = null, failure = null, nudge = null;
let startState = { key: 'start.preparing' };
let firstBytes = null, photoStop = null;  // what has to load before the start, and the stop of a link with foto=1
let common = [], places = null, elsewhere = false;
let others = [], startFlat = '201', shownFlat = '201';  // the other flats of the tour (UI-SPEC-BUILDING 3.6), the zone the visit starts in, and the flat the panels show
const flatStops = new Map(), flatPlans = new Map();  // flat -> its stops, its plan  // with the building: the stops of the shared areas, places-ui.js, and whether this visit starts away from 201's entrance
const sidOf = (s) => s?.sid ?? s?.id;  // a stop's id in its own stops.json
const extraOf = () => (shownFlat === '201' ? EXTRA : others.find((f) => f.id === shownFlat)?.extra ?? {});
const everyStop = () => [...(flatStops.size ? [...flatStops.values()].flat() : stops), ...common];
// The other flats of manifest.json `flats`, each from its own folder: its manifest, stops and plan. A flat whose files don't arrive is not in the
// tour, and its front door stays shut. Its stops get ids of their own ("302.rec1"); `sid` is the id in its stops.json, `name` its name.
async function flatsOf() {
  const list = await Promise.all(manifest.flats.filter((f) => f.id !== '201' && typeof f.path === 'string').map(async (f) => {
    try {
      const [own, data, flatPlan] = await Promise.all(['manifest.json', 'stops.json', 'plan.json'].map((n) => getJson(f.path + n)));
      const key = (room) => V.keyOf(f.id, room), list = data.stops.map((s) => ({ ...s, id: `${f.id}.${s.id}`, sid: s.id, name: s.name ?? s.id, space: f.id, floor: f.id, room: key(s.room) }));
      const first = list.find((s) => own.rooms.some((r) => key(r.id) === s.room)), far = (id) => Math.min(...list.filter((s) => s.room === key(id)).map((s) => Math.hypot(s.pos[0] - first.pos[0], s.pos[1] - first.pos[1])));
      const rooms = own.rooms.map((r) => r.id).sort((a, b) => far(a) - far(b));
      return { ...f, manifest: own, stops: list, extra: data.extra ?? {}, plan: flatPlan, rooms, first: rooms[0], bytes: own.rooms.find((r) => r.id === rooms[0]).bytes };
    } catch (err) { console.warn(`flat ${f.id} is not in the tour: ${err.message}`); return null; }
  }));
  return list.filter(Boolean);
}
// The stops and plan of the flat the visitor is in (UI-SPEC-BUILDING 3.2).
function showFlat(id) {
  if (!flatStops.has(id) || id === shownFlat) return;
  shownFlat = id; stops = flatStops.get(id); plan = flatPlans.get(id); currentRoom = null;
  if (!places) for (const m of all('#chip, #map, #roomsPlan')) m.innerHTML = planSvg();
  render();
}
const jump = (s, photo) => (places ? places.jump(s, photo) : V.goToStop(s, photo));
const choice = {};   // group id -> option id, non-base choices only
let review = null;   // private review copy only (manifest.review, SCENE-CONTRACT 11): groups of shades to compare, without prices
const shade = {};    // their picks. Kept out of `choice` and `options`, which the total, the selection card, the address and "remove upgrades" read
let furnished = hash.get('furnished') !== '0';  // the flat with or without its loose furniture (sold unfurnished); no price, not in the total
const failed = {};   // group id -> true after a finish failed to load
const invited = new Set();
const open = [];     // sheets and cards that are open, oldest first: Esc closes the last one
const [rooms, finishes, help, spec, hint, lost] = ['rooms', 'finishes', 'help', 'spec', 'hint', 'lost'].map($);

// --- text and money -------------------------------------------------------------------------
// a missing string shows the tail of its key (the stop id for `stop.<id>`) instead of throwing
const t = (key, vars = {}) => (STRINGS[key]?.[lang === 'es' ? 0 : 1] ?? key.split('.').pop()).replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? flatVar(k));
const flatVar = (k) => (k === 'flat' ? shownFlat : k === 'level' && V?.network?.()?.floors.get(shownFlat) ? t(`level.inline.${V.network().floors.get(shownFlat).level}`) : undefined);  // {level} sits mid-sentence: "departamento 201, nivel 2" (code review 17)
const L = (names) => names[lang];
// the 'example' wording stays while any option is flagged `example: true` in options.json; with real prices the `.real` strings take over
const hasExample = () => !options || !!options.flats?.[shownFlat]?.example || options.groups.some((g) => g.options.some((o) => o.example));
const basePrice = () => (options.flats ? options.flats[shownFlat]?.basePrice : options.basePrice);  // options.json `flats`: each flat's own, never 201's (4.3)
const tx = (key, vars) => t(!hasExample() && STRINGS[`${key}.real`] ? `${key}.real` : key, vars);
const digits = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const money = (n) => `$${digits.format(n)} MXN`;  // section 6: the same in both languages
const toCompare = (g) => !!review?.groups.includes(g);
const everyGroup = () => [...(review?.groups ?? []), ...options.groups];
const picked = (g) => g.options.find((o) => o.id === (toCompare(g) ? shade : choice)[g.id]) ?? g.options.find((o) => o.base);
const total = () => basePrice() + options.groups.reduce((n, g) => n + picked(g).price, 0);
const say = (text) => { $('live').textContent = text; };
const avail = (s) => (s.area ? true : !!V?.state.rooms.has(s.room));  // a jump to a shared area loads it
const stopName = (s) => t(`stop.${s.name ?? s.id}`);

function address() {
  const c = options.groups.filter((g) => choice[g.id]).map((g) => `${g.id}:${choice[g.id]}`).join(',');
  const at = places?.at();
  return `#lang=${lang}${at ? `&at=${at}${V.photoShown()?.state === 'photo' ? '&foto=1' : ''}` : ''}${c ? `&c=${c}` : ''}${furnished ? '' : '&furnished=0'}${embed ? '&embed=1' : ''}`;
}
function saveHash() {
  if (!options) return;  // the choices in the address have not been read yet
  if (places) places.address(); else history.replaceState(null, '', address());
}

function setLang(l) {
  lang = l; root.lang = l; speech.keep(l);
  document.title = t('doc.title');
  for (const el of all('[data-aria]')) el.setAttribute('aria-label', t(el.dataset.aria));
  for (const el of all('[data-title]')) el.title = t(el.dataset.title);
  for (const b of all('[data-lang]')) { b.setAttribute('aria-checked', b.dataset.lang === l); b.tabIndex = b.dataset.lang === l ? 0 : -1; }
  saveHash();
  render();
}

// --- first screen (3.5) ---------------------------------------------------------------------
function renderStart() {
  const b = $('start'), ready = startState.key === 'start.button';
  $('startText').textContent = t(startState.key, startState);
  b.setAttribute('aria-disabled', !ready);
  b.querySelector('i').style.width = ready ? '0' : `${startState.pct ?? 0}%`;
  if (failure) {
    $('failure').querySelector('h2').textContent = t(`error.${failure}.title`);
    $('failure').querySelector('p').textContent = t(`error.${failure}.body`);
  }
}
function fail(kind, err) {
  console.error(err);
  if (embed) { $('first').hidden = false; tell('error', hash.get('at')); }
  failure = kind;
  $('intro').hidden = true; $('failure').hidden = false; $('retry').hidden = kind === 'webgl';
  renderStart();
}
function slowLine() {
  $('slow').textContent = t('start.slow', { mb: Math.max(1, Math.round((firstBytes ?? manifest.total_bytes) / 1e6)) });
  $('slow').hidden = false;
}

const getJson = async (path) => { const r = await fetch(path, { cache: 'no-cache' });  // prices must never be stale
  if (!r.ok) throw new Error(`${path}: ${r.status}`); return r.json(); };

// index.html names the code by its content, but the browser may keep index.html itself: when manifest.json knows a newer page, fetch
// it past the cache and start again, once for each new page (no storage: carry on, rather than risk a loop), and only if what came back
// is that page: during a release two servers can answer with different ones.
async function renew() {
  const page = document.querySelector('meta[name="page"]')?.content;
  if (!manifest.page || page === manifest.page) return false;
  try {
    if (sessionStorage.getItem('bch52.renewed') === manifest.page) return false;
    sessionStorage.setItem('bch52.renewed', manifest.page);
    const res = await fetch(location.href, { cache: 'reload' });
    if (!res.ok || !(await res.text()).includes(`name="page" content="${manifest.page}"`)) return false;
  } catch { return false; }
  location.reload();
  return true;
}

async function boot() {
  let stopData, first, room;
  if (embed && !booted) $('first').hidden = true;  // the site's clip covers the frame until the tour says it is ready; a Retry shows the loading state
  booted = true;
  try {
    // viewer.js is fetched together with the data, not after it
    [manifest, options, stopData, plan, V] = await Promise.all([...['manifest.json', 'options.json', 'stops.json', 'plan.json'].map(getJson), V ?? import('./viewer.js')]);
    if (await renew()) return;
    review = manifest.review ? await getJson(manifest.review).catch(() => null) : null;  // only tools/manifest.py --review writes it: nothing a visitor does can. Without its files, the normal tour
    if (review?.furnishedOnly) { furnished = true; $('furn').hidden = true; }
    options.groups = options.groups.filter((g) => !g.hidden);  // "hidden": true keeps a group in the file but out of the tour (no alternative built yet)
    stops = stopData.stops; eye = stopData.eye ?? eye; EXTRA = stopData.extra ?? {};
    if (manifest.flats && manifest.areas && !others.length) others = await flatsOf();
    if (others.length) { flatStops.set('201', stops); flatPlans.set('201', plan); for (const f of others) { flatStops.set(f.id, f.stops); flatPlans.set(f.id, f.plan); } }
    if (manifest.areas) common = (await getJson('places.json').catch(() => ({ stops: [] }))).stops.filter((s) => manifest.areas.some((a) => a.id === s.area));
    first = stops.find((s) => manifest.rooms.some((r) => r.id === s.room));
    room = manifest.rooms.find((r) => r.id === first?.room);
    if (!room) throw new Error('manifest.json lists no room that a stop in stops.json uses');
    for (const pair of (hash.get('c') ?? '').split(',')) {  // only ids that exist in options.json are taken
      const [gid, oid] = pair.split(':');
      const o = options.groups.find((g) => g.id === gid)?.options.find((x) => x.id === oid);
      if (o && !o.base) choice[gid] = oid;
    }
    const net = navigator.connection;
    if (net && (net.saveData || ['slow-2g', '2g', '3g'].includes(net.effectiveType))) slowLine();
  } catch (err) { return fail('load', err); }
  if (!V.state.onFrame) {
    try { V.init(manifest, { ...stopData, stops: everyStop() }); } catch (err) { return fail('webgl', err); }
    V.state.onFrame = onFrame;
    V.state.onStop = (s) => jump(s, true);
    V.state.widthOf = (o) => textWidth(o.key ? t(o.key, o.vars) : stopName(o)) + 24 + (o.up === undefined ? 0 : 20);
    V.state.onTap = (x, y) => {
      if (tapWay(V, x, y)) return true;
       // a tap on a room label goes to that stop; labels take no pointer themselves, so a drag across one turns the view
      const b = [...$('labels').children].find((el) => { const r = el.getBoundingClientRect(); return !el.hidden && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom; });
      if (b) jump(everyStop().find((s) => s.id === b.dataset.stop), true);
      return !!b;
    };
    V.state.onLost = () => { show(lost); layout(); if (!embed) $('reload').focus(); };  // inside the website the tour never takes focus (code review 17)
    V.state.controls = controls;
    if (embed) V.state.covers = (o) => siteCovers(o, innerWidth);  // the website's logo, menu and button lie there (embed.js)
    window.tour = V.pose;
    for (const m of all('#chip, #map, #roomsPlan')) m.innerHTML = planSvg();
    $('labels').innerHTML = everyStop().map((s) => `<button data-stop="${s.id}" tabindex="-1" hidden><span></span></button>`).join('');
  }
  let from = { stop: null, kept: null };  // a link to another place, or a reload somewhere else (UI-SPEC-BUILDING 6.1)
  if (manifest.areas) {
    await V.know(manifest.areas);
    if (others.length) V.setFlats(others);
    places ??= makePlaces({ V, t, esc, get flat() { return stops; }, flatStops: (id) => flatStops.get(id) ?? (id === '201' ? stops : []), common, store, stopName, getJson, render, openIt, closeIt, hideMessage, message: showMessage, url: address,
      current: () => current, setCurrent: (s) => { current = s; V.state.current = s.id; render(); }, room: () => currentRoom, started: () => started,
      open: () => open.filter((el) => el !== hint && el !== lost), busy: () => !!nudge || open.includes(hint) || $('message').classList.contains('on'),
      keep: { get() { try { return JSON.parse(sessionStorage.getItem('bch52.places')); } catch { return null; } }, set(v) { try { sessionStorage.setItem('bch52.places', JSON.stringify(v)); } catch { /* no storage */ } } } });
    let kept = null;
    try { kept = JSON.parse(sessionStorage.getItem('bch52.pose')); } catch { /* no storage */ }
    if (V.built()) Object.assign(STRINGS, CHANGED);
    if (V.built() && others.length) Object.assign(STRINGS, MANY);
    if (V.built() && !bare) from = startAt(hash.get('at'), embed ? null : kept, everyStop(), V.network().floors);
  }
  Object.assign(V.pose, { x: first.pos[0], y: first.pos[1], yaw: first.yaw, pitch: first.pitch });
  if (bare) for (const k of ['x', 'y', 'yaw', 'pitch']) if (query.has(k)) V.pose[k] = Number(query.get(k));  // camera for a screenshot
  for (const g of options.groups) {  // finishes carried in the address
    if (choice[g.id]) V.setOption(g, picked(g), false).catch(() => { delete choice[g.id]; saveHash(); render(); });
  }
  if (!furnished) V.setFurnished(false, false);  // nothing is loaded yet: every room then arrives in its unfurnished look
  let loaded = 0;
  try {
    const area = from.kept ? V.areaOf(from.kept.floor) : from.stop?.area ?? from.stop?.space ?? '201', own = manifest.rooms.find((r) => r.id === from.stop?.room);
    const todo = area !== '201' ? [manifest.areas.find((a) => a.id === area) ?? others.find((f) => f.id === area)] : own && own !== room ? [room, own] : [room];
    startFlat = area; V.startZone(area);  // one zone at a time (Aubin, 2 Dec 2026): 201 loads only when the visitor goes there
    if (others.some((f) => f.id === area)) showFlat(area);
    const all = todo.reduce((n, o) => n + o.bytes, 0);
    if (V.built()) { firstBytes = manifest.shell_bytes + all; if (!$('slow').hidden) slowLine(); }
    const count = (n) => { loaded += n; startState = { key: 'start.loading', pct: Math.min(100, Math.round(loaded / all * 100)) }; renderStart(); };
    for (const o of todo) if (area === '201') await V.loadRoom(o.id, count); else if (!(await V.load(o.id, count))) throw new Error(`${o.id} did not load`);
    if (from.stop) Object.assign(V.pose, { floor: from.stop.floor ?? '201', x: from.stop.pos[0], y: from.stop.pos[1], yaw: from.stop.yaw, pitch: from.stop.pitch ?? 0 });
    else if (area !== '201') Object.assign(V.pose, from.kept, V.walkable(from.kept.x, from.kept.y, from.kept.floor) ? null : V.standing(from.kept));
    if (from.stop?.sid && !V.state.rooms.has(from.stop.room)) await V.loadRoom(from.stop.room, count);  // a link to a room further in another flat
    elsewhere = !!from.stop && from.stop !== first;
    photoStop = hash.get('foto') === '1' ? from.stop : null;
  } catch (err) { return fail('load', err); }
  if (bare) for (const r of manifest.rooms) if (r !== room) await V.loadRoom(r.id).catch((err) => console.warn(err));  // a screenshot shows the whole flat
  if (bare) for (const a of manifest.areas ?? []) await V.load(a.id);
  if (bare && V.walkable(V.pose.x, V.pose.y, query.get('floor'))) V.pose.floor = query.get('floor');
  if (!V.walkable(V.pose.x, V.pose.y) && !query.has('free')) {  // a camera given in the address that is not on the floor of a loaded room (&free: leave it, for a still's viewpoint)
    console.warn('start position is not walkable: back to the first stop');
    V.pose.floor = '201';
    Object.assign(V.pose, { x: first.pos[0], y: first.pos[1], yaw: first.yaw, pitch: first.pitch });
  }
  // view= (embedded only): the first frame from the site clip's last camera, if it is near the at= stop and makes sense there (embed.js)
  const floorOf = from.stop?.floor ?? '201', view = embed && V.built() && checkView(parseView(hash.get('view')), from.stop, { stands: (x, y) => V.walkable(x, y, floorOf), floorAt: (x, y) => V.altitude({ floor: floorOf, x, y }) });
  if (view) { Object.assign(V.pose, { x: view.x, y: view.y, yaw: view.yaw, pitch: view.pitch }); V.holdView({ eye: view.eye, fov: view.fov, aspect: CLIP.aspect }); }
  opened = from.stop ?? first;
  startState = { key: 'start.button' };
  $('slow').hidden = true;
  tick(); render();
  window.tourReady = true;  // 05-critic-rounds/screenshot.mjs waits for this
  if (bare) { $('first').hidden = true; return; }
  // A reload keeps the visitor where they stood (this tab only; a new visit starts at the front door).
  let saved = null;
  try { saved = JSON.parse(sessionStorage.getItem('bch52.pose')); } catch { /* no storage: start at the door */ }
  if ((V.built() && !from.kept) || embed) saved = null;  // the address names another place: it wins (embedded: always)
  const back = () => { if (saved && !started && V.walkable(saved.x, saved.y, saved.floor ??= '201')) { Object.assign(V.pose, saved); saved = null; tick(); } };
  back();
  // The other rooms arrive behind the first screen, nearest to the front door first, so each is in place before a visitor can
  // walk to its door (Aubin, 30 Nov 2026: walking is the main way to tour).
  const far = (r) => Math.min(...stops.filter((s) => s.room === r.id).map((s) => Math.hypot(s.pos[0] - first.pos[0], s.pos[1] - first.pos[1])));
  (async () => {
    if (manifest.closets || others.some((f) => f.manifest.closets?.length)) V.showClosets({ t, say, render, hideMessage, message: showMessage, name: stopName,
      stopOf: (model, flat = '201') => everyStop().find((s) => s.id === (flat === '201' ? EXTRA[model] : `${flat}.${others.find((f) => f.id === flat)?.extra?.[model]}`)) }).catch((err) => console.warn(err));  // UI-SPEC-BUILDING 5.2
    places?.load();
    const gen = V.gen?.('201');
    for (const r of startFlat !== '201' ? [] : manifest.rooms.filter((x) => !V.state.rooms.has(x.id)).sort((a, b) => far(a) - far(b))) {
      if (V.gen && V.gen('201') !== gen) break;  // 201 was freed (a phone went to another flat): building.js loads it when the visitor comes back
      await V.areasLoading?.();  // an area the visitor is near comes before the rest of 201 (UI-SPEC-BUILDING 5.2)
      await V.loadRoom(r.id).catch(() => V.loadRoom(r.id)).then(() => { back(); render(); }, (err) => console.warn(err));  // one retry, then the stop stays "Próximamente"
    }
  })();
  if (embed) start();
  else if (mode() === 'wide') $('start').focus();
}

function start() {
  if (started || $('start').getAttribute('aria-disabled') === 'true') return;
  started = true;
  V.state.onPhoto = onPhoto;
  V.state.onZoom = (on) => $('zoomb').setAttribute('aria-pressed', on);
  V.showPhotos().then(() => { render(); if (photoStop && STEPPER_PHOTO && V.photoHere() === photoStop) V.goToStop(photoStop, true); }, (err) => console.warn(err));  // without them the tour stays in the live 3D
  $('first').classList.add('gone');
  if (embed) $('first').hidden = true;  // after a Retry: the ready frame shows the rooms, not the fading first screen
  setTimeout(() => { $('first').hidden = true; }, 600);
  $('ui').hidden = false;
  void $('ui').offsetWidth;
  $('ui').classList.add('in');
  layout();
  places?.began(elsewhere && !embed);
  setInterval(tick, 200);
  setTimeout(() => (embed || store.get('hintSeen') ? afterHint() : openIt(hint)), 240);
}

// --- where the camera is (4.4) --------------------------------------------------------------
function stopFor(roomId, x, y) {
  const c = stops.filter((s) => s.plan === roomId || sidOf(s) === extraOf()[roomId]);
  return c.sort((a, b) => Math.hypot(a.pos[0] - x, a.pos[1] - y) - Math.hypot(b.pos[0] - x, b.pos[1] - y))[0];
}
const roomAt = (x, y) => plan.rooms.find((r) => inPolygon(r.polygon, x, y));

function tick() {
  if (flatStops.has(V.pose.floor)) showFlat(V.pose.floor);
  const room = V.pose.floor === shownFlat ? roomAt(V.pose.x, V.pose.y) : null;  // in a doorway: keep the last value
  if (V.pose.floor !== shownFlat && currentRoom) { currentRoom = null; for (const el of all('svg.plan .cur')) el.classList.remove('cur'); }
  if (room) {
    const s = stopFor(room.id, V.pose.x, V.pose.y);
    if (s && (room.id !== currentRoom || s !== current)) {
      const moved = s !== current;
      currentRoom = room.id; current = s; V.state.current = s.id;
      for (const el of all('svg.plan .r')) el.classList.toggle('cur', el.dataset.room === room.id);
      if (moved) {
        render();
        if (started) say(t('live.room', { room: stopName(s) }));
        if (started) invite();
      }
    }
  }
  places?.tick();
  placeName();
  if (started) guide();
  if (started) $('photob').classList.toggle('on', !!V.photoHere());
  if (started) try { sessionStorage.setItem('bch52.pose', JSON.stringify({ floor: V.pose.floor, x: V.pose.x, y: V.pose.y, yaw: V.pose.yaw, pitch: V.pose.pitch })); } catch { /* no storage */ }
}

function placeName() {  // UI-SPEC-BUILDING 2.6: the place takes the line of "2 de 8"; without the building, nothing changes
  if (!current || !V.built()) return;
  const f = V.where(), here = f.space === 'comun' || !current.area ? current : [...stops].sort((a, b) => Math.hypot(a.pos[0] - V.pose.x, a.pos[1] - V.pose.y) - Math.hypot(b.pos[0] - V.pose.x, b.pos[1] - V.pose.y))[0];
  const s = stopOn(common, f, V.pose), stop = s ? s.name ?? s.id : undefined;
  if (showPlace(f, stopName(here), { t, say, short: mode() === 'portrait', started, stop, pill: !places.quiet }) && f.space === 'comun') for (const el of [finishes, spec]) if (open.includes(el)) closeIt(el);
}

function invite() {  // 5.2: one ring on the finishes button, the first time at a stop that has finishes to show
  if (current.area || invited.has(current.id) || !options.groups.some((g) => g.stops.includes(sidOf(current)))) return;
  invited.add(current.id);
  $('finb').classList.remove('invite'); void $('finb').offsetWidth; $('finb').classList.add('invite');
}

// --- mini-map (4.4) -------------------------------------------------------------------------
const path = (poly) => `M${poly.map(([x, y]) => `${x} ${+(5.4 - y).toFixed(2)}`).join('L')}Z`;
const planSvg = () => `<svg class="plan" viewBox="0.2 0.05 21.2 5.4" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
  <path class="o" d="${path(plan.outline)}"/>${plan.rooms.map((r) => `<path class="r" data-room="${r.id}" d="${path(r.polygon)}"/>`).join('')}
  <path class="w" d="${plan.walls.map(path).join('')}"/><path class="wl" d="${plan.lines.map((l) => path(l).slice(0, -1)).join('')}"/>
  <g class="me"><path class="cone" d="M0 0L1.386 -0.8A1.6 1.6 0 0 1 1.386 0.8Z"/><circle r="0.22"/></g></svg>`;

let mapAt = 0;
// After a start in the car park inside the website, once ready is told: the lift hall's files into the browser's cache when the page is idle,
// so its button crosses fast (Aubin, 10 Dec 2026: "okay do that"). Nothing is drawn or kept, and a failure says nothing (building.js fetchZone)
const hallAhead = () => V.current?.() === 'parking' && (window.requestIdleCallback ?? ((f) => setTimeout(f, 500)))(() => V.fetchZone('core'), { timeout: 2000 });
function onFrame() {
  // the first frame drawn after the start (its room in, with its light; with view=, from the clip's camera): told on the next frame, once it shows
  if (embed && started && !told) { told = true; requestAnimationFrame(() => { tell('ready', opened ? atOf(opened) : hash.get('at')); hallAhead(); }); }
  drawWays(V, t, started);
  for (const b of $('labels').children) {  // marker labels follow their floor ring (4.3)
    const s = everyStop().find((o) => o.id === b.dataset.stop);
    const p = started && V.state.visible.has(s.id) && V.screen(s.pos[0], s.pos[1], 1.1 + V.up(s));
    b.hidden = !p;
    if (p) b.style.transform = `translate3d(${p.x}px, ${p.y}px, 0)`;
  }
  const now = performance.now();
  if (now - mapAt < 33) return;  // the plan moves at most 30 times a second
  mapAt = now;
  const at = `translate(${V.pose.x.toFixed(2)} ${((places?.flip ?? 5.4) - V.pose.y).toFixed(2)}) rotate(${(-V.pose.yaw).toFixed(1)})`;
  for (const me of all('svg.plan .me')) me.setAttribute('transform', at);
  for (const b of all('.planbox b[data-x]')) b.classList.toggle('near', Math.hypot(b.dataset.x - V.pose.x, b.dataset.y - V.pose.y) < 1.2);
}

function mapPoint(e) {  // the plan room and point under the mouse. Another flat on the plan (its rooms or its number): its nearest stop (Aubin, 2 Dec)
  const { room, floor } = e.target.dataset ?? {}, id = room ?? floor, top = places?.flip ?? 5.4;
  const svg = places ? $('mapplan')?.querySelector('svg') : id && e.target.ownerSVGElement;   // by the point, not the element: numbers let clicks through
  if (!svg?.getScreenCTM) return null;
  const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.getScreenCTM().inverse()), x = p.x, y = top - p.y;
  const other = places?.flatAt(x, y);
  if (other && other !== shownFlat) { const stop = places.stopAt(other, x, y); return stop ? { id: other, stop, flat: other } : null; }
  if (!id) return null;
  const stop = floor ? places.mapStop(floor, x, y) : stopFor(id, x, y);
  return stop ? { id, stop } : null;
}
$('map').addEventListener('pointermove', (e) => {
  const hit = mapPoint(e);
  for (const el of all('#map .r')) el.classList.toggle('hot', !!hit && (el.dataset.room ?? el.dataset.floor) === hit.id);
  $('maptip').classList.toggle('on', !!hit);
  if (hit) $('maptip').textContent = hit.flat ? t('place.flat.only', { flat: hit.flat }) : extraOf()[hit.id] ? t(`room.${hit.id}`) : stopName(hit.stop);
});
$('map').addEventListener('pointerleave', () => { $('maptip').classList.remove('on'); for (const el of all('#map .hot')) el.classList.remove('hot'); });
$('map').addEventListener('click', (e) => { const hit = mapPoint(e); if (hit && (hit.flat || avail(hit.stop))) jump(hit.stop, !hit.flat); });
$('map').addEventListener('keydown', (e) => { if (e.target.closest?.('.levels')) return; if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openIt(rooms); } });

// The flats row of the places sheet (UI-SPEC-BUILDING 3.2): two or more flats, in this order. places-ui.js handles a tap.
function renderFlats() {
  const row = $('flatsRow');
  if (!others.length || !row) return;
  const net = V.network(), here = net.floors.get(V.pose.floor)?.space, inFlat = flatStops.has(here) ? here : null, level = (id) => t(`level.inline.${net.floors.get(id)?.level}`);  // mid-sentence
  const ids = ['101', '201', '202', '301', '302'].filter((id) => flatStops.has(id) && net.floors.has(id));
  row.hidden = false;
  row.innerHTML = `<h3 class="sec">${esc(t('flats.title'))}</h3><div class="flats">${ids.map((id) => `<button class="fbtn" data-goflat="${id}"${id === inFlat ? ' aria-current="true"' : ''}`
    + ` aria-label="${esc(t(id === inFlat ? 'flats.current' : 'flats.aria', { flat: id, level: level(id) }))}">${id}</button>`).join('')}</div>`
    + `<p class="fnote">${esc(inFlat ? t('flats.same', { flat: inFlat, level: level(inFlat) }) : t('flats.first'))}</p>`;
}

// --- everything that depends on language, stop or choices -----------------------------------
function render() {
  for (const el of all('[data-t]')) el.textContent = tx(embed && el.dataset.t === 'spec.unit' ? 'place.flat.aria' : others.length && el.dataset.t === 'spec.summary' ? `spec.summary.${shownFlat === '101' ? '101' : 'two'}` : el.dataset.t);
  renderStart();
  for (const el of all('[data-rows]')) el.innerHTML = rowsHtml();
  $('helpKeys').innerHTML = ['f', 'm', ...(places ? ['l'] : []), ...(manifest?.views ? ['p', 'zoom'] : []), 'r', 'h', 'esc'].map((k) => `<div>${({ esc: 'Esc', zoom: '+ −' }[k] ?? k.toUpperCase()).split(' ').map((c) => `<kbd>${c}</kbd>`).join('')}<span>${t(`key.${k}`)}</span></div>`).join('');
  $('helpKeys').hidden = mode() !== 'wide';
  $('altRow').hidden = !coarse.matches;
  $('alt').setAttribute('aria-checked', controls === 'alt');
  $('hintAlt').hidden = !coarse.matches;
  $('hintAlt').textContent = t(controls === 'alt' ? 'hint.default' : 'hint.alt');
  $('fullscreen').hidden = !document.fullscreenEnabled;
  if (nudge) $('nudge').lastElementChild.textContent = t(`nudge.${nudge}${coarse.matches ? '' : '.mouse'}`);
  if (!options || !current) return;

  const list = current.area ? common : stops, i = list.indexOf(current), name = stopName(current), named = places?.label ?? stopName;
  $('roomName').textContent = name;
  $('roomCount').textContent = t('stepper.count', { n: i + 1, total: list.length });
  $('room').setAttribute('aria-label', t('stepper.open', { room: name }));
  ($('mapplan') ?? $('map')).setAttribute('aria-label', places?.mapName() ?? t('map.aria', { room: name }));
  placeName();
  for (const [id, dir] of [['prev', -1], ['next', 1]]) {
    const to = neighbour(dir), beside = list[i + dir];
    $(id).setAttribute('aria-disabled', !to);
    $(id).setAttribute('aria-label', t(`stepper.${id}`, { room: to || beside ? named(to ?? beside) : '' }).replace(/: $/, ''));
  }
  const photoIcon = (s, size) => (V.hasPhoto(s) ? `<svg class="ic ${size}" aria-hidden="true"><use href="#i-photo"/></svg>` : '');
  for (const b of $('labels').children) { const s = everyStop().find((o) => o.id === b.dataset.stop); b.firstChild.innerHTML = photoIcon(s, 's14') + esc(stopName(s)); }
  const row = (s) => `<button class="rrow${s === current ? ' cur' : ''}" data-stop="${s.id}"${avail(s) ? '' : ' disabled'}>
    <span>${esc(stopName(s))}${V.hasPhoto(s) ? `<span class="vh">. ${t('photo.has')}.</span>` : ''}</span>${photoIcon(s, 's16')}${s === current ? `<small>${t('rooms.here')}</small>` : avail(s) ? '' : `<small>${t('rooms.soon')}</small>`}</button>`;
  $('roomsList').innerHTML = places?.rows(row) ?? stops.map(row).join('');
  for (const b of all('#furn button')) { const on = (b.dataset.furnished === '1') === furnished; b.setAttribute('aria-checked', on); b.tabIndex = on ? 0 : -1; }
  renderFinishes();
  renderPrice(false);
  renderFlats();
  const line = (left, right, cls = '') => `<div class="srow${cls}"><span>${left}</span><span class="num">${right}</span></div>`;
  $('specRows').innerHTML = line(t('spec.base'), money(basePrice())) + options.groups.map((g) => {
    const o = picked(g);
    return line(`<b>${esc(L(g.name))}</b><span class="opt">${noObject(g, o) ? '<i class="nosw"></i>' : `<img src="${V.address(o.swatch)}" alt="" width="24" height="16" loading="lazy">`}${esc(L(o.name))}</span>`,
      o.price ? `+${money(o.price)}${o.example ? `<small>${t('spec.example')}</small>` : ''}` : t('finishes.included'));
  }).join('') + line(tx('spec.total'), money(total()), ' total');
  $('specReset').hidden = !Object.keys(choice).length;
}

// the nearest stop in tour order that can be reached today; no wrap-around
function neighbour(dir) {
  const list = current.area ? common : stops;
  for (let i = list.indexOf(current) + dir; list[i]; i += dir) if (avail(list[i])) return list[i];
  return null;
}

function rowsHtml() {  // the three control rows of the hint card and of help (4.2)
  const touch = coarse.matches, kind = touch ? (controls === 'alt' ? 'alt' : 'touch') : 'mouse';
  const caps = (s) => esc(s).replace('W A S D', '<span class="nw"><kbd>W</kbd> <kbd>A</kbd> <kbd>S</kbd> <kbd>D</kbd></span>');
  return [['look', `hint.look.${kind}`], ['walk', `hint.walk.${kind}`], ['jump', `hint.jump.${touch ? 'touch' : 'mouse'}`]]
    .map(([d, k]) => `<div><svg aria-hidden="true"><use href="#d-${d}${kind === 'alt' && d !== 'jump' ? '-alt' : ''}"/></svg><span>${caps(t(k))}</span></div>`).join('');
}

// --- finishes (5) ---------------------------------------------------------------------------
// a visibility group's base option shows nothing, so it has no swatch
const noObject = (g, o) => g.kind === 'visibility' && o.base;
const focusOf = (g, stopId) => (Array.isArray(g.focus) ? g.focus : g.focus?.[stopId]);
function renderFinishes() {
  const box = $('groups'), scroll = box.parentElement, keep = document.activeElement?.dataset?.key, top = scroll.scrollTop;
  const here = options.groups.filter((g) => g.stops.includes(sidOf(current)));
  const sections = [[t('finishes.here'), here], [t('finishes.elsewhere'), options.groups.filter((g) => !here.includes(g))]];
  if (review) sections.unshift([esc(L(review.title)), review.groups]);
  box.innerHTML = sections.filter(([, gs]) => gs.length).map(([title, gs]) => `<h3 class="sec">${title}</h3>${gs.map((g) => {
    const sel = picked(g), first = stops.find((s) => sidOf(s) === g.stops[0]), away = !g.stops.includes(sidOf(current));
    return `<div class="group" role="radiogroup" aria-labelledby="g-${g.id}">
      <p class="gname"><b id="g-${g.id}">${esc(L(g.name))}</b>, ${esc(L(sel.name))}</p>
      <p class="note">${esc(L(g.note))}</p>
      <div class="tiles">${g.options.map((o) => `<button class="tile" role="radio" aria-checked="${o === sel}" tabindex="${o === sel ? 0 : -1}" data-key="${g.id}:${o.id}"${busy === `${g.id}:${o.id}` ? ` aria-busy="true" aria-description="${t('finishes.loading')}"` : ''}>
        <span class="sw${noObject(g, o) ? ' none' : ''}">${noObject(g, o) ? '' : `<img src="${V.address(o.swatch)}" alt="" width="96" height="64" loading="lazy">`}<svg class="ic"><use href="#i-check"/></svg></span>
        <span class="oname">${esc(L(o.name))}</span>
        ${toCompare(g) ? '' : `<span class="oprice num">${o.price ? `+${money(o.price)}${o.example ? `<small>${t('spec.example')}</small>` : ''}` : t('finishes.included')}${o.base || Object.keys(o.apply).length ? '' : `<small>${t('finishes.soon')}</small>`}</span>`}</button>`).join('')}</div>
      ${failed[g.id] ? `<p class="failed" role="alert"><svg class="ic"><use href="#i-alert"/></svg><span>${t('finishes.failed')}</span></p>` : ''}
      ${away && first && avail(first) ? `<button class="link" data-see="${g.id}">${esc(t('finishes.seeIn', { room: stopName(first) }))}</button>` : ''}
    </div>`;
  }).join('')}`).join('');
  scroll.scrollTop = top;
  if (keep) box.querySelector(`[data-key="${keep}"]`)?.focus({ preventScroll: true });
}

function renderPrice(animate) {
  const ok = Number.isFinite(basePrice());
  $('price').hidden = !ok || embed;  // inside the website the site shows the price (Aubin, 10 Dec 2026)
  if ($('price').hidden) return;
  const el = $('total'), text = money(total());
  if (el.textContent !== text) {
    el.dataset.old = el.textContent; el.textContent = text;
    el.classList.remove('swap');
    if (animate && !reduced.matches) { void el.offsetWidth; el.classList.add('swap'); }
  }
  $('price').setAttribute('aria-label', tx('price.aria', { price: text }));
}

let deltaTimer;
function priceChanged(before) {  // section 6: the pill swaps and a chip shows the difference
  const d = total() - before, chip = $('delta');
  renderPrice(true);
  if (!d || $('price').hidden) return;
  const r = $('price').getBoundingClientRect();
  chip.textContent = `${d > 0 ? '+' : '-'}${money(Math.abs(d))}${hasExample() ? ` ${t('spec.example')}` : ''}`;
  const x = open.includes(finishes) && mode() === 'wide' && finishes.querySelector('.x').getBoundingClientRect();  // wide: beside the sheet's close button, not over it
  chip.style.top = `${x ? x.top + x.height / 2 - 14 : r.bottom + 8}px`;
  chip.style.left = mode() === 'wide' ? 'auto' : `${r.left}px`;
  chip.style.right = x ? `${innerWidth - x.left + 8}px` : mode() === 'wide' ? `${innerWidth - r.right}px` : 'auto';
  chip.classList.add('on');
  clearTimeout(deltaTimer);
  deltaTimer = setTimeout(() => chip.classList.remove('on'), 1760);
}

async function choose(g, o) {  // 5.4
  if (busy || (o === picked(g) && !failed[g.id])) return;
  const before = total();
  busy = `${g.id}:${o.id}`; delete failed[g.id];
  const arc = setTimeout(renderFinishes, 120);  // the loading arc shows only when files really have to load
  try { await V.setOption(g, o); } catch { failed[g.id] = true; }
  clearTimeout(arc); busy = null;
  if (!failed[g.id]) {
    const to = toCompare(g) ? shade : choice;
    if (o.base) delete to[g.id]; else to[g.id] = o.id;
    if (toCompare(g)) say(`${L(g.name)}: ${L(o.name)}.`);
    else {
      saveHash();
      priceChanged(before);
      say(tx('live.finish', { group: L(g.name), option: L(o.name), price: money(total()) }));
    }
    const f = g.stops.includes(sidOf(current)) && focusOf(g, sidOf(current));
    if (f) V.turnToward(f);
  }
  render();
}

async function furnish(on, b) {  // the whole flat with or without its furniture layer; the unfurnished lightmaps load on first use
  if (busy || on === furnished) return;
  busy = 'furnished'; $('furnFailed').hidden = true;
  const arc = setTimeout(() => b.setAttribute('aria-busy', 'true'), 120);
  try { await V.setFurnished(on); furnished = on; saveHash(); say(t(`live.furnish.${on ? 'on' : 'off'}`)); } catch (err) { console.warn(err); $('furnFailed').hidden = false; }
  clearTimeout(arc); b.removeAttribute('aria-busy'); busy = null;
  render();
}

async function setAll(target) {  // every group at once: "remove upgrades" and its undo (7)
  const before = total();
  let fade = true;
  for (const g of options.groups) {
    const o = g.options.find((x) => x.id === target[g.id]) ?? g.options.find((x) => x.base);
    if (o === picked(g)) continue;
    try {
      await V.setOption(g, o, fade);
      fade = false;
      if (o.base) delete choice[g.id]; else choice[g.id] = o.id;
    } catch { failed[g.id] = true; }
  }
  saveHash(); priceChanged(before); render();
}
let toastTimer, undo = null;
$('specReset').addEventListener('click', async () => {
  undo = { ...choice };
  await setAll({});
  for (const el of [$('toast'), $('undoRow')]) el.classList.add('on');
  $('spec').querySelector('[data-close]').focus();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { for (const el of [$('toast'), $('undoRow')]) el.classList.remove('on'); }, 5000);
});
for (const b of [$('undo'), $('undo2')]) b.addEventListener('click', () => { for (const el of [$('toast'), $('undoRow')]) el.classList.remove('on'); if (undo) setAll(undo); undo = null; });

// --- sheets, cards, focus -------------------------------------------------------------------
function show(el) { el.hidden = false; void el.offsetWidth; el.classList.add('open'); if (!open.includes(el)) open.push(el); }
function layout() {  // after anything opens, closes or the screen turns
  places?.panel();
  const modal = open.findLast((el) => el.matches('.modal, #lost'));
  $('scrim').hidden = !modal;
  for (const el of [$('ui'), $('labels'), rooms, finishes, hint, help, spec]) el.inert = !!modal && el !== modal;
  root.classList.toggle('any-open', open.length > 0);
  for (const [cls, el] of [['fin', finishes], ['rooms-open', rooms], ['spec-open', spec], ['help-open', help]]) root.classList.toggle(cls, open.includes(el));
  const top = $('top'), price = $('price'), last = mode() === 'wide';  // the price pill sits left on phones, right when wide (3.2 to 3.4)
  if (places) {  // with the building, the price comes first, so the others stay put where there is none (4.1)
    const next = last ? $('helpb').previousElementSibling : $('name');
    if (price.nextElementSibling !== next) { const had = document.activeElement === price; top.insertBefore(price, next); if (had) price.focus(); }
  } else if ((top.lastElementChild === price) !== last) { const had = document.activeElement === price; top[last ? 'append' : 'prepend'](price); if (had) price.focus(); }
  if (!V) return;
  const s = [finishes, rooms, $('lift')].find((el) => open.includes(el));  // the room stays in the middle of what is left visible (5.2)
  if (!s) V.setShift(0, 0);
  else if (mode() === 'portrait') V.setShift(0, s.offsetHeight / 2);
  else V.setShift((s === finishes ? 1 : -1) * (s.offsetWidth + 16) / 2, 0);
}
function openIt(el) {
  if (open.includes(el)) return;
  if (el === finishes) closeIt(rooms);
  if (el === rooms) closeIt(finishes);
  if (el === $('lift')) { closeIt(rooms); closeIt(finishes); } else closeIt($('lift'));
  if (el !== hint) closeIt(hint);  // the card would lie over the sheet
  hideMessage();
  if (el === help) { closeIt(finishes); closeIt(rooms); }  // help is see-through
  el._from = document.activeElement;
  if (el === hint) el._at = { turned: V.state.turned, walked: V.state.walked };
  show(el);
  layout();
  if (el === finishes) {  // 5.4: the alternatives shown here start loading as soon as the sheet opens
    for (const g of everyGroup()) if (g.stops.includes(sidOf(current))) for (const o of g.options) if (!o.base) V.preload(o);
  }
  if (el === rooms) places?.reopened();
  if (el === rooms) el.querySelector('.rrow.cur')?.scrollIntoView({ block: 'nearest' });
  if (el !== hint) (el.querySelector('.tile[aria-checked="true"], .rrow.cur') ?? el.querySelector('[data-close]'))?.focus({ preventScroll: true });
}
function closeIt(el) {
  if (!open.includes(el)) return;
  const inside = el.contains(document.activeElement);
  el.classList.remove('open');
  open.splice(open.indexOf(el), 1);
  setTimeout(() => { if (!open.includes(el)) el.hidden = true; }, 240);
  layout();
  if (inside && el._from?.isConnected) el._from.focus({ preventScroll: true });
  if (el === hint) { store.set('hintSeen', '1'); afterHint(); }
}
const toggle = (el) => (open.includes(el) ? closeIt(el) : openIt(el));

// --- learning the controls (4.2) ------------------------------------------------------------
let guideState = null;  // { phase: 'look' | 'walk', at, turned, walked } once the hint card has closed
function afterHint() {
  if (guideState) return;
  invite();
  guideState = { phase: 'look', at: performance.now(), turned: V.state.turned, walked: V.state.walked };
  if (mode() === 'portrait' && coarse.matches && !store.get('rotateTipSeen')) {
    setTimeout(() => { store.set('rotateTipSeen', '1'); $('tip').classList.add('on'); setTimeout(() => $('tip').classList.remove('on'), 4000); }, 2000);
  }
}
function showNudge(kind) {
  nudge = kind;
  $('nudge').classList.toggle('still', kind === 'walk');
  $('nudge').classList.add('on');
  V.state.hint = kind === 'walk';
  store.set('nudgesSeen', [...new Set([...(store.get('nudgesSeen') ?? '').split(','), kind])].filter(Boolean).join(','));
  render();
}
function hideNudge() { nudge = null; V.state.hint = false; $('nudge').classList.remove('on'); }
let guideAt = 0;
function guide() {  // runs five times a second
  const s = V.state, now = performance.now(), g = guideState, dt = now - guideAt;
  guideAt = now;
  if (open.includes(hint) && (s.turned - hint._at.turned > 2 || s.walked - hint._at.walked > 0.05)) closeIt(hint);  // first look or walk closes the card
  if (!g?.phase) return;
  if (open.length || $('message').classList.contains('on')) { g.at += dt; return; }  // timers wait while a sheet, a card or the message is open
  const seen = (store.get('nudgesSeen') ?? '').split(',');
  if (g.phase === 'look') {
    if (s.turned - g.turned >= 30 || (seen.includes('look') && nudge !== 'look')) { hideNudge(); Object.assign(g, { phase: 'walk', at: now, walked: s.walked }); }
    else if (!nudge && now - g.at > 8000) showNudge('look');
  } else if (s.walked - g.walked >= 1 || (seen.includes('walk') && nudge !== 'walk')) { hideNudge(); g.phase = null; }
  else if (!nudge && now - g.at > 8000) showNudge('walk');
}
function setControls(c) { controls = c; store.set('controls', c); V.state.controls = c; render(); }

// --- photo views (UI-SPEC-BUILDING 1) --------------------------------------------------------
let busyTimer, firstTimer, messageTimer;
function onPhoto(now, by) {  // viewer.js: 'live', 'loading', 'fading', 'photo' or 'failed'
  const b = $('photob');
  b.setAttribute('aria-pressed', now === 'fading' || now === 'photo');
  $('zoomb').classList.toggle('on', now === 'photo');
  clearTimeout(busyTimer); b.removeAttribute('aria-busy');
  if (now === 'loading') busyTimer = setTimeout(() => b.setAttribute('aria-busy', 'true'), 300);
  if (now !== 'photo') b.classList.remove('hint');
  if (now === 'failed' && by === 'button') showMessage(t('photo.failed'));
  if (now !== 'photo') return;
  say(t('live.photo', { room: stopName(current) }));
  if (store.get('photoSeen')) return;
  store.set('photoSeen', '1');
  b.classList.add('hint');
  clearTimeout(firstTimer);
  firstTimer = setTimeout(() => b.classList.remove('hint'), 4000);
}
function togglePhoto() {
  hideMessage();
  if (V.togglePhoto() === 'off') say(t('live.photo.off'));
}
let messageAct = null;
function showMessage(text, { act = togglePhoto, ms = 8000, busy = false } = {}) {  // the message pill: 8 s with its button, longer while it is used
  const m = $('message');
  m.querySelector('button').hidden = !act;
  m.classList.toggle('busy', busy);
  messageAct = act;
  hideNudge();  // one pill at a time
  m.firstElementChild.textContent = text;
  m.classList.add('on');
  clearTimeout(messageTimer);
  if (ms < Infinity) messageTimer = setTimeout(function end() {
    if (m.matches(':hover, :focus-within')) messageTimer = setTimeout(end, 1000); else hideMessage();
  }, ms);
}
function hideMessage() { clearTimeout(messageTimer); $('message').classList.remove('on'); }

// --- events ---------------------------------------------------------------------------------
document.addEventListener('click', (e) => {
  const on = (sel) => e.target.closest(sel);
  let b;
  if ((b = on('[data-lang]'))) setLang(b.dataset.lang);
  else if ((b = on('[data-furnished]'))) furnish(b.dataset.furnished === '1', b);
  else if ((b = on('[data-close]'))) closeIt(b.closest('.sheet, .modal, .card'));
  else if ((b = on('.tile'))) { const [gid, oid] = b.dataset.key.split(':'); const g = everyGroup().find((x) => x.id === gid); choose(g, g.options.find((o) => o.id === oid)); }
  else if ((b = on('[data-see]'))) {  // close, go to the group's first stop and face its surface
    const g = everyGroup().find((x) => x.id === b.dataset.see), s = stops.find((x) => sidOf(x) === g.stops[0]), f = s && focusOf(g, sidOf(s));
    closeIt(finishes);
    V.glideTo({ x: s.pos[0], y: s.pos[1], yaw: f ? Math.atan2(f[1] - s.pos[1], f[0] - s.pos[0]) * 180 / Math.PI : s.yaw, pitch: f ? Math.atan2(f[2] - eye, Math.hypot(f[0] - s.pos[0], f[1] - s.pos[1])) * 180 / Math.PI : s.pitch });
  } else if ((b = on('[data-stop]'))) { closeIt(rooms); jump(everyStop().find((s) => s.id === b.dataset.stop), true); }
  else if ((b = on('#prev, #next'))) { const s = neighbour(b.id === 'next' ? 1 : -1); if (s) jump(s, STEPPER_PHOTO); }
});
$('start').addEventListener('click', start);
$('retry').addEventListener('click', () => { failure = null; $('failure').hidden = true; $('intro').hidden = false; boot(); });
$('reload').addEventListener('click', () => location.reload());  // the choices live in the address, so they come back
$('price').addEventListener('click', () => openIt(spec));
$('scrim').addEventListener('click', () => { const m = open.findLast((el) => el.matches('.modal')); if (m) closeIt(m); });
$('chip').addEventListener('click', () => toggle(rooms));
$('room').addEventListener('click', () => toggle(rooms));
$('finb').addEventListener('click', () => openIt(finishes));
$('helpb').addEventListener('click', () => openIt(help));
$('photob').addEventListener('click', togglePhoto);
$('zoomb').addEventListener('click', () => V.zoomButton());
$('message').querySelector('button').addEventListener('click', () => { const act = messageAct; hideMessage(); act?.(); });
$('reset').addEventListener('click', () => jump(current));
$('hintOk').addEventListener('click', () => closeIt(hint));
$('hintAlt').addEventListener('click', () => setControls(controls === 'alt' ? 'default' : 'alt'));
$('alt').addEventListener('click', () => setControls(controls === 'alt' ? 'default' : 'alt'));
$('toEntrance').addEventListener('click', () => { closeIt(help); jump(stops.find(avail)); });
$('showGuide').addEventListener('click', () => { closeIt(help); openIt(hint); });
$('fullscreen').addEventListener('click', () => (document.fullscreenElement ? document.exitFullscreen() : root.requestFullscreen()));

document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const radio = e.target.closest?.('[role="radio"]');
  if (radio && e.key.startsWith('Arrow')) {  // arrows move and select inside a radio group
    const list = all('[role="radio"]', radio.closest('[role="radiogroup"]'));
    const to = list[(list.indexOf(radio) + (e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length];
    e.preventDefault(); to.focus(); to.click();
    return;
  }
  if (!started) return;
  if (V.state.covered) { if (e.key === 'Escape') places?.escape(); return; }
  if (e.key === 'Escape') { const top = open.at(-1); if (!top) V.stopWalk(); else if (top !== lost) closeIt(top); return; }
  if (open.some((el) => el.matches('.modal, #lost'))) return;
  const k = e.key.toLowerCase();
  if (k === 'f') { if (!root.classList.contains('common')) toggle(finishes); }
  else if (k === 'm') { if (mode() === 'wide') $('map').classList.toggle('off'); else toggle(rooms); }
  else if (k === 'l' && places) places.levelKey();
  else if (k === 'h' || k === '?') openIt(help);
  else if (k === 'p' && !e.repeat && $('photob').classList.contains('on')) togglePhoto();
  else if (k === 'r') jump(current);
  else if (/^[+=-]$/.test(k) && !e.target.closest?.('.sheet, .modal, .card, [role="radiogroup"]')) V.zoomKey(k === '-' ? -1 : 1);
});

// the grab handle of the bottom sheet: dragged down more than 80 px, the sheet closes (5.3)
finishes.querySelector('.grab').addEventListener('pointerdown', (e) => {
  const y0 = e.clientY, grab = e.currentTarget;
  grab.setPointerCapture(e.pointerId);
  const move = (m) => { finishes.style.transition = 'none'; finishes.style.transform = `translateY(${Math.max(0, m.clientY - y0)}px)`; };
  grab.addEventListener('pointermove', move);
  grab.addEventListener('pointerup', (u) => {
    grab.removeEventListener('pointermove', move);
    finishes.style.transition = finishes.style.transform = '';
    if (u.clientY - y0 > 80) closeIt(finishes);
  }, { once: true });
});

let lastMode = mode();
addEventListener('resize', () => { layout(); if (mode() !== lastMode) { lastMode = mode(); render(); } });  // not on every address-bar wobble
$('poster').querySelector('img').addEventListener('load', (e) => e.target.classList.add('in'));
if ($('poster').querySelector('img').complete && $('poster').querySelector('img').naturalWidth) $('poster').querySelector('img').classList.add('in');
document.fonts?.ready.then(() => {  // 2.2: prices fall back to the system font if the figures are not tabular
  const w = (s) => { const el = document.createElement('span'); el.className = 'num'; el.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;font-weight:600'; el.textContent = s; document.body.append(el); const n = el.getBoundingClientRect().width; el.remove(); return n; };
  root.classList.toggle('no-tnum', Math.abs(w('1111111') - w('0000000')) > 0.01);
});
setTimeout(() => { if (manifest && startState.key !== 'start.button' && (startState.pct ?? 0) < 25) slowLine(); }, 10000);  // 3.5 state 4

setLang(lang);
layout();
boot();
