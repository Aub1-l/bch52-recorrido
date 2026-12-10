// BCH52 tour, the 3D side: loads rooms as SCENE-CONTRACT.md describes, walks, swaps finishes.
// No text and no layout here; ui.js draws the interface and calls the functions exported below.
// Plan coordinates are flat.json metres: three.js position = (x, height, -y); yaw 0 = +x, counterclockwise toward +y.
// THREE is a minified bundle holding only the names this file uses: after using a new one,
// run tools/build-vendor.sh again.
import * as THREE from './vendor/three-0.187.0/three.min.js';
import { clear as straight, route } from './walk.js';
import * as B from './building.js';
import { fitFov } from './embed.js';
import { pick } from './labels.js';

const DEG = Math.PI / 180;
const PITCH = [-70, 60];
const ZOOM = 2;                    // the most a photo can be magnified (UI-SPEC-BUILDING 1.8): a start value, to be judged with the real photos
const STEP = ZOOM ** (1 / 4);      // one press of + or -, and one notch of the wheel
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const $ = (id) => document.getElementById(id);

export const pose = { floor: B.HOME, x: 0, y: 0, yaw: 0, pitch: 0 };  // live camera, read by the mini-map
export const state = {
  controls: 'default',   // or 'alt': touch drags walk, taps turn (UI-SPEC 4.1)
  turned: 0, walked: 0,  // degrees and metres so far, for the hint card and the nudges
  dragging: false,
  current: null,         // id of the stop the camera is at: it gets no marker
  furnished: true,       // false while the flat is shown without its loose furniture (setFurnished)
  rooms: new Set(),      // ids of the rooms loaded so far
  visible: new Set(),    // ids of the stops whose marker shows
  ways: [],              // the labels of doors and flights that show (building.js ways())
  hint: false,           // pulse a floor ring ahead of the camera (walk nudge)
  onFrame: null, onLost: null, onStop: null, onTap: null, onPhoto: null, onZoom: null,
};

let canvas, old, renderer, camera, manifest, eye, stops = [];
const scene = new THREE.Scene();
const world = new THREE.Group();   // everything a ray can hit
const walls = [];                  // the _room.json of each loaded room
const byName = new Map();          // glTF material name -> the materials carrying it
const chosen = new Map();          // group id -> { group, option, maps }
const ray = new THREE.Raycaster();
const shown = (hit) => { for (let o = hit.object; o; o = o.parent) if (!o.visible) return false; return true; };  // rays also hit hidden objects
const DENSE = 1200;                // triangles: a mesh above this (cushions, bedding, plants) is left out of pointer rays, which have no acceleration structure
const v3 = new THREE.Vector3();
let dirty = true, drawn = '', glide = null, last = 0, lastMarkers = 0;
let photo = null;                  // the photo views (views.js), once the tour has started and if there are any
let closet = null;                 // the laundry closets that open (closet.js), after the first load and if there are any
let asked = null, why = 'walk';    // the stop whose photo the visitor asked for, as { stop, by }; what last changed the photo: 'walk', 'button' or 'state'
let lift = -1e9, photoState = 'live';
let zoom = 1, zooming = null;      // how much the photo is magnified, and how that is changing: { from, to, t, s (seconds), key }
let view = false, faded = -1e9, shot = 1;  // what shows (zoomFrame), when the crossfade over it ends, and the zoom of its old frame
let pinch = null, stale = false;   // two fingers { ids, d, z } or a Safari trackpad { z }; stale: this scroll began before the photo opened or closed
const dressed = [];                // one per loaded room: what the furnished / unfurnished switch changes (setFurnished)
let furnished = true;
const mirrors = [];                // { live, still, at, n }: the planar reflection, the probe-lit mesh it stands in for, centre and normal
export const stats = { rayMs: 0, drawMs: 0, triangles: 0, calls: 0 };  // last pointer ray and last frame, for measuring (not shown)
const shift = { x: 0, y: 0, from: [0, 0], to: [0, 0], t0: -1e9 };

export const { walkable, built, where, know, load, status, areaOf, network, altitude, waitingFor, edgeAt, lifts, standing, areasLoading, flatIds, keyOf, gen, zoneOf, current, enter, startZone, zoneDoors, fetchedAhead, liftOpen, liftShut, liftArrived, liftArrival, liftState, fetchZone } = B;
// The other flats of the tour, from ui.js: their files' hashes join the manifest's, so address() finds them (UI-SPEC-BUILDING 3, 5).
export function setFlats(list) {
  for (const f of list) for (const [path, hash] of Object.entries(f.manifest.files ?? {})) (manifest.files ??= {})[f.path + path] = hash;
  B.setFlats(list.map((f) => ({ ...f, materials: f.manifest.materials ?? {} })));
}

// A file's address with the hash of its own content (manifest.json `files`, written by tools/manifest.py), so a browser never mixes an
// old file with new ones and fetches again only what changed.
export const address = (path) => (manifest?.files?.[path] ? `${path}?v=${manifest.files[path]}` : path);

// Called when the tour starts, so the first load carries none of it.
export async function showPhotos() {
  if (!manifest.views || photo) return;
  const { photos } = await import('./views.js');
  photo = await photos(manifest.views, { scene, camera, renderer, reduced, ids: manifest.photos ?? {}, eye });
}
export const photoShown = () => photo && { ...photo.shown, asked: asked?.stop.id ?? null, state: photoState, zoom };  // for the tests
const match = (s, on = furnished, picks = chosen.values()) => (photo && state.rooms.has(s.room) ? photo.match(s, on, picks) : null);
export const hasPhoto = (s) => !!match(s);
export const photoHere = () => stops.find((s) => pose.floor === B.HOME && Math.hypot(s.pos[0] - pose.x, s.pos[1] - pose.y) < 0.5 && match(s)) ?? null;
function ask(stop, by) { closet?.cancel(); asked = { stop, by }; why = 'walk'; }
function unask(how) { if (asked) { asked = null; why = how; } }
// The photo button and P. Returns 'on', 'off' (a photo was showing), 'cancel' (one was loading) or null (no photo here).
export function togglePhoto() {
  if (asked && photoState !== 'live') {
    const showing = photo.shown.opacity > 0;
    unask('button');
    if (glide?.d > 0.005) glide = null;
    return showing ? 'off' : 'cancel';
  }
  const s = photoHere();
  if (!s) return null;
  ask(s, 'button');
  glideTo({ x: s.pos[0], y: s.pos[1] }, { ms: 400, photo: true });
  return 'on';
}
// A choice made under an open photo waits for the photo of the new state, if there is one (views.js prepare).
const prepare = (on, picks) => (asked && photo ? photo.prepare(match(asked.stop, on, picks)) : null);

