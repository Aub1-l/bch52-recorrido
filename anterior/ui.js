// BCH52 tour, the interface (UI-SPEC.md). Text comes from strings.js, prices and finishes from options.json,
// the 3D side from viewer.js, which is fetched together with the data files, behind the first screen.
// Section numbers in the comments are those of UI-SPEC.md.
import { STRINGS } from './strings.js';
import { inPolygon } from './walk.js';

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
const bare = query.has('bare');  // scene only, no first screen and no interface: for critic screenshots

let lang = ['es', 'en'].includes(hash.get('lang')) ? hash.get('lang') : store.get('lang') === 'en' ? 'en' : 'es';
let controls = store.get('controls') === 'alt' ? 'alt' : 'default';
let V, manifest, options, stops, plan;  // viewer.js and the four data files
let eye = 1.6, EXTRA = {};  // from stops.json: eye height, and the plan rooms that have no stop of their own
let current = null, currentRoom = null, started = false, busy = null, failure = null, nudge = null;
let startState = { key: 'start.preparing' };
const choice = {};   // group id -> option id, non-base choices only
let furnished = hash.get('furnished') !== '0';  // the flat with or without its loose furniture (sold unfurnished); no price, not in the total
const failed = {};   // group id -> true after a finish failed to load
const invited = new Set();
const open = [];     // sheets and cards that are open, oldest first: Esc closes the last one
const [rooms, finishes, help, spec, hint, lost] = ['rooms', 'finishes', 'help', 'spec', 'hint', 'lost'].map($);

// --- text and money -------------------------------------------------------------------------
// a missing string shows the tail of its key (the stop id for `stop.<id>`) instead of throwing
const t = (key, vars = {}) => (STRINGS[key]?.[lang === 'es' ? 0 : 1] ?? key.split('.').pop()).replace(/\{(\w+)\}/g, (_, k) => vars[k]);
const L = (names) => names[lang];
// the 'example' wording stays while any option is flagged `example: true` in options.json; with real prices the `.real` strings take over
const hasExample = () => !options || options.groups.some((g) => g.options.some((o) => o.example));
const tx = (key, vars) => t(!hasExample() && STRINGS[`${key}.real`] ? `${key}.real` : key, vars);
const digits = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const money = (n) => `$${digits.format(n)} MXN`;  // section 6: the same in both languages
const picked = (g) => g.options.find((o) => o.id === choice[g.id]) ?? g.options.find((o) => o.base);
const total = () => options.basePrice + options.groups.reduce((n, g) => n + picked(g).price, 0);
const say = (text) => { $('live').textContent = text; };
const avail = (s) => !!V?.state.rooms.has(s.room);
const stopName = (s) => t(`stop.${s.id}`);

function saveHash() {
  if (!options) return;  // the choices in the address have not been read yet
  const c = options.groups.filter((g) => choice[g.id]).map((g) => `${g.id}:${choice[g.id]}`).join(',');
  history.replaceState(null, '', `#lang=${lang}${c ? `&c=${c}` : ''}${furnished ? '' : '&furnished=0'}`);
}

function setLang(l) {
  lang = l; root.lang = l; store.set('lang', l);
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
  failure = kind;
  $('intro').hidden = true; $('failure').hidden = false; $('retry').hidden = kind === 'webgl';
  renderStart();
}
function slowLine() {
  $('slow').textContent = t('start.slow', { mb: Math.max(1, Math.round(manifest.total_bytes / 1e6)) });
  $('slow').hidden = false;
}

const getJson = async (path) => { const r = await fetch(path, { cache: 'no-cache' });  // prices must never be stale
  if (!r.ok) throw new Error(`${path}: ${r.status}`); return r.json(); };

