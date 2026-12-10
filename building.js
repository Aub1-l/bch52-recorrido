// The building round flat 201, as viewer.js uses it: the shared areas and their loading, the visitor's height, the doors, and walks across
// floors. The rules are in floors.js, stairs.js, doors.js and loading.js. Until an area is drawn, every way into it is a wall, so the flat
// alone walks exactly as it does without the building. The tour is split into zones (Aubin, 2 Dec 2026): each flat, the halls with the
// stairs ('core'), and the car park. Only one is drawn at a time; a button at a zone's door takes the visitor across (enter()).
import { centre, drawDoor, frost, hang, headroom, panel, readArea } from './areas.js';
import { addDoors, beyond, updateDoors, waits } from './doors.js';
import * as F from './floors.js';
import { makePush, tapped } from './limits.js';
import { placeAt } from './places.js';
import { legs, settle, slower, startWalk, stepWalk, still, walkLeg } from './stairs.js';

export const HOME = '201';   // the flat whose floor is height 0 in the scene; everything else is lifted or lowered to fit
const LABEL = 1.55;          // metres up to a flight's label: where a stair walk ends, it shows in a level view, clear of the bottom bar (2.5, tools/labels.test.mjs)
const LOOKS = { parking: 'S_pb_hall_glass_panel' };   // the glass that looks onto an area: opaque until that area is drawn
// What stands in for real parts of the building: hidden while any of its areas is drawn. Both stand in the same place (SCENE-CONTRACT.md 8).
const STANDS_FOR = new Map([['backdrop_wall', ['core', 'facade']]]);
const RETRY = 2000;
const AHEAD = 2.5, TOWARD = Math.cos(Math.PI / 3);   // a zone's files are fetched ahead within this many metres of its door, heading at it
const areas = new Map(), parts = new Map(), gait = still();   // areas: id -> { id, lit, data, model, state: 'known' | 'loading' | 'ready' | 'failed', work, covers }
// flats: id -> { id, path, z, level, door, link, test, rooms, first, walls, group, state: 'known' | 'loading' | 'ready' | 'failed', work, gen }.
// HOME's rooms are viewer.js's own (`walls`, the world); every other flat has its own list and a group lifted to its height.
const flats = new Map();
let v, net, base = 0, k = 0, place = HOME, was = null;
let zone = HOME, turn = 0;   // the zone that is drawn, and how many times enter() was called (an older one gives up)
const fetched = new Set();   // the zones whose files were fetched ahead
let auto = null;      // { walk, door, end }: a walk the visitor doesn't steer
const push = makePush();

export function begin(viewer) { v = viewer; build(); }
function build() {
  const data = [...areas.values()].map((a) => a.data), own = (id) => data.find((a) => a.flats?.[id])?.flats[id], flat = own(HOME), old = net;
  base = flat?.z ?? 0;
  const floors = { [HOME]: { z: 0, level: '1', ...flat, rooms: v.walls } };
  // S writes each flat's height, door and link in core.json. Where it hasn't yet, the manifest's entry (made from 01-trace, marked test) stands in.
  const stand = { area: 'flats', links: [], doors: [] }, written = new Set(data.flatMap((a) => (a.doors ?? []).map((d) => d.id)));
  for (const f of flats.values()) if (f.id !== HOME) {
    const o = own(f.id), z = o?.z ?? f.z;
    if (!Number.isFinite(z)) continue;   // nowhere to put it: its door stays shut
    floors[f.id] = { level: f.level, ...o, z, rooms: f.walls };
    f.group.position.y = z - base;
    if (!written.has(f.id) && f.door && f.link) { stand.doors.push({ ...f.door, id: f.id }); stand.links.push({ ...f.link, door: f.id }); }
  }
  const all = stand.doors.length ? [...data, stand] : data;
  net = F.makeNet(all, floors);
  for (const a of areas.values()) net.shut.add(a.id);
  for (const id of Object.keys(floors)) net.shut.add(id);
  net.lastDoor = old?.lastDoor;
  addDoors(net, all, old?.doors);
}