// --- zoom in photos (UI-SPEC-BUILDING 1.8), never in live 3D ---------------------------------
const covered = () => photo?.shown.opacity > 0;  // some of a photo shows, also while it fades
const zoomable = () => photoState === 'photo' && performance.now() >= faded;
function zoomTo(to, s = 0, key = false) {
  to = to < 1.000001 ? 1 : Math.min(ZOOM, to);  // exactly 1: four steps down can end a hair above it, and the button would stay pressed. No wider: a slow scroll starts with tiny steps
  zooming = s && !reduced.matches ? { from: zoom, to, t: 0, s, key } : null;
  if (!zooming) zoom = to;
}
export function zoomKey(way) { if (zoomable()) zoomTo((zooming?.key ? zooming.to : zoom) * STEP ** way, 0.16, true); }  // quick presses add up
export function zoomButton() { if (zoomable()) zoomTo(zoom > 1 ? 1 : ZOOM, 0.24); }
// Once a frame, after the photo's own step, so its fade and the zoom run together. Only here does the zoom reach the camera: a tap
// between two frames always meets the view that is drawn.
function zoomFrame(dt) {
  const now = photoState === 'photo' ? photo.shown.key : covered();  // the key of the photo that fully shows, true in a fade, false in live 3D
  if (now !== view) {
    if (typeof view === 'string') zoomTo(1, why === 'walk' ? 0.16 : 0.3);
    view = now; pinch = null; wheel = 0; stale = true;
  }
  if (zooming) {
    zooming.t = Math.min(1, zooming.t + dt / zooming.s);
    zoom = zooming.to + (zooming.from - zooming.to) * (1 - zooming.t) ** 3;
    if (zooming.t === 1) zooming = null;
  }
  if (zoom === camera.zoom) return;
  if ((zoom > 1) !== (camera.zoom > 1)) state.onZoom?.(zoom > 1);
  camera.zoom = zoom;
  camera.updateProjectionMatrix();
  old.style.transformOrigin = `${canvas.clientWidth / 2 - shift.x}px ${canvas.clientHeight / 2 - shift.y}px`;  // the middle of the view, also beside an open sheet
  old.style.transform = `scale(${zoom / shot})`;  // in a crossfade the old frame keeps its edges on those of the new one
  if (mouse) hover = { ...mouse, find: true };    // the ring stays under the cursor
  dirty = true;
}

// Called right after the first load, so that carries none of it. Nothing waits for it, not even 201's other rooms.
// One set of closets for each flat that has any (closet.js), in that flat's folder, group and height. ui.stopOf(model, flat).
export async function showClosets(ui) {
  if (closet) return;
  const { makeClosets } = await import('./closet.js');
  const sets = new Map(), made = new Map();   // made: flat -> the closets' materials, which leave byName with their flat
  for (const flat of B.flatIds()) {
    const own = flat === B.HOME ? manifest : B.manifestOf(flat), dir = B.pathOf(flat), key = (id) => B.keyOf(flat, id), lift = B.liftOf(flat);
    if (!own?.closets?.length) continue;
    const rooms = { has: (id) => state.rooms.has(key(id)) };   // closet.js names rooms as its flat's manifest does
    sets.set(flat, makeClosets({ THREE, manifest: own, world: flat === B.HOME ? world : B.groupOf(key('')), camera, canvas, pose, stops, eye: eye + lift, shift, reduced, ease, shown, screen, unlit, asLightMap, flat, lift,
      state: new Proxy(state, { get: (t, k) => (k === 'rooms' ? rooms : t[k]), set: (t, k, value) => { t[k] = value; return true; } }),
      bytes: (path, n) => bytes(dir + path, n), json: (path, n) => json(dir + path, n), image: (path, n) => image(dir + path, n),
      loadRoom: (id, n) => loadRoom(key(id), n), turnToward: ([x, y, z]) => turnToward([x, y, z - lift]), find: (name) => B.find(flat, name),
      forget: (base) => { for (const path of [...got.keys()]) if (path.startsWith(dir + base)) got.delete(path); },
      named: (name, m) => { (byName.get(name) ?? byName.set(name, new Set()).get(name)).add(m); (made.get(flat) ?? made.set(flat, new Set()).get(flat)).add(m); },
      finishes: () => { for (const c of chosen.values()) apply(c); dirty = true; },
      room: (id) => { const d = dressed.find((o) => o.key === key(id)); return { probed: d.probed, probe: (furnished ? d.full : d.empty).probe }; },
      photoUp: () => photo?.shown.opacity > 0, endPhoto: () => unask('button'), redraw: () => { dirty = true; } }, { ...ui, stopOf: (model) => ui.stopOf(model, flat) }));
  }
  if (sets.size) closet = allClosets(sets, made);
}
// The closets of every flat, behind the one api viewer.js uses.
function allClosets(sets, made) {
  const list = () => [...sets.values()], any = (fn) => list().some(fn);
  return {
    get closets() { return list().flatMap((s) => s.closets); },   // for the tests
    press: (c, key) => list().find((s) => s.closets.includes(c))?.press(c, key),
    frame: (dt) => list().map((s) => s.frame(dt)).some(Boolean),
    place: () => list().forEach((s) => s.place()),
    cancel: () => list().forEach((s) => s.cancel()),
    tapLabel: (x, y) => any((s) => s.tapLabel(x, y)),
    tapDoor: (x, y) => any((s) => s.tapDoor(x, y)),
    over: (x, y) => any((s) => s.over(x, y)),
    blocks: (stop, shown) => any((s) => s.blocks(stop, shown)),
    candidates: () => list().flatMap((s) => s.candidates()),
    show: (now) => list().map((s) => s.show(now)).some(Boolean),
    labels: (shown) => list().forEach((s) => s.labels(shown)),
    drop: (flat) => { sets.get(flat)?.drop(); for (const m of made.get(flat) ?? []) for (const set of byName.values()) set.delete(m); made.delete(flat); },
  };
}
export const closets = () => closet;  // for the tests

// --- set-up ---------------------------------------------------------------------------------
export function init(manifestData, stopData) {
  manifest = manifestData; eye = stopData.eye; stops = stopData.stops;
  canvas = $('gl'); old = $('old');
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true });  // throws where WebGL is missing
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = manifest.toneMapping === 'neutral' ? THREE.NeutralToneMapping : THREE.AgXToneMapping;
  renderer.toneMappingExposure = manifest.exposure;
  camera = new THREE.PerspectiveCamera(62, 1, 0.03, 60);  // near plane inside the body clearance of walk.js (0.08 m), so no wall is cut open
  camera.rotation.order = 'YXZ';
  camera.layers.enable(1);  // layer 1 = dense meshes: drawn like the rest
  B.begin({ THREE, world, walls, pose, reduced, cut, screen, bytes, json, image, unlit, asLightMap, asProbe,
    forget: (base) => { for (const path of [...got.keys()]) if (path.startsWith(base)) got.delete(path); },
    notify: (id, what, waited) => { dirty = true; state.onArea?.(id, what, waited); }, lift: () => state.onLift?.(), edge: (l) => state.onLimit?.(l),
    manifest, state, loadRoom, unload, homeRooms, prefetch, cross: (p, zone) => state.onCross?.(p, zone),
    slow: () => { const c = navigator.connection; return !!c && (c.saveData || ['slow-2g', '2g', '3g'].includes(c.effectiveType)); } });
  scene.add(world, ring, markers);
  for (const s of stops) markers.add(marker(s));
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); state.onLost?.(); });
  input();
  new ResizeObserver(resize).observe(canvas);  // also catches the stylesheet arriving after this runs
  resize();
  requestAnimationFrame(frame);
}

function resize() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  const fov = w >= h ? 62 : 78;  // UI-SPEC 8, rotation
  if (fov !== camera.fov) pinch = null;
  camera.fov = fov;
  camera.updateProjectionMatrix();
  dirty = true;
}