async function boot() {
  let stopData, first, room;
  try {
    // viewer.js is fetched together with the data, not after it
    [manifest, options, stopData, plan, V] = await Promise.all([...['manifest.json', 'options.json', 'stops.json', 'plan.json'].map(getJson), V ?? import('./viewer.js')]);
    options.groups = options.groups.filter((g) => !g.hidden);  // "hidden": true keeps a group in the file but out of the tour (no alternative built yet)
    stops = stopData.stops; eye = stopData.eye ?? eye; EXTRA = stopData.extra ?? {};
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
    try { V.init(manifest, stopData); } catch (err) { return fail('webgl', err); }
    V.state.onFrame = onFrame;
    V.state.onStop = (s) => V.goToStop(s);
    V.state.onTap = (x, y) => {  // a tap on a room label goes to that stop; labels take no pointer themselves, so a drag across one turns the view
      const b = [...$('labels').children].find((el) => { const r = el.getBoundingClientRect(); return !el.hidden && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom; });
      if (b) V.goToStop(stops.find((s) => s.id === b.dataset.stop));
      return !!b;
    };
    V.state.onLost = () => { show(lost); layout(); $('reload').focus(); };
    V.state.controls = controls;
    window.tour = V.pose;
    for (const m of all('#chip, #map, #roomsPlan')) m.innerHTML = planSvg();
    $('labels').innerHTML = stops.map((s) => `<button data-stop="${s.id}" tabindex="-1" hidden><span></span></button>`).join('');
  }
  Object.assign(V.pose, { x: first.pos[0], y: first.pos[1], yaw: first.yaw, pitch: first.pitch });
  if (bare) for (const k of ['x', 'y', 'yaw', 'pitch']) if (query.has(k)) V.pose[k] = Number(query.get(k));  // camera for a screenshot
  for (const g of options.groups) {  // finishes carried in the address
    if (choice[g.id]) V.setOption(g, picked(g), false).catch(() => { delete choice[g.id]; saveHash(); render(); });
  }
  if (!furnished) V.setFurnished(false, false);  // nothing is loaded yet: every room then arrives in its unfurnished look
  let loaded = 0;
  try {
    await V.loadRoom(room.id, (n) => { loaded += n; startState = { key: 'start.loading', pct: Math.min(100, Math.round(loaded / room.bytes * 100)) }; renderStart(); });
  } catch (err) { return fail('load', err); }
  if (bare) for (const r of manifest.rooms) if (r !== room) await V.loadRoom(r.id).catch((err) => console.warn(err));  // a screenshot shows the whole flat
  if (!V.walkable(V.pose.x, V.pose.y) && !query.has('free')) {  // a camera given in the address that is not on the floor of a loaded room (&free: leave it, for a still's viewpoint)
    console.warn('start position is not walkable: back to the first stop');
    Object.assign(V.pose, { x: first.pos[0], y: first.pos[1], yaw: first.yaw, pitch: first.pitch });
  }
  startState = { key: 'start.button' };
  $('slow').hidden = true;
  tick(); render();
  window.tourReady = true;  // 05-critic-rounds/screenshot.mjs waits for this
  if (bare) { $('first').hidden = true; return; }
  // A reload keeps the visitor where they stood (this tab only; a new visit starts at the front door).
  let saved = null;
  try { saved = JSON.parse(sessionStorage.getItem('bch52.pose')); } catch { /* no storage: start at the door */ }
  const back = () => { if (saved && !started && V.walkable(saved.x, saved.y)) { Object.assign(V.pose, saved); saved = null; tick(); } };
  back();
  // The other rooms arrive behind the first screen, nearest to the front door first, so each is in place before a visitor can
  // walk to its door (Aubin, 30 Nov 2026: walking is the main way to tour).
  const far = (r) => Math.min(...stops.filter((s) => s.room === r.id).map((s) => Math.hypot(s.pos[0] - first.pos[0], s.pos[1] - first.pos[1])));
  (async () => {
    for (const r of manifest.rooms.filter((x) => !V.state.rooms.has(x.id)).sort((a, b) => far(a) - far(b))) {
      await V.loadRoom(r.id).catch(() => V.loadRoom(r.id)).then(() => { back(); render(); }, (err) => console.warn(err));  // one retry, then the stop stays "Próximamente"
    }
  })();
  if (mode() === 'wide') $('start').focus();
}

function start() {
  if (started || $('start').getAttribute('aria-disabled') === 'true') return;
  started = true;
  $('first').classList.add('gone');
  setTimeout(() => { $('first').hidden = true; }, 600);
  $('ui').hidden = false;
  void $('ui').offsetWidth;
  $('ui').classList.add('in');
  layout();
  setInterval(tick, 200);
  setTimeout(() => (store.get('hintSeen') ? afterHint() : openIt(hint)), 240);
}

// --- where the camera is (4.4) --------------------------------------------------------------
function stopFor(roomId, x, y) {
  const c = stops.filter((s) => s.plan === roomId || s.id === EXTRA[roomId]);
  return c.sort((a, b) => Math.hypot(a.pos[0] - x, a.pos[1] - y) - Math.hypot(b.pos[0] - x, b.pos[1] - y))[0];
}
const roomAt = (x, y) => plan.rooms.find((r) => inPolygon(r.polygon, x, y));

