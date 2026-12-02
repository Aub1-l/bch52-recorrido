// BCH52 tour, the 3D side: loads rooms as SCENE-CONTRACT.md describes, walks, swaps finishes.
// No text and no layout here; ui.js draws the interface and calls the functions exported below.
// Plan coordinates are flat.json metres: three.js position = (x, height, -y); yaw 0 = +x, counterclockwise toward +y.
// THREE is a minified bundle holding only the names this file uses: after using a new one,
// run tools/build-vendor.sh again.
import * as THREE from './vendor/three-0.187.0/three.min.js';
import { walkable as onFloor, clear as straight, route, walk } from './walk.js';

const DEG = Math.PI / 180;
const PITCH = [-70, 60];
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const $ = (id) => document.getElementById(id);

export const pose = { x: 0, y: 0, yaw: 0, pitch: 0 };  // live camera, read by the mini-map
export const state = {
  controls: 'default',   // or 'alt': touch drags walk, taps turn (UI-SPEC 4.1)
  turned: 0, walked: 0,  // degrees and metres so far, for the hint card and the nudges
  dragging: false,
  current: null,         // id of the stop the camera is at: it gets no marker
  furnished: true,       // false while the flat is shown without its loose furniture (setFurnished)
  rooms: new Set(),      // ids of the rooms loaded so far
  visible: new Set(),    // ids of the stops whose marker shows
  hint: false,           // pulse a floor ring ahead of the camera (walk nudge)
  onFrame: null, onLost: null, onStop: null, onTap: null,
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
const dressed = [];                // one per loaded room: what the furnished / unfurnished switch changes (setFurnished)
let furnished = true;
const mirrors = [];                // { live, still, at, n }: the planar reflection, the probe-lit mesh it stands in for, centre and normal
export const stats = { rayMs: 0, drawMs: 0, triangles: 0, calls: 0 };  // last pointer ray and last frame, for measuring (not shown)
const shift = { x: 0, y: 0, from: [0, 0], to: [0, 0], t0: -1e9 };

export const walkable = (x, y) => onFloor(walls, x, y);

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
  camera.fov = w >= h ? 62 : 78;  // UI-SPEC 8, rotation
  camera.updateProjectionMatrix();
  dirty = true;
}