// --- loading --------------------------------------------------------------------------------
const got = new Map();  // path -> bytes, so "try again" fetches only what failed
async function bytes(path, onBytes) {
  if (got.has(path)) return got.get(path);
  let counted = 0;
  try {
    const r = await fetch(address(path));
    if (!r.ok) throw new Error(`${path}: ${r.status}`);
    const chunks = [];
    for (const reader = r.body.getReader(); ;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value); counted += value.length; onBytes?.(value.length);
    }
    got.set(path, await new Blob(chunks).arrayBuffer());
    return got.get(path);
  } catch (err) { onBytes?.(-counted); throw err; }
}
const json = async (path, onBytes) => JSON.parse(new TextDecoder().decode(await bytes(path, onBytes)));
async function image(path, onBytes) {
  const url = URL.createObjectURL(new Blob([await bytes(path, onBytes)]));
  try { return await new THREE.TextureLoader().loadAsync(url); } finally { URL.revokeObjectURL(url); }
}

// A material the lightmap cannot light (mirror, chrome, glass, lamps), from the manifest's table.
function unlit(def, probe, exported) {
  const color = Array.isArray(def.color) ? new THREE.Color(...def.color) : new THREE.Color(def.color ?? '#ffffff');
  // "map": keep the exported colour texture (the view outside); "toneMapped": false draws it as the file is
  if (def.type === 'basic') return new THREE.MeshBasicMaterial({ color, map: def.map ? exported.map : null, toneMapped: def.toneMapped !== false, side: def.map ? THREE.DoubleSide : 0 });
  return new THREE.MeshStandardMaterial({
    envMap: probe, color, metalness: def.metalness ?? 0, roughness: def.roughness ?? 0.5, side: THREE.DoubleSide,  // thin parts (lamp cans, trims) are not all wound outward
    ...(def.opacity < 1 && { transparent: true, opacity: def.opacity, depthWrite: false, side: THREE.DoubleSide }),
  });
}

// A room that fails to load adds nothing to the scene and leaves nothing cached, so "try again" starts clean.
const coming = new Map();  // id -> its load: the list of rooms and a closet that needs one may both ask
export function loadRoom(id, onBytes) {
  if (state.rooms.has(id)) return Promise.resolve();
  if (!coming.has(id)) coming.set(id, fetchRoom(id, onBytes).finally(() => coming.delete(id)));
  return coming.get(id);
}
async function fetchRoom(id, onBytes) {
  const base = `${B.dirOf(id)}scene/${B.roomOf(id)}`;
  try { await addRoom(id, base, onBytes); } catch (err) { for (const path of [...got.keys()]) if (path.startsWith(base)) got.delete(path); throw err; }
}

const TEXTURES = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap', 'alphaMap'];
async function addRoom(id, base, onBytes) {
  const gen = B.gen(B.flatOf(id));
  const [glb, lm, room] = await Promise.all([bytes(`${base}.glb`, onBytes), json(`${base}_lm.json`, onBytes), json(`${base}_room.json`, onBytes)]);
  const ok = (p) => Array.isArray(p) && p.length > 2 && p.every((q) => Array.isArray(q) && q.length === 2 && q.every(Number.isFinite));
  if (!ok(room.polygon)) throw new Error(`${base}_room.json has no usable "polygon"`);
  if (typeof lm.file !== 'string' || !(lm.range > 0)) throw new Error(`${base}_lm.json needs "file" and a "range" above 0`);
  const [lightMap, probe, gltf] = await Promise.all([image(`${B.dirOf(id)}scene/${lm.file}`, onBytes), image(`${base}_probe.jpg`, onBytes), new THREE.GLTFLoader().parseAsync(glb, '')]);
  for (const m of room.mirrors ?? []) if (!gltf.scene.getObjectByName(m.object)) throw new Error(`${base}.glb has no object named "${m.object}" (mirror in _room.json)`);
  asLightMap(lightMap); asProbe(probe);
  // d: the two looks of this room. `full` is what was baked with the furniture; `bare` (lightmap, probe and walk map of the
  // unfurnished flat) is fetched the first time it is asked for.
  const d = { key: id, scene: gltf.scene, live: [], textures: new Set(), base, room, furniture: [], lit: new Set(), probed: new Set(), bare: null, empty: null,
    full: { lightMap, intensity: lm.range * Math.PI, probe, blocked: room.blocked } };  // three.js divides lightmap light by PI

  const made = new Map(), mats = B.materialsOf(id) ?? manifest.materials;   // each flat's own table
  gltf.scene.traverse((o) => { if (o.isMesh) for (const m of [].concat(o.material)) for (const t of TEXTURES) if (m[t]) d.textures.add(m[t]); });
  gltf.scene.traverse((o) => {
    if (o.userData.furniture) d.furniture.push(o);  // a loose piece, plant, bedding or decor object (SCENE-CONTRACT.md section 4)
    if (!o.isMesh) return;
    if ((o.geometry.index ?? o.geometry.attributes.position).count / 3 > DENSE) o.layers.set(1);  // drawn, but skipped by pointer rays
    const name = o.material.name;
    if (o.userData.lightmap ?? o.parent.userData.lightmap) {  // an object with several materials arrives as a group of meshes
      if (!o.geometry.attributes.uv1) console.warn(`${id}: "${o.name}" has no second UV set (TEXCOORD_1), so it will render black`);
      d.lit.add(o.material);
    } else if (mats[name]) {
      o.material = made.get(name) ?? made.set(name, unlit(mats[name], probe, o.material)).get(name);
      o.material.name = name;
      if (o.material.isMeshStandardMaterial) d.probed.add(o.material);
    } else d.probed.add(o.material);  // not in the table: keep the exported material, lit by the probe
    (byName.get(name) ?? byName.set(name, new Set()).get(name)).add(o.material);
  });
  const live = [];
  for (const m of room.mirrors ?? []) {  // a probe reflection is wrong at arm's length: mirrors get a real planar reflection
    const mirror = new THREE.Reflector(new THREE.PlaneGeometry(m.width, m.height), { textureWidth: 1024, textureHeight: 1024, clipBias: 0.003 });
    mirror.position.set(m.center[0], m.center[2], -m.center[1]);
    mirror.lookAt(m.center[0] + m.normal[0], m.center[2] + m.normal[2], -(m.center[1] + m.normal[1]));
    mirror.visible = false;
    live.push(mirror);
    d.live.push(mirror);
    mirrors.push({ live: mirror, still: gltf.scene.getObjectByName(m.object), at: m.center, n: m.normal });
  }
  if (!furnished) await bare(d).catch(() => bare(d));  // a room that arrives after the switch never shows its furnished light on an empty floor
  dress(d);
  dressed.push(d);
  B.groupOf(id).add(gltf.scene, ...live);
  B.standIns();
  B.wallsOf(id).push(room);
  state.rooms.add(id);
  if (B.gen(B.flatOf(id)) !== gen) drop(d);   // its flat was freed while it loaded
  for (const path of [...got.keys()]) if (path.startsWith(base)) got.delete(path);
  for (const c of chosen.values()) apply(c);  // finishes picked before this room arrived
  dirty = true;
}