function tick() {
  const room = roomAt(V.pose.x, V.pose.y);  // in a doorway: keep the last value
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
  if (started) guide();
  if (started) try { sessionStorage.setItem('bch52.pose', JSON.stringify({ x: V.pose.x, y: V.pose.y, yaw: V.pose.yaw, pitch: V.pose.pitch })); } catch { /* no storage */ }
}

function invite() {  // 5.2: one ring on the finishes button, the first time at a stop that has finishes to show
  if (invited.has(current.id) || !options.groups.some((g) => g.stops.includes(current.id))) return;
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
function onFrame() {
  for (const b of $('labels').children) {  // marker labels follow their floor ring (4.3)
    const s = stops.find((o) => o.id === b.dataset.stop);
    const p = started && V.state.visible.has(s.id) && V.screen(s.pos[0], s.pos[1], 1.1);
    b.hidden = !p;
    if (p) b.style.transform = `translate3d(${p.x}px, ${p.y}px, 0)`;
  }
  const now = performance.now();
  if (now - mapAt < 33) return;  // the plan moves at most 30 times a second
  mapAt = now;
  const at = `translate(${V.pose.x.toFixed(2)} ${(5.4 - V.pose.y).toFixed(2)}) rotate(${(-V.pose.yaw).toFixed(1)})`;
  for (const me of all('svg.plan .me')) me.setAttribute('transform', at);
}

function mapPoint(e) {  // the plan room and point under the mouse
  const id = e.target.dataset?.room;
  if (!id) return null;
  const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(e.target.ownerSVGElement.getScreenCTM().inverse());
  const stop = stopFor(id, p.x, 5.4 - p.y);
  return stop ? { id, stop } : null;
}
$('map').addEventListener('pointermove', (e) => {
  const hit = mapPoint(e);
  for (const el of all('#map .r')) el.classList.toggle('hot', el.dataset.room === hit?.id);
  $('maptip').classList.toggle('on', !!hit);
  if (hit) $('maptip').textContent = EXTRA[hit.id] ? t(`room.${hit.id}`) : stopName(hit.stop);
});
$('map').addEventListener('pointerleave', () => { $('maptip').classList.remove('on'); for (const el of all('#map .hot')) el.classList.remove('hot'); });
$('map').addEventListener('click', (e) => { const hit = mapPoint(e); if (hit && avail(hit.stop)) V.goToStop(hit.stop); });
$('map').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openIt(rooms); } });

// --- everything that depends on language, stop or choices -----------------------------------
function render() {
  for (const el of all('[data-t]')) el.textContent = tx(el.dataset.t);
  renderStart();
  for (const el of all('[data-rows]')) el.innerHTML = rowsHtml();
  $('helpKeys').innerHTML = ['f', 'm', 'r', 'h', 'esc'].map((k) => `<div><kbd>${k === 'esc' ? 'Esc' : k.toUpperCase()}</kbd><span>${t(`key.${k}`)}</span></div>`).join('');
  $('helpKeys').hidden = mode() !== 'wide';
  $('altRow').hidden = !coarse.matches;
  $('alt').setAttribute('aria-checked', controls === 'alt');
  $('hintAlt').hidden = !coarse.matches;
  $('hintAlt').textContent = t(controls === 'alt' ? 'hint.default' : 'hint.alt');
  $('fullscreen').hidden = !document.fullscreenEnabled;
  if (nudge) $('nudge').lastElementChild.textContent = t(`nudge.${nudge}${coarse.matches ? '' : '.mouse'}`);
  if (!options || !current) return;

  const i = stops.indexOf(current), name = stopName(current);
  $('roomName').textContent = name;
  $('roomCount').textContent = t('stepper.count', { n: i + 1, total: stops.length });
  $('room').setAttribute('aria-label', t('stepper.open', { room: name }));
  $('map').setAttribute('aria-label', t('map.aria', { room: name }));
  for (const [id, dir] of [['prev', -1], ['next', 1]]) {
    const to = neighbour(dir), beside = stops[i + dir];
    $(id).setAttribute('aria-disabled', !to);
    $(id).setAttribute('aria-label', t(`stepper.${id}`, { room: to || beside ? stopName(to ?? beside) : '' }).replace(/: $/, ''));
  }
  for (const b of $('labels').children) b.firstChild.textContent = t(`stop.${b.dataset.stop}`);
  $('roomsList').innerHTML = stops.map((s) => `<button class="rrow${s === current ? ' cur' : ''}" data-stop="${s.id}"${avail(s) ? '' : ' disabled'}>
    <span>${esc(stopName(s))}</span>${s === current ? `<small>${t('rooms.here')}</small>` : avail(s) ? '' : `<small>${t('rooms.soon')}</small>`}</button>`).join('');
  for (const b of all('#furn button')) { const on = (b.dataset.furnished === '1') === furnished; b.setAttribute('aria-checked', on); b.tabIndex = on ? 0 : -1; }
  renderFinishes();
  renderPrice(false);
  const row = (left, right, cls = '') => `<div class="srow${cls}"><span>${left}</span><span class="num">${right}</span></div>`;
  $('specRows').innerHTML = row(t('spec.base'), money(options.basePrice)) + options.groups.map((g) => {
    const o = picked(g);
    return row(`<b>${esc(L(g.name))}</b><span class="opt">${noObject(g, o) ? '<i class="nosw"></i>' : `<img src="${o.swatch}" alt="" width="24" height="16" loading="lazy">`}${esc(L(o.name))}</span>`,
      o.price ? `+${money(o.price)}${o.example ? `<small>${t('spec.example')}</small>` : ''}` : t('finishes.included'));
  }).join('') + row(tx('spec.total'), money(total()), ' total');
  $('specReset').hidden = !Object.keys(choice).length;
}