// --- the flats ------------------------------------------------------------------------------
// list: [{ id, path, z, level, door, link, test, rooms, first }] from ui.js, one for each flat of manifest.json whose own manifest and
// stops arrived (a flat whose files are missing is not in the tour: its door stays shut). rooms: its room ids, nearest the door first.
export function setFlats(list) {
  for (const f of list) if (f.id !== HOME && !flats.has(f.id)) {
    const group = new v.THREE.Group();
    group.name = `flat ${f.id}`; group.userData.flat = f.id;
    v.world.add(group);
    flats.set(f.id, { ...f, walls: [], group, state: 'known', gen: 0 });
  }
  build();
}
export const flatIds = () => [HOME, ...flats.keys()];
export const keyOf = (flat, room) => (flat === HOME || !flat ? room : `${flat}/${room}`);   // a room's id in viewer.js: HOME's own ids stay as they are
export const flatOf = (key) => (key.includes('/') ? key.slice(0, key.indexOf('/')) : HOME);
export const roomOf = (key) => key.slice(key.indexOf('/') + 1);
export const dirOf = (key) => flats.get(flatOf(key))?.path ?? '';   // the folder its files are in
export const wallsOf = (key) => flats.get(flatOf(key))?.walls ?? v.walls;
export const groupOf = (key) => flats.get(flatOf(key))?.group ?? v.world;
// Where a flat's objects are looked up by name: the names repeat from flat to flat. HOME's are in the world, outside the other flats' groups.
function scope(id) {
  const f = flats.get(id);
  if (f) return f.group;
  return { getObjectByName: (name) => { for (const c of v.world.children) if (!c.userData.flat) { const o = c.getObjectByName(name); if (o) return o; } return undefined; } };
}
export const find = (flat, name) => scope(flat).getObjectByName(name);
export const materialsOf = (key) => flats.get(flatOf(key))?.materials;
export const manifestOf = (flat) => flats.get(flat)?.manifest;
export const firstOf = (flat) => flats.get(flat)?.first;
export const pathOf = (flat) => flats.get(flat)?.path ?? '';
export const liftOf = (flat) => flats.get(flat)?.group.position.y ?? 0;   // how far its floor is above HOME's in the scene
export const gen = (id) => (flats.get(id) ?? homeFlat).gen;   // how many times it was taken out: a room that arrives after that is dropped

// The rest of a flat, after its first room: one room at a time, while the flat is still wanted.
async function rest(f) {
  const gen = f.gen;
  for (const room of f.rooms.slice(1)) {
    if (f.gen !== gen) return;
    await v.loadRoom(keyOf(f.id, room)).catch(() => v.loadRoom(keyOf(f.id, room))).catch((err) => console.warn(err));   // one retry, then the stop stays "Próximamente"
  }
}
function loadFlat(f, onBytes) {
  if (f.walls.length) return Promise.resolve(true);
  if (f.state === 'loading') return f.work;
  f.state = 'loading';
  v.notify(f.id, 'loading');
  const gen = f.gen, first = () => v.loadRoom(keyOf(f.id, f.first), onBytes);
  f.work = first().catch(() => new Promise((r) => setTimeout(r, RETRY)).then(first)).then(() => {
    if (f.gen !== gen) return false;   // taken out while it loaded
    f.state = 'ready';
    v.notify(f.id, 'ready');
    rest(f);
    return true;
  }, (err) => { console.warn(err); if (f.gen === gen) failed(f, f.id); return false; });   // left while it loaded: nothing to say
  return f.work;
}

// --- loading ---------------------------------------------------------------------------------
// The floors, links and doors of every area: a few KB, read once, before any model (UI-SPEC-BUILDING 5.2). list = manifest.areas.
export async function know(list) {
  for (const a of list.filter((o) => !areas.has(o.id))) {   // "try again" on the first screen keeps what is here
    const data = await v.json(`scene/${a.id}.json`).catch(() => v.json(`scene/${a.id}.json`)).catch((err) => console.warn(err));   // without it, its doors stay shut
    if (data) areas.set(a.id, { ...a, data, state: 'known', covers: [] });
  }
  if (areas.size) build();
}
export const areasLoading = () => Promise.allSettled([...areas.values()].filter((a) => a.state === 'loading').map((a) => a.work));
export const built = () => areas.size > 0;
export const status = (id) => areas.get(id)?.state ?? (id === HOME ? (v.walls.length && !net.shut.has(HOME) ? 'ready' : homeFlat.state !== 'known' ? homeFlat.state : net.shut.has(HOME) ? 'known' : 'ready')
  : flats.has(id) ? (flats.get(id).walls.length ? 'ready' : flats.get(id).state) : undefined);
export const areaOf = (floor) => net.floors.get(floor)?.area;