// 201's rooms, nearest its first stop first, when building.js loads them (the tour began in another flat, or 201 was freed).
function homeRooms() {
  const own = stops.filter((s) => !s.space && !s.area), first = own.find((s) => manifest.rooms.some((r) => r.id === s.room));
  const far = (id) => Math.min(...own.filter((s) => s.room === id).map((s) => Math.hypot(s.pos[0] - first.pos[0], s.pos[1] - first.pos[1])));
  return manifest.rooms.map((r) => r.id).sort((a, b) => (a === first.room ? -1 : b === first.room ? 1 : far(a) - far(b)));
}
// The files of a zone's first part, into the browser's cache and nothing more: no decoding, nothing kept here (building.js ahead()).
function prefetch(zone, area) {
  const get = (path) => fetch(address(path)).then((r) => (r.ok ? r.blob() : null)).catch(() => null);
  const lit = (base) => fetch(address(`${base}_lm.json`)).then((r) => r.json()).then((lm) => get(`${base.slice(0, base.lastIndexOf('scene/'))}scene/${lm.file}`)).catch(() => null);
  if (area) return Promise.all([get(`scene/${zone}.glb`), ...(area.lit ? [lit(`scene/${zone}`), get(`scene/${zone}_probe.jpg`)] : [])]);
  const key = zone === B.HOME ? homeRooms()[0] : B.keyOf(zone, B.firstOf(zone)), base = `${B.dirOf(key)}scene/${B.roomOf(key)}`;
  return Promise.all([get(`${base}.glb`), get(`${base}_room.json`), get(`${base}_probe.jpg`), lit(base)]);
}

// Takes one room out of the scene and out of memory: its meshes, materials, own textures, lightmaps, probes and mirrors (UI-SPEC-BUILDING 5.5).
// Finish textures are shared by every flat and stay; so do the visitor's choices.
function drop(d) {
  d.scene.removeFromParent();
  for (const m of d.live) { m.removeFromParent(); m.dispose(); m.geometry.dispose(); }   // a Reflector's dispose() leaves its plane
  d.scene.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); for (const m of [].concat(o.material)) { m.dispose(); for (const set of byName.values()) set.delete(m); } } });
  for (const t of d.textures) t.dispose();
  for (const look of [d.full, d.empty]) if (look) { look.lightMap.dispose(); look.probe.dispose(); }
  for (let i = mirrors.length - 1; i >= 0; i--) if (d.live.includes(mirrors[i].live)) mirrors.splice(i, 1);
  dressed.splice(dressed.indexOf(d), 1);
  const w = B.wallsOf(d.key);
  if (w.includes(d.room)) w.splice(w.indexOf(d.room), 1);
  state.rooms.delete(d.key);
  dirty = true;
}
function unload(flat) {   // building.js free(): every room of the flat, and its closets
  for (const d of dressed.filter((o) => B.flatOf(o.key) === flat)) drop(d);
  closet?.drop(flat);
}
export const memory = () => ({ rooms: dressed.length, mirrors: mirrors.length, materials: [...byName.values()].reduce((n, s) => n + s.size, 0) });   // for the tests

// --- furnished or not (the flats are sold unfurnished) --------------------------------------
function asLightMap(t) {
  t.flipY = false;                      // glTF UVs have v pointing down
  t.colorSpace = THREE.SRGBColorSpace;  // the file holds srgb(light / range)
  t.channel = 1;                        // TEXCOORD_1 = Blender UV set "LM"
  t.generateMipmaps = false;            // islands sit 6 px apart: mip levels would bleed one into the next
  t.minFilter = 1006;                   // THREE.LinearFilter
}
function asProbe(t) { t.mapping = THREE.EquirectangularReflectionMapping; t.colorSpace = THREE.SRGBColorSpace; }

// The unfurnished look of a room: its second lightmap (same atlas, baked with the furniture layer hidden, with its own range),
// its second probe and the walk map without furniture. Fetched once; a failed fetch can be tried again.
function bare(d) {
  d.bare ??= (async () => {
    const lm = await json(`${d.base}_lm_empty.json`);
    if (typeof lm.file !== 'string' || !(lm.range > 0)) throw new Error(`${d.base}_lm_empty.json needs "file" and a "range" above 0`);
    const [lightMap, probe] = await Promise.all([image(`${B.dirOf(d.key)}scene/${lm.file}`), image(`${d.base}_probe_empty.jpg`)]);
    asLightMap(lightMap); asProbe(probe);
    for (const path of [...got.keys()]) if (path.startsWith(d.base)) got.delete(path);
    d.empty = { lightMap, intensity: lm.range * Math.PI, probe, blocked: d.room.blocked_empty ?? d.room.blocked };
  })();
  d.bare.catch(() => { d.bare = null; });
  return d.bare;
}
function dress(d) {
  const look = furnished ? d.full : d.empty;
  for (const o of d.furniture) o.visible = furnished;  // hidden pieces are skipped by pointer rays too (`shown`)
  for (const m of d.lit) { m.lightMap = look.lightMap; m.lightMapIntensity = look.intensity; }
  for (const m of d.probed) m.envMap = look.probe;
  d.room.blocked = look.blocked;
}
// Resolves once the whole flat has changed; rejects, leaving it as it was, when a file of the unfurnished look fails to load.
export async function setFurnished(on, fade = true) {
  // One room at a time, with one retry: eighteen requests at once were too many for a small web server, which dropped some and left
  // the switch saying it could not load. A room that arrives meanwhile joins the end of the list.
  if (!on) for (let i = 0; i < dressed.length; i++) await bare(dressed[i]).catch(() => bare(dressed[i]));
  await prepare(on, chosen.values());
  if (fade) snapshot();
  why = 'state';
  furnished = state.furnished = on;
  dressed.forEach(dress);
  if (on && !walkable(pose.x, pose.y)) {  // the visitor stood where a bed, the sofa or a table has come back: to the nearest free spot
    const s = stops.find((o) => o.id === state.current) ?? stops[0];
    Object.assign(pose, B.standing(pose) ?? { floor: B.HOME, x: s.pos[0], y: s.pos[1] });
    unask('state');
  }
  if (glide?.d > 0.005) unask('state');
  glide = null; held = null; dirty = true;
}

// --- finishes -------------------------------------------------------------------------------
const textures = new Map();  // "file|repeat" -> promise of a texture
function finishTexture(file, repeat = 1) {
  const key = `${file}|${repeat}`;
  if (!textures.has(key)) {
    const source = textures.get(file) ?? textures.set(file, new THREE.TextureLoader().loadAsync(address(file))).get(file);
    textures.set(key, source.then((t) => {
      const c = t.clone();  // shares the image; each slot gets its own repeat
      c.flipY = false; c.colorSpace = THREE.SRGBColorSpace; c.wrapS = c.wrapT = THREE.RepeatWrapping;
      c.repeat.setScalar(repeat); c.anisotropy = 4; c.needsUpdate = true;
      return c;
    }));
    textures.get(key).catch(() => { textures.delete(key); textures.delete(file); });  // so a tap can try again
  }
  return textures.get(key);
}
const optionMaps = (option) => Promise.all(Object.entries(option.apply.materials ?? {}).filter(([, a]) => a.map)
  .map(async ([name, a]) => [name, await finishTexture(a.map, a.repeat)]));
export const preload = (option) => optionMaps(option).catch(() => {});

function apply({ group, option, maps }) {
  if (group.kind === 'visibility') {
    for (const [names, on] of [[option.apply.hide, false], [option.apply.show, true]]) {
      for (const n of names ?? []) { const o = world.getObjectByName(n); if (o) o.visible = on; }
    }
    return;
  }
  const slots = new Set(group.options.flatMap((o) => Object.keys(o.apply.materials ?? {})));
  for (const name of slots) for (const m of byName.get(name) ?? []) {
    const base = m.userData.base ??= { map: m.map, color: m.color.clone() };
    const a = option.apply.materials?.[name];
    m.map = a?.map ? maps.get(name) : base.map;  // only the colour changes: the lightmap stays on the material
    if (a?.color) m.color.set(a.color); else if (a?.map) m.color.set('#ffffff'); else m.color.copy(base.color);
    m.needsUpdate = true;
  }
}