// the nearest stop in tour order that can be reached today; no wrap-around
function neighbour(dir) {
  for (let i = stops.indexOf(current) + dir; stops[i]; i += dir) if (avail(stops[i])) return stops[i];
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
  const here = options.groups.filter((g) => g.stops.includes(current.id));
  const sections = [['finishes.here', here, false], ['finishes.elsewhere', options.groups.filter((g) => !here.includes(g)), true]];
  box.innerHTML = sections.filter(([, gs]) => gs.length).map(([title, gs, away]) => `<h3 class="sec">${t(title)}</h3>${gs.map((g) => {
    const sel = picked(g), first = stops.find((s) => s.id === g.stops[0]);
    return `<div class="group" role="radiogroup" aria-labelledby="g-${g.id}">
      <p class="gname"><b id="g-${g.id}">${esc(L(g.name))}</b>, ${esc(L(sel.name))}</p>
      <p class="note">${esc(L(g.note))}</p>
      <div class="tiles">${g.options.map((o) => `<button class="tile" role="radio" aria-checked="${o === sel}" tabindex="${o === sel ? 0 : -1}" data-key="${g.id}:${o.id}"${busy === `${g.id}:${o.id}` ? ` aria-busy="true" aria-description="${t('finishes.loading')}"` : ''}>
        <span class="sw${noObject(g, o) ? ' none' : ''}">${noObject(g, o) ? '' : `<img src="${o.swatch}" alt="" width="96" height="64" loading="lazy">`}<svg class="ic"><use href="#i-check"/></svg></span>
        <span class="oname">${esc(L(o.name))}</span>
        <span class="oprice num">${o.price ? `+${money(o.price)}${o.example ? `<small>${t('spec.example')}</small>` : ''}` : t('finishes.included')}${o.base || Object.keys(o.apply).length ? '' : `<small>${t('finishes.soon')}</small>`}</span></button>`).join('')}</div>
      ${failed[g.id] ? `<p class="failed" role="alert"><svg class="ic"><use href="#i-alert"/></svg><span>${t('finishes.failed')}</span></p>` : ''}
      ${away && avail(first) ? `<button class="link" data-see="${g.id}">${esc(t('finishes.seeIn', { room: stopName(first) }))}</button>` : ''}
    </div>`;
  }).join('')}`).join('');
  scroll.scrollTop = top;
  if (keep) box.querySelector(`[data-key="${keep}"]`)?.focus({ preventScroll: true });
}