// Loads an area's model, once: one try more after 2 s, then 'failed' until load() is called again. Resolves to true when it is drawn.
const home = [];      // jumps that wait for the flat's first room, after a link to a shared area
export function load(id, onBytes) {
  if (id === HOME) return net.shut.has(HOME) ? new Promise((r) => home.push(r)) : Promise.resolve(true);
  if (flats.has(id)) return loadFlat(flats.get(id), onBytes);
  const a = areas.get(id);
  if (!a || a.state === 'ready') return Promise.resolve(!!a);
  if (a.state === 'loading') return a.work;
  a.state = 'loading';
  v.notify(id, 'loading');
  const gen = a.gen ??= 0, read = () => readArea(v, a, a.data, onBytes).finally(() => v.forget(`scene/${id}`));
  a.work = read().catch(() => new Promise((r) => setTimeout(r, RETRY)).then(read)).then((model) => {
    if (a.gen !== gen) { dispose(model); return false; }   // its zone was left while it loaded
    open(a, model);
    return true;
  }, (err) => {
    console.warn(err);
    if (a.gen === gen) failed(a, id);
    return false;
  });
  return a.work;
}
function failed(a, id) {
  const waited = waitingFor()?.id === id, of = (d) => d.link.pair.some((f) => f.area === id);
  a.state = 'failed';
  for (const d of net.doors.values()) if (of(d)) d.asked = d.wanted = false;   // nobody waits for a door that won't open
  v.notify(id, 'failed', waited);
}
// HOME when the visitor comes to it from another zone (ui.js loads it at the start): its first room, then the rest, as for any other flat.
const homeFlat = { id: HOME, gen: 0, state: 'known' };
function loadHome(onBytes) {
  if (v.walls.length) return Promise.resolve(true);
  if (homeFlat.state === 'loading') return homeFlat.work;
  const rooms = v.homeRooms(), gen = homeFlat.gen, first = () => v.loadRoom(rooms[0], onBytes);
  Object.assign(homeFlat, { state: 'loading', rooms, first: rooms[0] });
  v.notify(HOME, 'loading');
  homeFlat.work = first().catch(() => new Promise((r) => setTimeout(r, RETRY)).then(first)).then(() => {
    if (homeFlat.gen !== gen) return false;
    homeFlat.state = 'ready';
    v.notify(HOME, 'ready');
    rest(homeFlat);
    return true;
  }, (err) => { console.warn(err); if (homeFlat.gen === gen) failed(homeFlat, HOME); return false; });
  return homeFlat.work;
}
function open(a, model) {
  model.position.y = -base;
  v.world.add(model);
  Object.assign(a, { model, state: 'ready' });
  hangLifts(a, model);
  net.shut.delete(a.id);
  for (const undo of a.covers.splice(0)) undo();   // only now: the panel goes when there is floor behind it
  cover();
  standIns();
  v.notify(a.id, 'ready');
}
// --- zones (Aubin, 2 Dec 2026) -------------------------------------------------------------------
// Where the visitor arrives across a zone's door: 0.8 m past its middle, facing the door in a hall, and facing in elsewhere.
export function across(l, to) {
  const s = l.pair[1] === to ? 1 : -1, n = [l.n[0] * s, l.n[1] * s], x = (l.a[0] + l.b[0]) / 2 + n[0] * 0.8, y = (l.a[1] + l.b[1]) / 2 + n[1] * 0.8;
  const into = Math.atan2(n[1], n[0]) * 180 / Math.PI;
  return { floor: to.id, x, y, yaw: to.area === 'core' ? into + 180 : into, pitch: 0 };
}
export const zoneDoors = () => net.links.filter((l) => l.pair[0].area !== l.pair[1].area && (!l.door || net.doors.has(l.door)));   // for the tests
// A zone is a flat (its id), the halls with the stairs ('core') or the car park ('parking'): the area its floors belong to.
export const zoneOf = (floor) => net.floors.get(floor)?.area;
export const current = () => zone;
export function startZone(id) { zone = id; }   // ui.js: the zone the first screen loads
const drawn = (id) => (id === HOME ? v.walls.length > 0 || homeFlat.state === 'loading' : flats.has(id) ? flats.get(id).walls.length > 0 || flats.get(id).state === 'loading'
  : ['ready', 'loading'].includes(areas.get(id)?.state));