// Resolves once the finish is in the scene; rejects, leaving the old finish, when a file fails to load.
export async function setOption(group, option, fade = true) {
  const maps = new Map(await optionMaps(option));
  await prepare(furnished, new Map([...chosen, [group.id, { group, option }]]).values());
  if (fade) snapshot();
  why = 'state';
  chosen.set(group.id, { group, option, maps });
  apply(chosen.get(group.id));
  dirty = true;
}

// UI-SPEC 5.4 step 3: the frame before the change lies over the new one and fades out in 300 ms.
// shortcut: a 2D copy of the canvas faded by CSS instead of a render target; same picture, no second pass.
function snapshot() {
  if (reduced.matches) return;
  draw();  // the copy must happen in the same task as the render
  old.width = canvas.width; old.height = canvas.height;
  old.getContext('2d').drawImage(canvas, 0, 0);
  old.style.transition = old.style.transform = 'none'; old.style.opacity = 1;
  shot = camera.zoom; faded = performance.now() + 300;
  void old.offsetWidth;
  old.style.transition = 'opacity 300ms linear'; old.style.opacity = 0;
}

// --- floor ring and jump markers (UI-SPEC 4.3) ----------------------------------------------
const flat = (color, opacity) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, toneMapped: false });
const PLASTER = '#F3F1EC', BASALT = '#1C1B19';
function rings(inner, outer, opacity, dot) {
  const g = new THREE.Group();
  g.add(new THREE.Mesh(new THREE.RingGeometry(inner, outer, 48), flat(PLASTER, opacity)));
  g.add(new THREE.Mesh(new THREE.RingGeometry(outer, outer + 0.01, 48), flat(BASALT, 0.5)));
  if (dot) g.add(new THREE.Mesh(new THREE.CircleGeometry(dot, 24), flat(PLASTER, opacity)));
  g.rotation.x = -Math.PI / 2;
  g.renderOrder = 2;  // drawn over a photo view (views.js: 1)
  g.visible = false;
  return g;
}
const ring = rings(0.22, 0.25, 0.9);
const markers = new THREE.Group();
function marker(s) {
  const g = rings(0.27, 0.30, 0.85, 0.06);
  g.position.set(s.pos[0], 0.012, -s.pos[1]);
  g.name = s.id;
  return g;
}
let held = null, hover = null;  // floor points: where the camera is walking to, where the mouse is
let mouse = null;               // the mouse over the canvas, { cx, cy }
function placeRing(now) {
  let p = held ?? hover;
  let scale = 1;
  if (!p && state.hint) {
    const a = pose.yaw * DEG;
    const d = [2.5, 2, 1.5, 1].find((m) => walkable(pose.x + m * Math.cos(a), pose.y + m * Math.sin(a)));
    if (d) p = { x: pose.x + d * Math.cos(a), y: pose.y + d * Math.sin(a) };
    if (!reduced.matches) { scale = 1 + 0.15 * Math.abs(Math.sin(now / 1200 * Math.PI)); dirty = true; }
  }
  const key = p ? `${p.x},${p.y},${p.z},${scale}` : '';
  if (key !== ring.name) { ring.name = key; dirty = true; }
  ring.visible = !!p;
  if (p) { ring.position.set(p.x, (p.z ?? B.z({ ...p, floor: pose.floor })) + 0.012, -p.y); ring.scale.setScalar(scale); }
}

// With the building, doors, flights, the lift and stops share three labels: those nearest the centre of the view (labels.js).
export const up = (s) => (s.floor ? B.z({ floor: s.floor, x: s.pos[0], y: s.pos[1] }) : 0);   // how high a stop's floor is in the scene
const here = (s) => (s.floor ?? B.HOME) === pose.floor && (s.area ? B.status(s.area) === 'ready' : state.rooms.has(s.room));
let labelled = [];
function updateLabels() {
  const clearTo = (x, y, z, gap) => {  // nothing between the eye and a point (it may touch something `gap` metres before it)
    v3.set(x, z, -y).sub(camera.position);
    ray.far = v3.length() - gap;
    ray.set(camera.position, v3.normalize());
    return !ray.intersectObject(world, true).some(shown);
  };
  const all = B.ways().map((w) => ({ id: w.id, w, p: screen(w.x, w.y, w.z) })).filter(({ w, p }) => p && clearTo(w.x, w.y, w.z, 0.2));
  for (const s of stops.filter((o) => here(o) && (o.area || (o.sid ?? o.id) !== 'entrada'))) {   // a flat's entrance: no marker, its door goes out
    const d = Math.hypot(s.pos[0] - pose.x, s.pos[1] - pose.y), z = up(s), p = d <= 8 && d > 0.5 && screen(s.pos[0], s.pos[1], z) && screen(s.pos[0], s.pos[1], z + 1.1);
    if (p && clearTo(s.pos[0], s.pos[1], z + 0.05, 0.05)) all.push({ id: `stop ${s.id}`, s, p });
  }
  ray.far = Infinity;
  const now = pick([...all.map((o) => ({ id: o.id, x: o.p.x, y: o.p.y, w: state.widthOf?.(o.w ?? o.s) ?? 120 })), ...(closet?.candidates() ?? [])].filter((o) => !state.covers?.(o)), canvas.clientWidth / 2, canvas.clientHeight / 2, labelled);
  const ways = all.filter((o) => o.w && now.includes(o.id)).map((o) => o.w), show = new Set(all.filter((o) => o.s && now.includes(o.id)).map((o) => o.s.id));
  const key = (list, seen) => [...list.map((w) => `${w.id} ${w.key}`), ...seen].join();
  if (closet?.show(now) || key(ways, show) !== key(state.ways, state.visible)) dirty = true;
  labelled = now; state.ways = ways; state.visible = show;
  for (const m of markers.children) {
    m.visible = show.has(m.name);
    if (m.visible) m.position.y = up(stops.find((s) => s.id === m.name)) + 0.012;
  }
}

function updateMarkers() {
  if (B.built()) return updateLabels();
  const near = stops.filter((s) => state.rooms.has(s.room))
    .map((s) => ({ s, d: Math.hypot(s.pos[0] - pose.x, s.pos[1] - pose.y) }))
    .filter((o) => o.d <= 8 && o.d > 0.5)  // a marker hides only within 0.5 m of its own stop
    .sort((a, b) => a.d - b.d);
  const show = new Set();
  for (const { s } of near) {
    if (show.size === 3) break;
    if (!screen(s.pos[0], s.pos[1], 0)) continue;
    v3.set(s.pos[0], 0.05, -s.pos[1]).sub(camera.position);
    ray.far = v3.length() - 0.05;
    ray.set(camera.position, v3.normalize());
    if (!ray.intersectObject(world, true).some(shown)) show.add(s.id);  // nothing between the eye and the marker
  }
  ray.far = Infinity;
  closet?.labels(show);
  if (show.size !== state.visible.size || [...show].some((id) => !state.visible.has(id))) dirty = true;
  state.visible = show;
  for (const m of markers.children) m.visible = show.has(m.name);
}

// Screen position in CSS pixels of a plan point at height z, or null when it is behind the camera or off screen.
export function screen(x, y, z) {
  v3.set(x, z, -y).applyMatrix4(camera.matrixWorldInverse);
  if (v3.z > -camera.near) return null;
  v3.applyMatrix4(camera.projectionMatrix);
  if (Math.abs(v3.x) > 1 || Math.abs(v3.y) > 1) return null;
  return { x: (v3.x + 1) / 2 * canvas.clientWidth, y: (1 - v3.y) / 2 * canvas.clientHeight };
}