// --- loading --------------------------------------------------------------------------------
const got = new Map();  // path -> bytes, so "try again" fetches only what failed
async function bytes(path, onBytes) {
  if (got.has(path)) return got.get(path);
  let counted = 0;
  try {
    const r = await fetch(path);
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
export async function loadRoom(id, onBytes) {
  const base = `scene/${id}`;
  try { await addRoom(id, base, onBytes); } catch (err) { for (const path of [...got.keys()]) if (path.startsWith(base)) got.delete(path); throw err; }
}

async function addRoom(id, base, onBytes) {
  const [glb, lm, room] = await Promise.all([bytes(`${base}.glb`, onBytes), json(`${base}_lm.json`, onBytes), json(`${base}_room.json`, onBytes)]);
  const ok = (p) => Array.isArray(p) && p.length > 2 && p.every((q) => Array.isArray(q) && q.length === 2 && q.every(Number.isFinite));
  if (!ok(room.polygon)) throw new Error(`${base}_room.json has no usable "polygon"`);
  if (typeof lm.file !== 'string' || !(lm.range > 0)) throw new Error(`${base}_lm.json needs "file" and a "range" above 0`);
  const [lightMap, probe, gltf] = await Promise.all([image(`scene/${lm.file}`, onBytes), image(`${base}_probe.jpg`, onBytes), new THREE.GLTFLoader().parseAsync(glb, '')]);
  for (const m of room.mirrors ?? []) if (!gltf.scene.getObjectByName(m.object)) throw new Error(`${base}.glb has no object named "${m.object}" (mirror in _room.json)`);
  asLightMap(lightMap); asProbe(probe);
  // d: the two looks of this room. `full` is what was baked with the furniture; `bare` (lightmap, probe and walk map of the
  // unfurnished flat) is fetched the first time it is asked for.
  const d = { base, room, furniture: [], lit: new Set(), probed: new Set(), bare: null, empty: null,
    full: { lightMap, intensity: lm.range * Math.PI, probe, blocked: room.blocked } };  // three.js divides lightmap light by PI

  const made = new Map();
  gltf.scene.traverse((o) => {
    if (o.userData.furniture) d.furniture.push(o);  // a loose piece, plant, bedding or decor object (SCENE-CONTRACT.md section 4)
    if (!o.isMesh) return;
    if ((o.geometry.index ?? o.geometry.attributes.position).count / 3 > DENSE) o.layers.set(1);  // drawn, but skipped by pointer rays
    const name = o.material.name;
    if (o.userData.lightmap ?? o.parent.userData.lightmap) {  // an object with several materials arrives as a group of meshes
      if (!o.geometry.attributes.uv1) console.warn(`${id}: "${o.name}" has no second UV set (TEXCOORD_1), so it will render black`);
      d.lit.add(o.material);
    } else if (manifest.materials[name]) {
      o.material = made.get(name) ?? made.set(name, unlit(manifest.materials[name], probe, o.material)).get(name);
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
    mirrors.push({ live: mirror, still: gltf.scene.getObjectByName(m.object), at: m.center, n: m.normal });
  }
  if (!furnished) await bare(d).catch(() => bare(d));  // a room that arrives after the switch never shows its furnished light on an empty floor
  dress(d);
  dressed.push(d);
  world.add(gltf.scene, ...live);
  walls.push(room);
  state.rooms.add(id);
  for (const path of [...got.keys()]) if (path.startsWith(base)) got.delete(path);
  for (const c of chosen.values()) apply(c);  // finishes picked before this room arrived
  dirty = true;
}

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
    const [lightMap, probe] = await Promise.all([image(`scene/${lm.file}`), image(`${d.base}_probe_empty.jpg`)]);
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
  if (fade) snapshot();
  furnished = state.furnished = on;
  dressed.forEach(dress);
  if (on && !walkable(pose.x, pose.y)) {  // the visitor stood where a bed, the sofa or a table has come back: to the nearest free spot
    const s = stops.find((o) => o.id === state.current) ?? stops[0];
    const p = standing(pose) ?? { x: s.pos[0], y: s.pos[1] };
    pose.x = p.x; pose.y = p.y;
  }
  glide = null; held = null; dirty = true;
}

// --- finishes -------------------------------------------------------------------------------
const textures = new Map();  // "file|repeat" -> promise of a texture
function finishTexture(file, repeat = 1) {
  const key = `${file}|${repeat}`;
  if (!textures.has(key)) {
    const source = textures.get(file) ?? textures.set(file, new THREE.TextureLoader().loadAsync(file)).get(file);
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
  if (fade) snapshot();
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
  old.style.transition = 'none'; old.style.opacity = 1;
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
function placeRing(now) {
  let p = held ?? hover;
  let scale = 1;
  if (!p && state.hint) {
    const a = pose.yaw * DEG;
    const d = [2.5, 2, 1.5, 1].find((m) => walkable(pose.x + m * Math.cos(a), pose.y + m * Math.sin(a)));
    if (d) p = { x: pose.x + d * Math.cos(a), y: pose.y + d * Math.sin(a) };
    if (!reduced.matches) { scale = 1 + 0.15 * Math.abs(Math.sin(now / 1200 * Math.PI)); dirty = true; }
  }
  const key = p ? `${p.x},${p.y},${scale}` : '';
  if (key !== ring.name) { ring.name = key; dirty = true; }
  ring.visible = !!p;
  if (p) { ring.position.set(p.x, 0.012, -p.y); ring.scale.setScalar(scale); }
}

function updateMarkers() {
  const near = stops.filter((s) => s.id !== state.current && state.rooms.has(s.room))
    .map((s) => ({ s, d: Math.hypot(s.pos[0] - pose.x, s.pos[1] - pose.y) }))
    .filter((o) => o.d <= 8 && o.d > 0.5).sort((a, b) => a.d - b.d);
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
const clear = (a, b) => straight(walls, [a.x, a.y], [b.x, b.y]);
function cut(to) {  // reduced motion, or a jump whose straight line crosses a wall: fade to basalt and back
  const fade = $('fade');
  fade.style.opacity = 1;
  setTimeout(() => { Object.assign(pose, to); held = null; dirty = true; fade.style.opacity = 0; }, 150);
}
// Glide to a pose (any of x, y, yaw, pitch). walk: go there on foot, round walls and furniture (walk.js route); where no way
// exists (a tap inside the shower), head straight for it and stop at the first obstacle.
export function glideTo(to, { walk = false, ms } = {}) {
  const target = { ...pose, ...to };
  target.pitch = clamp(target.pitch, ...PITCH);
  const way = walk && route(walls, [pose.x, pose.y], [target.x, target.y]);
  const path = [[pose.x, pose.y], ...(way || [[target.x, target.y]])];
  const along = path.map((p, i) => (i ? Math.hypot(p[0] - path[i - 1][0], p[1] - path[i - 1][1]) : 0));
  const d = along.reduce((a, b) => a + b);
  if (reduced.matches || (!walk && d > 0.01 && !clear(pose, target))) return cut(target);
  glide = { from: { ...pose }, to: target, path, along, d, dyaw: turn(pose.yaw, target.yaw), t0: performance.now(), ms: ms ?? (walk ? clamp(d / 2.4 * 1000, 600, 8000) : clamp(d / 3.5 * 1000, 600, 1400)), walk, planned: !!way, last: 0, stuck: false, looks: 'yaw' in to };
}
export const goToStop = (s) => { held = null; glideTo({ x: s.pos[0], y: s.pos[1], yaw: s.yaw, pitch: s.pitch }); };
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
  return { floor: hit && hit.point.y < 1.2 ? { x: hit.point.x, y: -hit.point.z } : null, yaw: Math.atan2(-dir.z, dir.x) / DEG, pitch: Math.asin(dir.y) / DEG };
}

// A click on furniture, or close to a wall, still walks: to the nearest spot where a body fits, up to 1.2 m away.
function standing(p) {
  if (!p || walkable(p.x, p.y)) return p;
  for (let r = 0.1; r < 1.25; r += 0.1) for (let i = 0; i < 16; i++) {
    const x = p.x + r * Math.cos(i * Math.PI / 8), y = p.y + r * Math.sin(i * Math.PI / 8);
    if (walkable(x, y)) return { x, y };
  }
  return null;
}

function tap(e, alt) {
  if (state.onTap?.(e.clientX, e.clientY)) return;
  const { floor, yaw, pitch } = floorAt(e.clientX, e.clientY);
  const s = floor && stops.find((o) => state.visible.has(o.id) && Math.hypot(o.pos[0] - floor.x, o.pos[1] - floor.y) < 0.3);
  if (s) return state.onStop?.(s);
  if (alt) return glideTo({ yaw, pitch }, { ms: 500 });
  const spot = standing(floor);
  if (spot) { held = spot; glideTo(spot, { walk: true }); }
}

const keys = new Set();
const stick = { f: 0, turn: 0 };
const body = { x: 0, y: 0, side: 1, nap: 0, way: null };  // what walk.js walk() keeps between two steps
let wheel = 0;
function input() {
  let p = null;  // the one pointer that is down
  const joy = $('joy');
  canvas.addEventListener('pointerdown', (e) => {
    if (p || e.button > 0) return;
    p = { id: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, t: performance.now(), far: 0, alt: state.controls === 'alt' && e.pointerType === 'touch', touch: e.pointerType === 'touch' };
    canvas.setPointerCapture(e.pointerId);  // keep the drag when the finger leaves the canvas
    hover = null;
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!p) { if (e.pointerType === 'mouse') hover = { cx: e.clientX, cy: e.clientY, find: true }; return; }
    if (e.pointerId !== p.id) return;
    p.far = Math.max(p.far, Math.hypot(e.clientX - p.x0, e.clientY - p.y0));
    if (p.far >= (p.touch ? 8 : 6) && !state.dragging) { state.dragging = true; canvas.classList.add('grabbing'); if (glide?.looks) glide.looks = false; }
    if (p.alt) {
      if (state.dragging) {
        const dx = clamp(e.clientX - p.x0, -48, 48), dy = clamp(e.clientY - p.y0, -48, 48);
        stick.f = -dy / 48; stick.turn = -dx / 48 * 70;
        joy.hidden = false;
        joy.style.transform = `translate3d(${p.x0}px, ${p.y0}px, 0)`;
        joy.firstElementChild.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
      }
    } else {
      const k = p.touch ? 0.30 : 0.22;  // degrees per pixel; the scene follows the finger
      pose.yaw += (e.clientX - p.x) * k;
      pose.pitch = clamp(pose.pitch + (e.clientY - p.y) * k, ...PITCH);
      state.turned += Math.hypot(e.clientX - p.x, e.clientY - p.y) * k;
    }
    p.x = e.clientX; p.y = e.clientY;
  });
  const release = (e) => {
    if (!p || e.pointerId !== p.id) return;
    const quick = e.type === 'pointerup' && !state.dragging && performance.now() - p.t < 300;
    const alt = p.alt;
    p = null; state.dragging = false; stick.f = stick.turn = 0; joy.hidden = true;
    canvas.classList.remove('grabbing');
    if (quick) tap(e, alt);
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('pointerleave', () => { hover = null; });
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); wheel = clamp(wheel - Math.sign(e.deltaY) * 0.25, -1, 1); }, { passive: false });
  addEventListener('keydown', (e) => { if (!e.metaKey && !e.ctrlKey && !e.altKey) keys.add(e.code); });
  addEventListener('keyup', (e) => keys.delete(e.code));
  addEventListener('blur', () => keys.clear());
}
const key = (...codes) => (codes.some((c) => keys.has(c)) ? 1 : 0);

function move(dt) {
  // movement keys are ignored while focus is inside a sheet, so the arrows can move between swatches
  const free = !document.activeElement?.closest?.('.sheet, .modal, .card, [role="radiogroup"]');
  let f = stick.f, s = 0, rot = stick.turn;
  if (free) {
    f += key('KeyW', 'ArrowUp') - key('KeyS', 'ArrowDown');
    s += key('KeyD') - key('KeyA');
    rot += (key('ArrowLeft') - key('ArrowRight')) * 90;
  }
  let fd = f * (keys.has('ShiftLeft') || keys.has('ShiftRight') ? 2.4 : 1.4) * dt;
  let sd = s * 1.4 * dt;
  if (wheel) {  // 0.25 m a notch, spread over about 200 ms
    const step = Math.abs(wheel) < 0.002 ? wheel : wheel * Math.min(1, dt * 12);
    wheel -= step; fd += step;
  }
  if (rot) { pose.yaw += rot * dt; state.turned += Math.abs(rot * dt); }
  if (fd || sd) {
    glide = null; held = null;
    const a = pose.yaw * DEG;
    const dx = Math.cos(a) * fd + Math.sin(a) * sd, dy = Math.sin(a) * fd - Math.cos(a) * sd;
    const from = [pose.x, pose.y];
    const n = Math.ceil(Math.hypot(dx, dy) / 0.1);  // never more than 0.1 m between two wall tests, so a long frame cannot jump a wall
    if (body.x !== pose.x || body.y !== pose.y) Object.assign(body, { x: pose.x, y: pose.y, way: null });  // the visitor got here some other way (a tap, a stop)
    for (let i = 0; i < Math.min(n, 3); i++) walk(walls, body, dx / n, dy / n, performance.now());  // and at most 0.3 m a frame
    pose.x = body.x; pose.y = body.y;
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
  const s = glide.d * k, [x, y] = at(s), ok = !glide.walk || walkable(x, y);
  if (!ok || glide.stuck) {
    // A planned way may clip the clearance round a door jamb by a centimetre or two (route() tests it every 4 cm). Stopping there
    // left the visitor in that corner, where every further tap was refused (found at the baño 2 door, 30 Nov 2026). So on a way
    // that route() planned, the walk waits for the way to come out again, as long as that is within 0.1 m of where the visitor
    // last stood: a wall or a pane of glass with its clearance is 0.17 m or more, so neither is ever crossed. A walk with no
    // planned way (a tap inside the shower) stops at the first obstacle, as before.
    glide.stuck = true;
    if (!glide.planned || s - glide.last > 0.1) { glide = null; held = null; return; }
    if (!ok) { if (t === 1) { glide = null; held = null; } return; }
    glide.stuck = false;
  }
  glide.last = s;
  state.walked += Math.hypot(x - pose.x, y - pose.y);
  pose.x = x; pose.y = y;
  if (glide.looks) { pose.yaw = glide.from.yaw + glide.dyaw * k; pose.pitch = glide.from.pitch + (glide.to.pitch - glide.from.pitch) * k; }
  if (t === 1) { glide = null; held = null; }
}

function draw() {
  camera.position.set(pose.x, eye, -pose.y);
  camera.rotation.set(pose.pitch * DEG, pose.yaw * DEG - Math.PI / 2, 0);
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (shift.x || shift.y) camera.setViewOffset(w, h, shift.x, shift.y, w, h); else if (camera.view) camera.clearViewOffset();
  for (const m of mirrors) {  // a planar reflection draws the flat a second time: only for a visitor near the mirror and in front of it
    const dx = pose.x - m.at[0], dy = pose.y - m.at[1];
    m.live.visible = Math.hypot(dx, dy) < 4.5 && dx * m.n[0] + dy * m.n[1] > 0;
    m.still.visible = !m.live.visible;
  }
  const t0 = performance.now();
  renderer.render(scene, camera);
  Object.assign(stats, { drawMs: performance.now() - t0, triangles: renderer.info.render.triangles, calls: renderer.info.render.calls });
  dirty = false;
  drawn = `${pose.x},${pose.y},${pose.yaw},${pose.pitch}`;
  state.onFrame?.();
}

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  move(dt);
  step(now);
  const t = Math.min(1, (now - shift.t0) / 240), k = 1 - (1 - t) ** 3;
  const sx = shift.from[0] + (shift.to[0] - shift.from[0]) * k, sy = shift.from[1] + (shift.to[1] - shift.from[1]) * k;
  if (sx !== shift.x || sy !== shift.y) { shift.x = sx; shift.y = sy; dirty = true; }
  if (hover?.find) {  // the mouse moved: one ray per frame at most
    hover = standing(floorAt(hover.cx, hover.cy).floor);
  }
  placeRing(now);
  if (now - lastMarkers > 250 && world.children.length) { lastMarkers = now; updateMarkers(); }
  if (dirty || drawn !== `${pose.x},${pose.y},${pose.yaw},${pose.pitch}`) draw();  // nothing moved: no new frame
}