// Takes the zone that is drawn out of memory and loads `id`: called behind the black of the travel card, never in view. Resolves to true once
// the new zone's first part is drawn; false if it failed, or if another enter() came after this one.
export async function enter(id, onBytes) {
  const mine = ++turn;
  stop();
  for (const old of [HOME, ...flats.keys(), ...areas.keys()]) if (old !== id && drawn(old)) takeOut(old);
  zone = id;
  const ok = await (id === HOME ? loadHome(onBytes) : flats.has(id) ? loadFlat(flats.get(id), onBytes) : load(id, onBytes));
  return ok && mine === turn;
}
// Everything of one zone: models, textures, lightmaps, probes, mirrors, closets (viewer.js unload), and its walk map, so its floors are walls.
function takeOut(id) {
  const f = flats.get(id) ?? (id === HOME ? homeFlat : null), a = areas.get(id);
  if (f) {
    f.gen++;
    f.state = 'known';
    v.unload(id);
    (id === HOME ? v.walls : f.walls).length = 0;
    parts.delete(id);   // its leaf went with its living room
  } else if (a) {
    a.gen = (a.gen ?? 0) + 1;
    for (const b of areas.values()) for (const undo of b.covers.splice(0)) undo();   // the glass is put back before its model goes
    for (const [floor, e] of liftDoors) if (e.area === id) liftDoors.delete(floor);   // its lift's leaves go with it: shut when it comes back
    if (a.model) dispose(a.model);
    Object.assign(a, { model: null, state: 'known' });
  }
  net.shut.add(id);
  for (const b of areas.values()) for (const undo of b.covers.splice(0)) undo();   // cover() puts back what is still needed
  for (const undo of doorPanels.splice(0)) undo();
  cover();
  standIns();
}
function dispose(model) {
  model.removeFromParent();
  model.traverse((o) => {
    if (!o.isMesh) return;
    o.geometry.dispose();
    for (const m of [].concat(o.material)) {
      for (const t of ['map', 'lightMap', 'envMap', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap', 'alphaMap']) m[t]?.dispose();
      m.dispose();
    }
  });
}
// The files of a zone's first part, fetched into the browser's cache only, when the visitor walks at its door (no data saver, no slow link).
function ahead(p) {
  const f = net.floors.get(p.floor), speed = Math.hypot(p.dx, p.dy);
  if (!f || speed < 1e-6 || v.slow?.()) return;
  for (const l of f.links) {
    const to = l.pair[l.pair[0] === f ? 1 : 0].area;
    if (to === f.area || fetched.has(to) || !(flats.has(to) || to === HOME || areas.has(to))) continue;
    const [x, y] = [(l.a[0] + l.b[0]) / 2 - p.x, (l.a[1] + l.b[1]) / 2 - p.y], far = Math.hypot(x, y);
    if (far > AHEAD || (far > 1e-6 && (x * p.dx + y * p.dy) / (speed * far) < TOWARD)) continue;
    fetched.add(to);
    v.prefetch(to, areas.get(to));
  }
}
// One area's files at once, as ahead() fetches them: into the browser's cache only, once, not with data saver or on a slow link. Nothing is
// drawn, decoded or kept, and a failure says nothing: its button then loads it as before. ui.js: the lift hall after a car park start inside
// the website (Aubin, 10 Dec 2026: "okay do that").
export function fetchZone(id) {
  if (fetched.has(id) || areas.get(id)?.state !== 'known' || v.slow?.()) return null;
  fetched.add(id);
  return v.prefetch(id, areas.get(id));
}
export const fetchedAhead = () => [...fetched];   // for the tests

// What stands in for an area that isn't drawn, as seen from one that is: a panel across each open doorway, and opaque glass.
function cover() {
  for (const l of net.links) {
    if (l.door || !l.pair.some((f) => areas.get(f.area)?.state === 'ready')) continue;
    const f = l.pair.find((g) => net.shut.has(g.area)), to = areas.get(f?.area);
    if (!f || !to || to.covers.some((c) => c.link === l)) continue;
    const here = l.pair.find((g) => g !== f), z = F.plane(here, (l.a[0] + l.b[0]) / 2, (l.a[1] + l.b[1]) / 2);
    let mesh = null;
    try { mesh = panel(v, l, z - base, headroom(v, areas.get(here.area).model, l, z)); v.world.add(mesh); } catch (err) { console.warn(err); }   // the link is a wall either way
    to.covers.push(Object.assign(() => { mesh?.geometry.dispose(); mesh?.material.dispose(); mesh?.removeFromParent(); }, { link: l, mesh }));
  }
  // A flat's front door seen from the hall: S's shut door, or where it has none (201: ASSUMPTION, until S adds one), a panel made like them
  const look = v.world.getObjectByName('S_hall_1_door_202');   // else the plaster of the other panels
  for (const l of net.links) {
    const flat = l.door && l.pair.find((g) => net.shut.has(g.area) && (flats.has(g.area) || g.area === HOME)), hall = flat && l.pair.find((g) => g !== flat);
    if (!flat || areas.get(hall.area)?.state !== 'ready' || areas.get(hall.area).model.getObjectByName(`S_${hall.id}_door_${flat.id}`)) continue;
    const z = F.plane(hall, (l.a[0] + l.b[0]) / 2, (l.a[1] + l.b[1]) / 2);
    let mesh = null;
    try {
      mesh = panel(v, l, z - base, 2.4);
      if (look?.material) { mesh.material.dispose(); mesh.material = look.material.clone(); mesh.material.side = v.THREE.DoubleSide; }
      mesh.name = `door panel ${flat.id}`;
      v.world.add(mesh);
    } catch (err) { console.warn(err); }
    doorPanels.push(() => { mesh?.geometry.dispose(); mesh?.material.dispose(); mesh?.removeFromParent(); });
  }
  for (const [id, name] of Object.entries(LOOKS)) {
    const to = areas.get(id), o = to && net.shut.has(id) && v.world.getObjectByName(name);
    if (o?.isMesh && !to.covers.some((c) => c.glass)) to.covers.push(Object.assign(frost(v, o), { glass: true }));
  }
}
const doorPanels = [];
export function standIns() {   // after a room or an area is added, or a zone is taken out
  v.world.traverse((o) => { const real = STANDS_FOR.get(o.name); if (real) o.visible = !real.some((id) => status(id) === 'ready'); });
}
// The area the visitor is waiting for: an open doorway to it within 2.5 m while it loads (or failed), or its front door, asked for or walked
// at. { id, door } or null. With zones (Aubin, 2 Dec 2026) an open doorway into another zone, as from the car park to its hall, is crossed by
// that zone's button behind the travel card: nothing loads it in place, so it is waited for only once it is loading (a stuck "Cargando").
export function waitingFor() {
  const f = net.floors.get(v.pose.floor);
  for (const l of f.links) if (!F.drawn(net, l) && F.drawn(net, { pair: [f] })) {
    const id = l.pair.find((g) => g !== f).area, d = net.doors.get(l.door), far = F.distance(l.a, l.b, v.pose.x, v.pose.y);
    if (l.door ? d && (d.asked || d.wanted) : far <= 2.5 && ['loading', 'failed'].includes(status(id))) return { id, door: !!l.door };
  }
  return null;
}
export const covers = (id) => areas.get(id)?.covers ?? [];   // for the tests

// --- where the visitor is -------------------------------------------------------------------
export const z = (p = v.pose) => F.height(net, p.floor, p.x, p.y) - base;
export const walkable = (x, y, floor = v.pose.floor) => F.stands(net, { floor, x, y });
export const ground = () => F.world(net, v.pose.floor);   // what walk.js needs to plan on the visitor's own floor
export const standing = (p) => F.standing(net, p.floor, p.x, p.y);
export function where() { place = placeAt(net, v.pose, place); return net.floors.get(place); }
export const network = () => net;
export const altitude = (p = v.pose) => F.height(net, p.floor, p.x, p.y);   // in building metres
// The levels the lift serves, as far as the area files say: [{ floor, level }]. A hall without an entry has no lift to offer.
export const lifts = () => [...areas.values()].flatMap((a) => a.data.lift ?? []).map((l) => ({ floor: l.floor, level: net.floors.get(l.floor)?.level })).filter((l) => l.level);

// --- moving ---------------------------------------------------------------------------------
export const pace = (d, dt) => slower(d, dt, k);
export const quick = (p = v.pose) => (net.floors.get(p.floor)?.area === 'parking' ? 2 : 1);   // the car park: every movement twice as fast (Aubin, 2 Dec)
export function step(body, dx, dy, now) {
  if (!waits(net, body.floor, [body.x, body.y], [body.x + dx, body.y + dy])) F.step(net, body, dx, dy, now);
}
export const walking = () => !!auto;
export function stop() {
  if (auto?.door) auto.door.asked = false;
  auto = null;
}
export const freeView = () => { if (auto) auto.walk.look = false; };   // dragging takes over the view; the walk carries on
function go(walk, end, door = null) {
  stop();
  if (v.reduced.matches) return v.cut({ ...v.pose, floor: end.floor, x: end.x, y: end.y });
  if (door) door.asked = true;
  auto = { walk, door, end };
}

// A tapped spot. False: it lies on the flat's own floor, and viewer.js walks there as it always has.
export function walkTo(spot) {
  if (spot.floor === v.pose.floor && net.floors.get(spot.floor).space !== 'comun') return false;
  stop();
  const path = F.way(net, v.pose, spot);
  if (path) go(startWalk(net, v.pose, path), spot);
  return true;
}
export function through(d) {   // a tap on a door. A zone's door stays shut, and a tap anywhere on it crosses as its button does (Aubin, 2 Dec)
  const side = d.link.pair.find((f) => f.id === v.pose.floor), other = side && d.link.pair.find((f) => f !== side);
  if (other && other.area !== side.area) return v.cross(across(d.link, other), other.area);
  if (!F.drawn(net, d.link)) return;
  const to = beyond(d, v.pose.floor), end = F.standing(net, to.floor, to.x, to.y, 1.25, true), path = end && F.way(net, v.pose, end, true);
  if (path) go(startWalk(net, v.pose, path), end, d); else d.asked = false;
}
function climb(leg) {
  const walk = walkLeg(net, v.pose, leg);
  if (walk) go(walk, leg.end);
}

// One frame, after viewer.js has moved the visitor. want = the step the keys asked for, even if something stopped it, or null; tapped =
// the flat's own glide to a tapped spot is running (jumps to a stop don't open doors). True: draw again.
export function frame(dt, now, want, tapped) {
  const p = v.pose, floor = p.floor;
  if (v.walls.length) { net.shut.delete(HOME); for (const r of home.splice(0)) r(true); }
  for (const f of flats.values()) if (f.walls.length && net.shut.has(f.id)) { net.shut.delete(f.id); standIns(); }
  if (auto) {
    const state = stepWalk(net, auto.walk, p, dt * quick(p), now, (a, b) => waits(net, p.floor, a, b));
    if (state === 'done' || state === 'blocked') stop();
  }
  k = settle(gait, F.climbing(net, p) ? 1 : 0, now);
  const [dx, dy] = want ?? (was && (auto || tapped) ? [p.x - was.x, p.y - was.y] : [0, 0]);
  was = { x: p.x, y: p.y };
  if (areas.size) ahead({ ...p, dx, dy });   // nothing loads by walking: another zone only behind the travel card
  const edge = push(now, limits(), p, want);
  if (edge) v.edge(edge);
  updateDoors(net, { ...p, z: z() + base, dx, dy }, dt, {
    ready: (d) => F.drawn(net, d.link),
    instant: v.reduced.matches,
    seen: (d) => [d.hinge, d.shut, d.open].some((q) => v.screen(q[0], q[1], d.link.pair[0].z - base + 1)),
  });
  let changed = floor !== p.floor;
  for (const d of net.doors.values()) if (F.drawn(net, d.link)) {
    if (!parts.has(d.id)) parts.set(d.id, hang({ ...v, world: scope(d.id) }, d));   // the leaf is in the flat's own model
    changed = drawDoor(parts.get(d.id), d) || changed;
  }
  return slideLifts(dt) || changed;
}

// A flat that is in the tour has a door where the hall says "not in the tour" (edge.flat): that limit goes.
const mid = ([a, b]) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const entered = (l) => l.message === 'edge.flat' && net.links.some((k) => k.door && k.pair.some((f) => f.id === l.floor) && Math.hypot(...[0, 1].map((i) => mid(l.line)[i] - mid(k.edge)[i])) < 0.2);
const limits = () => [...areas.values()].flatMap((a) => (a.state === 'ready' ? a.data.limits ?? [] : [])).filter((l) => !entered(l));
export const edgeAt = (x, y) => tapped(limits(), v.pose.floor, [v.pose.x, v.pose.y], [x, y]);   // the limit a tap at (x, y) meets, or null

// --- taps and labels ------------------------------------------------------------------------
export function spotAt(hit) {   // where a tap on this ray hit leads, with the height of its floor ring in the scene, or null
  const spot = F.aim(net, v.pose, { x: hit.point.x, y: -hit.point.z, z: hit.point.y + base, down: hit.face?.normal.y < -0.5 });
  return spot && { ...spot, z: spot.z - base };
}
const beside = (d) => d.link.pair.some((f) => f.id === v.pose.floor);
const tops = new WeakMap();   // an object -> the height of its top in the scene, measured once from its geometry
function topOf(o) {
  if (!tops.has(o)) {
    const p = new v.THREE.Vector3();
    let hi = -Infinity;
    o.updateWorldMatrix(true, true);
    o.traverse((m) => { const at = m.geometry?.attributes.position; for (let i = 0; i < (at?.count ?? 0); i++) hi = Math.max(hi, p.fromBufferAttribute(at, i).applyMatrix4(m.matrixWorld).y); });
    tops.set(o, hi);
  }
  return tops.get(o);
}
// How high above its floor a tap on a shut door counts: as high as what closes the doorway on the visitor's side is drawn. In a hall, S's
// door (2.40) or the panel that stands in for it; in the flat, its leaf (the first of core.json doors[].objects), hung or not: with the
// halls out of memory there is no hung part. Nothing drawn there: no height (code review 14, A5).
function doorHeight(d) {
  const f = v.pose.floor, o = net.floors.get(f)?.area === 'core' ? v.world.getObjectByName(`S_${f}_door_${d.id}`) ?? v.world.getObjectByName(`door panel ${d.id}`) : scope(d.id).getObjectByName(d.objects?.[0]);
  return o ? topOf(o) + base - d.link.pair[0].z : 0;
}
export function doorAt(hit) {
  if (!hit) return null;
  for (const d of net.doors.values()) if (beside(d)) {
    const part = parts.get(d.id), up = hit.point.y + base - d.link.pair[0].z;   // a shut door: anything in its doorway counts, because the panel on 201's hall side is still part of the frame
    if (d.state === 'shut' && up > 0.05 && F.distance(d.link.a, d.link.b, hit.point.x, -hit.point.z) < 0.12 && up < doorHeight(d)) return d;
    for (let o = hit.object; o && part; o = o.parent) if (o === part.pivot || part.hide.includes(o)) return d;
  }
  return null;
}
// What the labels offer here (UI-SPEC-BUILDING 2.5), within 3 m: { id, key, vars, up, busy, x, y, z, go }.
export function ways() {
  const { x, y, floor } = v.pose, f = net.floors.get(floor), out = [];
  // A zone's door, or the car park's opening (Aubin, 2 Dec 2026): a button that takes the visitor across, behind the travel card
  for (const l of f.links) {
    const to = l.pair[l.pair[0] === f ? 1 : 0];
    if (to.area === f.area || (l.door && !net.doors.has(l.door))) continue;
    const key = f.area === 'core' ? (to.area === 'parking' ? 'zone.parking' : 'zone.flat') : f.area === 'parking' ? 'zone.halls' : 'door.hall';
    out.push({ id: `zone ${to.id}`, key, vars: { flat: l.door ?? '' }, x: (l.a[0] + l.b[0]) / 2, y: (l.a[1] + l.b[1]) / 2, z: f.z - base + 1.5, go: () => v.cross(across(l, to), to.area) });
  }
  for (const l of legs(net, floor)) out.push({ id: `to ${l.to}`, key: `stairs.${l.up ? 'up' : 'down'}.${l.to}`, up: l.up, x: l.at[0], y: l.at[1], z: l.at[2] - base + LABEL, go: () => climb(l) });
  const lift = [...areas.values()].flatMap((a) => (a.state === 'ready' ? a.data.lift ?? [] : [])).find((l) => l.floor === floor);
  const door = lift && v.world.getObjectByName(lift.object);
  if (door) {
    const at = liftAt.get(door) ?? liftAt.set(door, centre(v, door)).get(door);
    out.push({ id: 'lift', key: 'lift.label', x: at.x, y: -at.z, z: f.z - base + 1.5, go: () => v.lift() });
  }
  return out.filter((w) => Math.hypot(w.x - x, w.y - y) <= 3);
}
const liftAt = new WeakMap();
export function liftHit(hit) {   // a tap on the lift door of the visitor's own hall
  const lift = [...areas.values()].flatMap((a) => a.data.lift ?? []).find((l) => l.floor === v.pose.floor);
  for (let o = lift && hit?.object; o; o = o.parent) if (o.name.startsWith(lift.object)) return true;   // the line between its two leaves is an object of its own
  return false;
}

// --- the lift's doors (Aubin, 7 Dec 2026: "add an elevator animation when you click on it so it opens") ---------------------------------
// core.json `lifts`: each level's two leaves (children of its lift door's frame), the way each slides open and how far. A tap on the lift
// opens that level's leaves, then the level list shows; a ride arrives with the new level's leaves open, and they slide shut. An area
// without `lifts` (an older core) works as before: the list at once.
const LIFT_MS = 900, LIFT_AWAY = 0.5;   // ms to open or to shut; metres the visitor may move from where they asked before the leaves shut again
const liftDoors = new Map();   // floor -> { floor, area, leaves: [{ o, shut: [x, y, z], axis, travel }], k: 0 shut to 1 open, to, then, from }
let liftJumped = false;        // leaves put at once (reduced motion, or an arrival): one frame to draw
function hangLifts(a, model) {   // the leaves as the model arrives are shut
  for (const l of a.data.lifts ?? []) {
    const leaves = [];
    for (const q of l.leaves ?? []) {
      const o = model.getObjectByName(q.node);
      if (o) leaves.push({ o, shut: [o.position.x, o.position.y, o.position.z], axis: q.axis, travel: q.travel });
      else console.warn(`the lift on ${l.floor}: ${q.node} is not in ${a.id}.glb`);
    }
    if (leaves.length) liftDoors.set(l.floor, { floor: l.floor, area: a.id, leaves, k: 0, to: 0, then: null, from: null });
  }
}
function slide(e, k) {   // position = shut + axis * travel * k, eased in and out
  const s = k * k * (3 - 2 * k);
  e.k = k;
  for (const q of e.leaves) q.o.position.set(...q.shut.map((c, i) => c + q.axis[i] * q.travel * s));
}
function slideLifts(dt) {   // one frame. True while a leaf moves; nothing is drawn again once they rest
  let moved = liftJumped;
  liftJumped = false;
  for (const e of liftDoors.values()) {
    if (e.from && (e.floor !== v.pose.floor || Math.hypot(v.pose.x - e.from.x, v.pose.y - e.from.y) > LIFT_AWAY)) Object.assign(e, { to: 0, then: null, from: null });   // walked away
    if (e.k === e.to) continue;
    slide(e, v.reduced.matches ? e.to : Math.min(1, Math.max(0, e.k + (e.to ? 1 : -1) * dt * 1000 / LIFT_MS)));
    moved = true;
    if (e.k === 1 && e.then) { const then = e.then; e.then = null; then(); }
  }
  return moved;
}
// A tap on the lift, or its label: the leaves of the visitor's level open, then `then` (the level list).
export function liftOpen(then) {
  const e = liftDoors.get(v.pose.floor);
  if (!e) return then();
  Object.assign(e, { to: 1, then, from: { x: v.pose.x, y: v.pose.y } });
  if (v.reduced.matches && e.k !== 1) { slide(e, 1); liftJumped = true; }
  if (e.k === 1) { e.then = null; then(); }
}
export function liftShut(floor = v.pose.floor) {   // the list closed without a level
  const e = liftDoors.get(floor);
  if (!e) return;
  Object.assign(e, { to: 0, then: null, from: null });
  if (v.reduced.matches && e.k) { slide(e, 0); liftJumped = true; }
}
export function liftArrived(floor) {   // behind the travel card, after a ride: that level's leaves open, to slide shut; every other level's shut
  for (const e of liftDoors.values()) { Object.assign(e, { to: 0, then: null, from: null }); slide(e, e.floor === floor && !v.reduced.matches ? 1 : 0); }
  liftJumped = true;
}
// Where a ride to this level ends: core.json lifts[].arrive (1.10 m in front of the door, facing the hall), where the visitor can stand.
// null: no such point, and the ride ends at the hall's stop, as before.
export function liftArrival(floor) {
  const a = [...areas.values()].flatMap((x) => x.data.lifts ?? []).find((l) => l.floor === floor)?.arrive;
  return a && F.stands(net, { floor, x: a.x, y: a.y }) ? { x: a.x, y: a.y, yaw: a.facing ?? 0, pitch: 0 } : null;
}
export const liftState = (floor = v.pose.floor) => { const e = liftDoors.get(floor); return e ? { k: e.k, to: e.to } : null; };   // null: no leaves to move