// --- moving ---------------------------------------------------------------------------------
const turn = (from, to) => ((to - from + 540) % 360 + 360) % 360 - 180;  // shortest way round
const clear = (a, b) => straight(B.ground(), [a.x, a.y], [b.x, b.y]);
function cut(to, normal) {  // reduced motion, or a jump whose straight line crosses a wall: fade to basalt and back
  const fade = $('fade');
  fade.style.opacity = 1;
  setTimeout(() => { Object.assign(pose, to); if (normal) zoomTo(1); held = null; dirty = true; fade.style.opacity = 0; }, 150);
}
// Glide to a pose (any of x, y, yaw, pitch). walk: go there on foot, round walls and furniture (walk.js route); where no way
// exists (a tap inside the shower), head straight for it and stop at the first obstacle. normal: a zoomed photo goes back to normal.
export const WALK = { speed: 1.6, min: 700, max: 10000 };   // a walk to a clicked spot, m/s and ms (Aubin, 2 Dec); tests compare cameras at the older 2.4
export function glideTo(to, { walk = false, ms, photo: keep = false, normal = false } = {}) {
  B.stop();
  const target = { ...pose, ...to };
  target.pitch = clamp(target.pitch, ...PITCH);
  const way = walk && route(B.ground(), [pose.x, pose.y], [target.x, target.y]);
  const path = [[pose.x, pose.y], ...(way || [[target.x, target.y]])];
  const along = path.map((p, i) => (i ? Math.hypot(p[0] - path[i - 1][0], p[1] - path[i - 1][1]) : 0));
  const d = along.reduce((a, b) => a + b);
  if (d > 0.005 && !keep) unask('walk');  // only a jump or the photo button opens a photo; turning on the spot keeps one
  const still = d < 0.005 && Math.abs(turn(pose.yaw, target.yaw)) < 0.1 && Math.abs(target.pitch - pose.pitch) < 0.1;
  if (normal && still) zoomTo(1, 0.24);
  if (reduced.matches && walk && !way) {  // no glide to stop at the first obstacle: cut to the last free point before it
    const n = Math.ceil(d / 0.04), on = (i) => [pose.x + (target.x - pose.x) * i / n, pose.y + (target.y - pose.y) * i / n];
    let i = 0;
    while (i < n && walkable(...on(i + 1))) i++;
    if (n) [target.x, target.y] = on(i);
  }
  if (reduced.matches || target.floor !== pose.floor || (!walk && d > 0.01 && !clear(pose, target))) return cut(target, normal);
  glide = { from: { ...pose }, to: target, path, along, d, dyaw: turn(pose.yaw, target.yaw), t0: performance.now(), ms: (ms ?? (walk ? (B.quick?.() > 1 ? clamp(d / 2.4 * 1000, 600, 8000) : clamp(d / WALK.speed * 1000, WALK.min, WALK.max)) : clamp(d / 3.5 * 1000, 600, 1400))) / (B.quick?.() ?? 1), walk, planned: !!way, last: 0, stuck: false, looks: 'yaw' in to };
  if (normal && !still) zoomTo(1, glide.ms / 1000);
}
// photo: a jump (marker, label, row, plan room) that also opens the stop's photo, if one matches.
export function goToStop(s, withPhoto = false) {
  held = null;
  closet?.cancel();
  if (withPhoto) ask(s, 'jump');
  glideTo({ floor: s.floor ?? B.HOME, x: s.pos[0], y: s.pos[1], yaw: s.yaw, pitch: s.pitch }, { photo: withPhoto, normal: true });
}
export function takeWay(w) { unask('walk'); glide = null; held = null; w.go(); }   // a label of a door or a flight
export function stopWalk() {   // Esc
  if (B.walking() || glide?.walk) { B.stop(); glide = null; held = null; }
}
export function place(to) {   // behind the travel card: the visitor is somewhere else at once
  unask('walk'); closet?.cancel(); B.stop(); glide = null; held = null; wheel = 0;
  Object.assign(pose, to);
  dirty = true;
}
const facing = (x, y, z) => ({ yaw: Math.atan2(y - pose.y, x - pose.x) / DEG, pitch: Math.atan2(z - eye, Math.hypot(x - pose.x, y - pose.y)) / DEG });
// UI-SPEC 5.2: turn to a finish only when it lies outside the middle 60% of what the sheet leaves visible.
export function turnToward([x, y, z]) {
  if (state.dragging) return;
  const w = canvas.clientWidth - 2 * Math.abs(shift.to[0]), h = canvas.clientHeight - 2 * shift.to[1];
  const left = shift.to[0] < 0 ? -2 * shift.to[0] : 0;
  const p = screen(x, y, z);
  if (p && Math.abs((p.x - left) / w - 0.5) <= 0.3 && Math.abs(p.y / h - 0.5) <= 0.3) return;
  glideTo(facing(x, y, z), { ms: 600 });
}
// The scene moves aside when a sheet opens (UI-SPEC 5.2): x, y = half the sheet's width or height in CSS pixels.
export function setShift(x, y) {
  const now = performance.now();
  Object.assign(shift, { from: [shift.x, shift.y], to: [x, y], t0: reduced.matches ? -1e9 : now });
  dirty = true;
}

function floorAt(cx, cy) {  // the plan point under a screen point: the floor, or the foot of whatever low thing shows there (a table, a bed, the base of a wall)
  const r = canvas.getBoundingClientRect();
  ray.setFromCamera({ x: (cx - r.left) / r.width * 2 - 1, y: -(cy - r.top) / r.height * 2 + 1 }, camera);
  const t0 = performance.now();
  const hit = ray.intersectObject(world, true).find(shown);
  stats.rayMs = performance.now() - t0;
  const dir = ray.ray.direction;
  return { floor: hit && hit.point.y - B.z() < 1.2 ? { x: hit.point.x, y: -hit.point.z } : null, spot: hit ? B.spotAt(hit) : null, door: hit && B.doorAt(hit), lift: B.liftHit(hit), hit, yaw: Math.atan2(-dir.z, dir.x) / DEG, pitch: Math.asin(dir.y) / DEG };
}

function tap(e, alt) {
  if (closet?.tapLabel(e.clientX, e.clientY) || state.onTap?.(e.clientX, e.clientY) || (!alt && closet?.tapDoor(e.clientX, e.clientY))) return;
  const { floor, spot, door, lift, hit, yaw, pitch } = floorAt(e.clientX, e.clientY);
  const s = floor && stops.find((o) => state.visible.has(o.id) && Math.hypot(o.pos[0] - floor.x, o.pos[1] - floor.y) < 0.3);
  if (s) return state.onStop?.(s);
  if (alt) return glideTo({ yaw, pitch }, { ms: 500 });
  if (door) return takeWay({ go: () => B.through(door) });
  if (lift) return state.onLift?.();
  state.onEdge?.(hit, spot);   // a tap on or beyond a limit explains it (UI-SPEC-BUILDING 2.4)
  if (!spot) return;  // a click on furniture, or close to a wall, still walks: to the nearest spot where a body fits, up to 1.2 m away
  if (B.walkTo(spot)) { unask('walk'); glide = null; held = B.walking() ? spot : null; }
  else { held = spot; glideTo({ x: spot.x, y: spot.y }, { walk: true }); }
}