function renderPrice(animate) {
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
  if (!d) return;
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
    if (o.base) delete choice[g.id]; else choice[g.id] = o.id;
    saveHash();
    priceChanged(before);
    say(tx('live.finish', { group: L(g.name), option: L(o.name), price: money(total()) }));
    const f = g.stops.includes(current.id) && focusOf(g, current.id);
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
  const modal = open.findLast((el) => el.matches('.modal, #lost'));
  $('scrim').hidden = !modal;
  for (const el of [$('ui'), $('labels'), rooms, finishes, hint, help, spec]) el.inert = !!modal && el !== modal;
  root.classList.toggle('any-open', open.length > 0);
  for (const [cls, el] of [['fin', finishes], ['rooms-open', rooms], ['spec-open', spec], ['help-open', help]]) root.classList.toggle(cls, open.includes(el));
  const top = $('top'), price = $('price'), last = mode() === 'wide';  // the price pill sits left on phones, right when wide (3.2 to 3.4)
  if ((top.lastElementChild === price) !== last) { const had = document.activeElement === price; top[last ? 'append' : 'prepend'](price); if (had) price.focus(); }
  if (!V) return;
  const s = [finishes, rooms].find((el) => open.includes(el));  // the room stays in the middle of what is left visible (5.2)
  if (!s) V.setShift(0, 0);
  else if (mode() === 'portrait') V.setShift(0, s.offsetHeight / 2);
  else V.setShift((s === finishes ? 1 : -1) * (s.offsetWidth + 16) / 2, 0);
}
function openIt(el) {
  if (open.includes(el)) return;
  if (el === finishes) closeIt(rooms);
  if (el === rooms) closeIt(finishes);
  if (el !== hint) closeIt(hint);  // the card would lie over the sheet
  if (el === help) { closeIt(finishes); closeIt(rooms); }  // help is see-through
  el._from = document.activeElement;
  if (el === hint) el._at = { turned: V.state.turned, walked: V.state.walked };
  show(el);
  layout();
  if (el === finishes) {  // 5.4: the alternatives shown here start loading as soon as the sheet opens
    for (const g of options.groups) if (g.stops.includes(current.id)) for (const o of g.options) if (!o.base) V.preload(o);
  }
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
  if (open.length) { g.at += dt; return; }  // timers wait while a sheet or card is open
  const seen = (store.get('nudgesSeen') ?? '').split(',');
  if (g.phase === 'look') {
    if (s.turned - g.turned >= 30 || (seen.includes('look') && nudge !== 'look')) { hideNudge(); Object.assign(g, { phase: 'walk', at: now, walked: s.walked }); }
    else if (!nudge && now - g.at > 8000) showNudge('look');
  } else if (s.walked - g.walked >= 1 || (seen.includes('walk') && nudge !== 'walk')) { hideNudge(); g.phase = null; }
  else if (!nudge && now - g.at > 8000) showNudge('walk');
}
function setControls(c) { controls = c; store.set('controls', c); V.state.controls = c; render(); }

// --- events ---------------------------------------------------------------------------------
document.addEventListener('click', (e) => {
  const on = (sel) => e.target.closest(sel);
  let b;
  if ((b = on('[data-lang]'))) setLang(b.dataset.lang);
  else if ((b = on('[data-furnished]'))) furnish(b.dataset.furnished === '1', b);
  else if ((b = on('[data-close]'))) closeIt(b.closest('.sheet, .modal, .card'));
  else if ((b = on('.tile'))) { const [gid, oid] = b.dataset.key.split(':'); const g = options.groups.find((x) => x.id === gid); choose(g, g.options.find((o) => o.id === oid)); }
  else if ((b = on('[data-see]'))) {  // close, go to the group's first stop and face its surface
    const g = options.groups.find((x) => x.id === b.dataset.see), s = stops.find((x) => x.id === g.stops[0]), f = focusOf(g, s.id);
    closeIt(finishes);
    V.glideTo({ x: s.pos[0], y: s.pos[1], yaw: f ? Math.atan2(f[1] - s.pos[1], f[0] - s.pos[0]) * 180 / Math.PI : s.yaw, pitch: f ? Math.atan2(f[2] - eye, Math.hypot(f[0] - s.pos[0], f[1] - s.pos[1])) * 180 / Math.PI : s.pitch });
  } else if ((b = on('[data-stop]'))) { closeIt(rooms); V.goToStop(stops.find((s) => s.id === b.dataset.stop)); }
  else if ((b = on('#prev, #next'))) { const s = neighbour(b.id === 'next' ? 1 : -1); if (s) V.goToStop(s); }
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
$('reset').addEventListener('click', () => V.goToStop(current));
$('hintOk').addEventListener('click', () => closeIt(hint));
$('hintAlt').addEventListener('click', () => setControls(controls === 'alt' ? 'default' : 'alt'));
$('alt').addEventListener('click', () => setControls(controls === 'alt' ? 'default' : 'alt'));
$('toEntrance').addEventListener('click', () => { closeIt(help); V.goToStop(stops.find(avail)); });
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
  if (e.key === 'Escape') { const top = open.at(-1); if (top && top !== lost) closeIt(top); return; }
  if (open.some((el) => el.matches('.modal, #lost'))) return;
  const k = e.key.toLowerCase();
  if (k === 'f') toggle(finishes);
  else if (k === 'm') { if (mode() === 'wide') $('map').classList.toggle('off'); else toggle(rooms); }
  else if (k === 'h' || k === '?') openIt(help);
  else if (k === 'r') V.goToStop(current);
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