const keys = new Set();
const stick = { f: 0, turn: 0 };
const body = { floor: B.HOME, x: 0, y: 0, side: 1, nap: 0, way: null };  // what walk.js walk() keeps between two steps
let wheel = 0;
let want = null;  // the step the keys, the stick or the wheel asked for in this frame, even if something stopped it (it opens doors)
function input() {
  let p = null;  // the one pointer that is down
  let dead = false, scrolled = -1e9;  // dead: after a pinch, nothing counts until every finger has lifted
  const fingers = new Map();  // every finger on the canvas, id -> [x, y]. A label takes none of its own, so this includes those on labels
  const joy = $('joy');
  const apart = () => { const [a, b] = pinch.ids.map((id) => fingers.get(id)); return Math.max(1, Math.hypot(a[0] - b[0], a[1] - b[1])); };
  const lean = () => {  // the stick follows the finger. Over a photo it starts 100 ms after the finger landed, so the second one of a pinch can land first
    if (!p?.alt || !state.dragging) return;
    const wait = joy.hidden && covered() ? p.t + 100 - performance.now() : 0;
    if (wait > 0) return void setTimeout(lean, wait);
    const dx = clamp(p.x - p.x0, -48, 48), dy = clamp(p.y - p.y0, -48, 48);
    stick.f = -dy / 48; stick.turn = -dx / 48 * 70;
    joy.hidden = false;
    joy.style.transform = `translate3d(${p.x0}px, ${p.y0}px, 0)`;
    joy.firstElementChild.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
  };
  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') {
      if (e.isPrimary) { fingers.clear(); dead = false; pinch = null; }  // the first finger: forget any whose lifting was never reported
      fingers.set(e.pointerId, [e.clientX, e.clientY]);
      if (fingers.has(p?.id) && joy.hidden && zoomable()) {  // a second one: a pinch, and whatever the first began is cancelled
        pinch = { ids: [p.id, e.pointerId], z: zoom };
        pinch.d = apart();
        p = null; dead = true; state.dragging = false;
        canvas.classList.remove('grabbing');
      }
    }
    if (p || dead || e.button > 0) return;
    p = { id: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, t: performance.now(), far: 0, alt: state.controls === 'alt' && e.pointerType === 'touch', touch: e.pointerType === 'touch' };
    canvas.setPointerCapture(e.pointerId);  // keep the drag when the finger leaves the canvas
    hover = mouse = null;
  });
  canvas.addEventListener('pointermove', (e) => {
    if (fingers.has(e.pointerId)) fingers.set(e.pointerId, [e.clientX, e.clientY]);
    if (pinch?.ids?.includes(e.pointerId)) zoomTo(pinch.z * apart() / pinch.d);
    if (!p) { if (e.pointerType === 'mouse') { mouse = { cx: e.clientX, cy: e.clientY }; hover = { ...mouse, find: true }; } return; }
    if (e.pointerId !== p.id) return;
    p.far = Math.max(p.far, Math.hypot(e.clientX - p.x0, e.clientY - p.y0));
    if (p.far >= (p.touch ? 8 : 6) && !state.dragging) { state.dragging = true; canvas.classList.add('grabbing'); if (glide?.looks) glide.looks = false; B.freeView(); }
    if (!p.alt) {
      const k = (p.touch ? 0.30 : 0.22) / zoom;  // degrees per pixel; the scene follows the finger
      pose.yaw += (e.clientX - p.x) * k;
      pose.pitch = clamp(pose.pitch + (e.clientY - p.y) * k, ...PITCH);
      state.turned += Math.hypot(e.clientX - p.x, e.clientY - p.y) * k;
    }
    p.x = e.clientX; p.y = e.clientY;
    lean();
  });
  const release = (e) => {
    fingers.delete(e.pointerId);
    if (pinch?.ids?.includes(e.pointerId)) pinch = null;
    if (!fingers.size) dead = false;
    if (!p || e.pointerId !== p.id) return;
    const quick = e.type === 'pointerup' && !state.dragging && performance.now() - p.t < 300;
    const alt = p.alt;
    p = null; state.dragging = false; stick.f = stick.turn = 0; joy.hidden = true;
    canvas.classList.remove('grabbing');
    if (quick) tap(e, alt);
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('pointerleave', () => { hover = mouse = null; });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const now = performance.now(), unit = [1, 33, 400][e.deltaMode];  // pixels, lines or pages. Read before deltaY, which some browsers give in another unit otherwise
    if (now - scrolled > 200) stale = false;
    scrolled = now;
    if (stale) return;
    if (zoomable()) zoomTo(zoom * (e.ctrlKey ? Math.E : STEP) ** (-e.deltaY * unit / 100));  // ctrlKey: a trackpad pinch (Chromium: scale = exp(-deltaY / 100))
    else if (!covered()) wheel = clamp(wheel - Math.sign(e.deltaY) * 0.25, -1, 1);
  }, { passive: false });
  for (const type of ['gesturestart', 'gesturechange', 'gestureend']) canvas.addEventListener(type, (e) => {  // Safari's trackpad pinch
    if (covered()) e.preventDefault();
    if (fingers.size) return;  // an iPhone may send these for fingers too: the pointers above follow those
    if (type !== 'gesturechange') pinch = type === 'gesturestart' && zoomable() ? { z: zoom } : null;
    else if (pinch) zoomTo(pinch.z * e.scale);
  });
  addEventListener('keydown', (e) => { if (!e.metaKey && !e.ctrlKey && !e.altKey) keys.add(e.code); });
  addEventListener('keyup', (e) => keys.delete(e.code));
  addEventListener('blur', () => keys.clear());
}
const key = (...codes) => (codes.some((c) => keys.has(c)) ? 1 : 0);

function move(dt) {
  want = null;
  if (state.covered) { wheel = 0; return; }  // behind the travel card
  // movement keys are ignored while focus is inside a sheet, so the arrows can move between swatches
  const free = !document.activeElement?.closest?.('.sheet, .modal, .card, [role="radiogroup"]');
  let f = stick.f, s = 0, rot = stick.turn;
  if (free) {
    f += key('KeyW', 'ArrowUp') - key('KeyS', 'ArrowDown');
    s += key('KeyD') - key('KeyA');
    rot += (key('ArrowLeft') - key('ArrowRight')) * 90 / zoom;
  }
  if (f || s || wheel) { if (asked && photo?.shown.opacity) lift = last; unask('walk'); }
  const k = reduced.matches ? 1 : clamp((last - lift + 16) / 160, 0, 1);  // out of a photo the speed rises over the fade
  let fd = f * (keys.has('ShiftLeft') || keys.has('ShiftRight') ? 2.4 : 1.4) * dt * k;
  let sd = s * 1.4 * dt * k;
  if (wheel) {  // 0.25 m a notch, spread over about 200 ms
    const step = Math.abs(wheel) < 0.002 ? wheel : wheel * Math.min(1, dt * 12) * k;
    wheel -= step; fd += step;
  }
  if (rot) { pose.yaw += rot * dt; state.turned += Math.abs(rot * dt); }
  if (fd || sd) {
    glide = null; held = null; B.stop();
    const a = pose.yaw * DEG, p = B.pace(Math.hypot(fd, sd), dt) * (B.quick?.() ?? 1);
    const dx = (Math.cos(a) * fd + Math.sin(a) * sd) * p, dy = (Math.sin(a) * fd - Math.cos(a) * sd) * p;
    want = [dx, dy];
    const from = [pose.x, pose.y];
    const n = Math.ceil(Math.hypot(dx, dy) / 0.1);  // never more than 0.1 m between two wall tests, so a long frame cannot jump a wall
    if (body.floor !== pose.floor || body.x !== pose.x || body.y !== pose.y) Object.assign(body, { floor: pose.floor, x: pose.x, y: pose.y, way: null });  // the visitor got here some other way (a tap, a stop)
    for (let i = 0; i < Math.min(n, 3); i++) B.step(body, dx / n, dy / n, performance.now());  // and at most 0.3 m a frame
    pose.floor = body.floor; pose.x = body.x; pose.y = body.y;
    state.walked += Math.hypot(pose.x - from[0], pose.y - from[1]);
  }
}

function step(now) {
  if (!glide) return;
  const t = Math.min(1, (now - glide.t0) / glide.ms), k = ease(t);
  const at = (m) => {  // the point m metres along the path
    let i = 1;
    while (i < glide.path.length - 1 && m > glide.along[i]) m -= glide.along[i++];
    const a = glide.path[i - 1], b = glide.path[i], f = glide.along[i] ? Math.min(1, m / glide.along[i]) : 1;
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  };
  const s = glide.d * k;
  let x = pose.x, y = pose.y, ended = false;
  // A slow frame can cover a pane of glass with its clearance on both sides (0.17 m): look every 4 cm of the way, not only at its end.
  for (let m = glide.last; ;) {
    m = glide.walk ? Math.min(s, m + 0.04) : s;
    const [px, py] = at(m), ok = !glide.walk || walkable(px, py);
    if (!ok || glide.stuck) {
      // A planned way may clip the clearance round a door jamb by a centimetre or two (route() tests it every 4 cm). Stopping there
      // left the visitor in that corner, where every further tap was refused (found at the baño 2 door, 30 Nov 2026). So on a way
      // that route() planned, the walk waits for the way to come out again, as long as that is within 0.1 m of where the visitor
      // last stood: a wall or a pane of glass with its clearance is 0.17 m or more, so neither is ever crossed. A walk with no
      // planned way (a tap inside the shower) stops at the first obstacle, as before.
      glide.stuck = true;
      if (!glide.planned || m - glide.last > 0.1) { ended = true; break; }
      if (!ok) { if (m >= s) break; continue; }
      glide.stuck = false;
    }
    glide.last = m; x = px; y = py;
    if (m >= s) break;
  }
  state.walked += Math.hypot(x - pose.x, y - pose.y);
  pose.x = x; pose.y = y;
  if (ended) { glide = null; held = null; return; }
  if (glide.looks && !glide.stuck) { pose.yaw = glide.from.yaw + glide.dyaw * k; pose.pitch = glide.from.pitch + (glide.to.pitch - glide.from.pitch) * k; }
  if (t === 1) { glide = null; held = null; }
}

// The embedded start (Aubin, 7 Dec 2026): the site clip's last eye height and lens, until the visitor's first move (a turn, a step, a tap to walk
// or a key); then 600 ms back to the tour's own eye height and field of view, and the usual rules apply (embed.js, ui.js view=).
const HOLD_MS = 600;
let hold = null;   // { eye, fov, aspect, at: the pose it holds, t: null until the first move, then 0 to 1 }
const poseKey = () => `${pose.floor},${pose.x},${pose.y},${pose.yaw},${pose.pitch}`;
export function holdView(h) { hold = { ...h, at: poseKey(), t: null }; dirty = true; }
export const holding = () => (hold ? { eye: hold.eye, fov: hold.fov, t: hold.t } : null);   // for the tests
function stepHold(dt) {   // once a frame: true while the held start changes the camera
  if (!hold || (hold.t === null && poseKey() === hold.at)) return false;
  hold.t = reduced.matches ? 1 : Math.min(1, (hold.t ?? 0) + dt * 1000 / HOLD_MS);
  if (hold.t === 1) { hold = null; resize(); }
  return true;
}
function lens() {   // this frame's eye height; while the start is held, also its field of view (the clip's frame, fitted to this screen)
  if (!hold) return eye;
  const k = hold.t ? hold.t * hold.t * (3 - 2 * hold.t) : 0, w = canvas.clientWidth, h = canvas.clientHeight, fit = fitFov(hold.fov, hold.aspect, w / h);
  camera.fov = fit + ((w >= h ? 62 : 78) - fit) * k;
  camera.updateProjectionMatrix();
  return hold.eye + (eye - hold.eye) * k;
}

function draw() {
  camera.position.set(pose.x, lens() + B.z(), -pose.y);
  camera.rotation.set(pose.pitch * DEG, pose.yaw * DEG - Math.PI / 2, 0);
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (shift.x || shift.y) camera.setViewOffset(w, h, shift.x, shift.y, w, h); else if (camera.view) camera.clearViewOffset();
  for (const m of mirrors) {  // a planar reflection draws the flat a second time: only for a visitor near the mirror and in front of it
    const dx = pose.x - m.at[0], dy = pose.y - m.at[1];
    m.live.visible = photo?.shown.opacity !== 1 && Math.hypot(dx, dy) < 4.5 && dx * m.n[0] + dy * m.n[1] > 0;   // a photo fully in hides it
    m.still.visible = !m.live.visible;
  }
  const t0 = performance.now();
  renderer.render(scene, camera);
  Object.assign(stats, { drawMs: performance.now() - t0, triangles: renderer.info.render.triangles, calls: renderer.info.render.calls });
  dirty = false;
  drawn = `${pose.x},${pose.y},${pose.yaw},${pose.pitch}`;
  state.onFrame?.();
  closet?.place();
}

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  move(dt);
  step(now);
  const walking = B.walking();
  if (B.frame(dt, now, want, glide?.walk)) dirty = true;
  if (walking && !B.walking()) held = null;
  const t = Math.min(1, (now - shift.t0) / 240), k = 1 - (1 - t) ** 3;
  const sx = shift.from[0] + (shift.to[0] - shift.from[0]) * k, sy = shift.from[1] + (shift.to[1] - shift.from[1]) * k;
  if (sx !== shift.x || sy !== shift.y) { shift.x = sx; shift.y = sy; dirty = true; }
  if (closet?.frame(dt)) dirty = true;
  if (photo) {
    const want = asked && match(asked.stop);
    const resting = !!want && !(glide?.d > 0.005) && Math.hypot(asked.stop.pos[0] - pose.x, asked.stop.pos[1] - pose.y) < 0.005 && !closet?.blocks(asked.stop, photo.shown);
    if (photo.step({ want, resting, why, dt, position: [pose.x, eye, -pose.y] })) dirty = true;
    const now = photo.status(want);
    if (now !== photoState) {
      const { by } = asked ?? {};
      photoState = now;
      if (now === 'failed') { unask('button'); photoState = 'live'; }
      state.onPhoto?.(now, by);
    }
    zoomFrame(dt);
  }
  if (hover?.find) {  // the mouse moved, or the zoom changed under it: one ray per frame at most
    const door = !!closet?.over(hover.cx, hover.cy);
    canvas.classList.toggle('press', door);
    if (door) hover = null;
    else hover = floorAt(hover.cx, hover.cy).spot;
  }
  if (stepHold(dt)) dirty = true;
  placeRing(now);
  if (now - lastMarkers > 250 && world.children.length) { lastMarkers = now; updateMarkers(); }
  if (dirty || drawn !== `${pose.x},${pose.y},${pose.yaw},${pose.pitch}`) draw();  // nothing moved: no new frame
}
