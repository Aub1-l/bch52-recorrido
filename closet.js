// Laundry closets that open (UI-SPEC-BUILDING 2.8, SCENE-CONTRACT section 12). A press on the doorway or its label slides one panel over the
// other and shows the inside. The walk map never changes: the doorway is a wall, open or shut. viewer.js fetches this file after the first
// load, and only when manifest.json lists closets. Tested by tools/closet.test.mjs, on the real flat with made-up panels.
import { pick, textWidth } from './labels.js';
import { STRINGS } from './strings.js';

Object.assign(STRINGS, {
  "closet.open": ["Abrir", "Open"],
  "closet.close": ["Cerrar", "Close"],
  "closet.open.aria": ["Abrir el clóset de lavado", "Open the laundry closet"],
  "closet.close.aria": ["Cerrar el clóset de lavado", "Close the laundry closet"],
  "live.closet.open": ["Clóset de lavado abierto.", "Laundry closet open."],
  "live.closet.close": ["Clóset de lavado cerrado.", "Laundry closet closed."],
  "door.opening": ["Abriendo la puerta", "Opening the door"],
  "load.failed": ["No se pudo cargar: {room}.", "Couldn't load: {room}."],
});

const SLIDE = 0.5;                   // seconds from shut to open
const RETRY = 2000, BUSY = 300;      // ms: before the second try, and before the label says it is waiting
const REACH = 4, BESIDE = 0.5;       // metres from the label point, and from the stop that stands for the closet
const TOUCH = 0.05;                  // metres: a ray that gets this close has arrived
const DEG = Math.PI / 180;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const twice = (load) => load().catch(() => sleep(RETRY).then(load));
const numbers = (a, n) => Array.isArray(a) && a.length === n && a.every(Number.isFinite);

// What is wrong with an entry of manifest.closets, or undefined. tools/validate.py checks more; here a bad entry only leaves its doors shut.
function problem(c, { rooms, files }) {
  const has = (id) => rooms.some((r) => r.id === id), leaves = Array.isArray(c?.leaves) ? c.leaves : [], slides = leaves.filter((l) => l?.slide);
  if (typeof c?.model !== 'string' || (files && ['.glb', '_lm.json'].some((end) => !files[`scene/${c.model}${end}`]))) return 'its inside is missing';
  if (!has(c.room) || !Array.isArray(c.needs ?? []) || !(c.needs ?? []).every(has)) return 'it names a room that is not in the tour';
  if (leaves.length !== 2 || !leaves.every((l) => typeof l?.object === 'string')) return 'it needs both panels';
  if (slides.length !== 1 || !numbers(slides[0].slide, 2) || !Math.hypot(...slides[0].slide)) return 'one panel needs a "slide"';
  if (!numbers(c.label, 3)) return 'it has no label point';
}

// v: what viewer.js lends (its showClosets()). ui, from ui.js: { t, say, render, message(text, { act }), hideMessage, name(stop), stopOf(model) }
export function makeClosets(v, ui) {
  const { THREE, pose, state } = v, { t } = ui, ray = new THREE.Raycaster();
  const ghost = new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide });   // never drawn, but pointer rays meet it
  const closets = [];
  for (const entry of Array.isArray(v.manifest.closets) ? v.manifest.closets : []) {
    const wrong = problem(entry, v.manifest);
    if (wrong) console.warn(`closet ${entry?.id}: ${wrong}, so its doors stay shut`);
    // k: how far it is open, 0 to 1, on its way to `to`; asked: a press that waits, { since, told }; quiet: a photo shuts it, so nothing is said
    else closets.push({ ...entry, label: entry.label.map((n, i) => (i === 2 ? n + (v.lift ?? 0) : n)), needs: entry.needs ?? [], k: 0, to: 0, asked: null, quiet: false, inside: null, getting: null, leaf: null, broken: false, seen: false, clear: false, shows: false, said: null, from: new Map() });
  }
  let before = [];
  state.widthOf ??= (s) => textWidth(ui.name(s)) + 24;

  // --- the doors -----------------------------------------------------------------------------
  // Once their room is there. From then on, pointer rays meet a ghost of the moving panel where it stands when shut, and never the panel
  // itself or the inside. So a tap from too far away, the floor ring and the markers do the same whether the closet is open or shut.
  function hang(c) {
    const found = c.leaves.map((l) => v.find(l.object)), missing = c.leaves.find((_, i) => !found[i]);
    if (missing) {
      c.broken = true;
      console.warn(`closet ${c.id}: no object "${missing.object}" in ${c.room}, so its doors stay shut`);
      return;
    }
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], p = new THREE.Vector3();
    for (const o of found) {
      o.updateWorldMatrix(true, true);
      o.traverse((m) => {
        const at = m.geometry?.attributes.position;
        for (let i = 0; i < (at?.count ?? 0); i++) {
          p.fromBufferAttribute(at, i).applyMatrix4(m.matrixWorld);
          [p.x, -p.z, p.y].forEach((n, k) => { lo[k] = Math.min(lo[k], n); hi[k] = Math.max(hi[k], n); });
        }
      });
    }
    const leaf = found[c.leaves.findIndex((l) => l.slide)], still = leaf.clone();
    still.traverse((m) => { m.name = ''; if (m.isMesh) m.material = ghost; });
    leaf.parent.add(still);
    leaf.traverse((m) => m.layers.set(1));   // drawn, but skipped by pointer rays
    const [dx, dy] = c.slide = c.leaves.find((l) => l.slide).slide, across = Math.abs(dx) >= Math.abs(dy) ? 1 : 0;   // the axis a visitor looks in along
    const side = Math.sign(c.label[across] - (lo[across] + hi[across]) / 2);
    Object.assign(c, { leaf, x: leaf.position.x, z: leaf.position.z, lo, hi, across, side, face: side < 0 ? lo[across] : hi[across], middle: lo.map((n, k) => (n + hi[k]) / 2) });
    makeButton(c);
    get(c).catch((err) => console.warn(err));
  }
  const shut = (c) => !c.k && !c.to;
  function slide(c, to, quiet = false) {
    Object.assign(c, { to, quiet, asked: null });
    if (to) v.endPhoto();   // any request for a photo ends, as with P
  }
  function move(c, dt) {
    c.k = v.reduced.matches ? c.to : c.to ? Math.min(1, c.k + dt / SLIDE) : Math.max(0, c.k - dt / SLIDE);
    const k = v.ease(c.k);
    c.leaf.position.x = c.x + c.slide[0] * k;
    c.leaf.position.z = c.z - c.slide[1] * k;
    c.inside.visible = c.k > 0;
    if (c.k === c.to && !c.quiet) ui.say(t(c.to ? 'live.closet.open' : 'live.closet.close'));
  }

  // --- loading -------------------------------------------------------------------------------
  const ready = (c) => !!c.inside && c.needs.every((id) => state.rooms.has(id));
  const get = (c) => (c.getting ??= twice(() => read(c)).catch((err) => { c.getting = null; throw err; }));
  async function read(c) {   // the inside: as viewer.js addRoom(), with one lightmap for both looks of the flat, and its room's reflections
    const base = `scene/${c.model}`;
    try {
      const [glb, lm] = await Promise.all([v.bytes(`${base}.glb`), v.json(`${base}_lm.json`)]);
      if (typeof lm.file !== 'string' || !(lm.range > 0)) throw new Error(`${base}_lm.json needs "file" and a "range" above 0`);
      const [lightMap, gltf] = await Promise.all([v.image(`scene/${lm.file}`), new THREE.GLTFLoader().parseAsync(glb, '')]);
      v.asLightMap(lightMap);
      const { probed, probe } = v.room(c.room), made = new Map();   // asked for last: the furniture may have changed meanwhile
      gltf.scene.traverse((o) => {
        if (!o.isMesh) return;
        o.layers.set(1);
        const name = o.material.name, def = v.manifest.materials?.[name];
        if (o.userData.lightmap ?? o.parent.userData.lightmap) Object.assign(o.material, { lightMap, lightMapIntensity: lm.range * Math.PI });
        else {
          if (def) o.material = made.get(name) ?? made.set(name, v.unlit(def, probe, o.material)).get(name);
          o.material.name = name;
          if (!o.material.isMeshBasicMaterial) { o.material.envMap = probe; probed.add(o.material); }   // changes with its room (viewer.js dress())
        }
        v.named(name, o.material);
      });
      gltf.scene.visible = false;
      v.world.add(gltf.scene);
      c.inside = gltf.scene;
      v.finishes();   // those picked before it arrived
    } finally { v.forget(base); }
  }
  // A press that has to wait: what is missing loads now, whatever else is loading.
  async function fetchFor(c, asked) {
    const rooms = c.needs.filter((id) => !state.rooms.has(id));
    const failed = (await Promise.allSettled([get(c), ...rooms.map((id) => twice(() => v.loadRoom(id)))])).find((r) => r.reason);
    if (rooms.length) ui.render();
    if (!failed) return;
    console.warn(failed.reason);
    if (c.asked !== asked) return;   // nobody waits any more
    c.asked = null;
    c.failed = true;
    ui.message(t('load.failed', { room: t(`room.${c.model}`) }), { act: () => { if (shut(c) && !c.asked) press(c); } });
  }

  // --- what a visitor can do -----------------------------------------------------------------
  const home = () => (pose.floor ?? v.flat) === v.flat;   // the flat these closets are in (viewer.js passes 201's)
  const infront = (c, x, y) => ([x, y][c.across] - c.face) * c.side > 0;
  const near = (c) => home() && infront(c, pose.x, pose.y) && Math.hypot(pose.x - c.label[0], pose.y - c.label[1]) <= REACH;
  function beside(c) {
    const s = home() && ui.stopOf(c.model);
    return !!s && Math.hypot(pose.x - s.pos[0], pose.y - s.pos[1]) <= BESIDE;
  }
  const available = (c) => (near(c) && c.seen) || beside(c);
  // Is nothing in the way between an eye at (x, y) and a point? Glass isn't in the way.
  function open(x, y, [px, py, pz]) {
    const from = new THREE.Vector3(x, v.eye, -y), way = new THREE.Vector3(px, pz, -py).sub(from);
    ray.far = way.length() - TOUCH;
    ray.set(from, way.normalize());
    const hit = ray.intersectObject(v.world, true).some((h) => v.shown(h) && !h.object.material.transparent);
    ray.far = Infinity;
    return !hit;
  }
  const PARTS = [0.1, 0.5, 0.9];
  const sees = (c, x, y) => infront(c, x, y) && PARTS.some((a) => PARTS.some((b) => {
    const p = [0, 0, c.lo[2] + (c.hi[2] - c.lo[2]) * b];
    p[c.across] = c.face; p[1 - c.across] = c.lo[1 - c.across] + (c.hi[1 - c.across] - c.lo[1 - c.across]) * a;
    return open(x, y, p);
  }));
  function press(c, key = false) {
    if (c.failed) { c.failed = false; ui.hideMessage(); }
    if (c.to) slide(c, 0);
    else if (c.asked) c.asked = null;   // another press takes it back
    else {
      c.asked = { since: performance.now(), told: false };
      if (!ready(c)) fetchFor(c, c.asked);
    }
    if (key && !corners(c).some((p) => v.screen(...p))) v.turnToward(c.middle);
    v.redraw();
  }
  function corners(c) {
    const out = [c.middle];
    for (const a of [c.lo, c.hi]) for (const z of [c.lo[2], c.hi[2]]) { const p = [0, 0, z]; p[c.across] = c.face; p[1 - c.across] = a[1 - c.across]; out.push(p); }
    return out;
  }
  // The closet whose doorway (the box round both shut panels) is under this point of the screen, with nothing in front of it, or undefined.
  function doorway(cx, cy) {
    const r = v.canvas.getBoundingClientRect();
    ray.setFromCamera({ x: (cx - r.left) / r.width * 2 - 1, y: -(cy - r.top) / r.height * 2 + 1 }, v.camera);
    const { origin: o, direction: d } = ray.ray, from = [o.x, -o.z, o.y], to = [d.x, -d.z, d.y];
    let hit;
    return closets.find((c) => {
      if (!c.leaf || !near(c)) return false;
      let t0 = 0, t1 = Infinity;
      for (let k = 0; k < 3; k++) {
        const [a, b] = [(c.lo[k] - from[k]) / to[k], (c.hi[k] - from[k]) / to[k]];
        t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b));
      }
      if (!(t0 <= t1)) return false;
      hit ??= ray.intersectObject(v.world, true).find(v.shown) ?? { distance: Infinity };
      return hit.distance > t0 - TOUCH;
    });
  }

  // --- the label: a real button, for the keyboard and screen readers too --------------------
  const word = (c) => (c.asked?.told ? 'door.opening' : c.to ? 'closet.close' : 'closet.open');
  function makeButton(c) {
    const b = c.button = document.createElement('button');
    b.classList.add('closet', 'off');
    b.hidden = true;
    b.append(document.createElement('span'));
    b.addEventListener('click', () => press(c, true));   // Enter, Space or a screen reader. Taps on it go through the canvas, so a drag that starts on it turns the view
    for (const type of ['focus', 'blur']) b.addEventListener(type, () => v.redraw());
    document.getElementById('ui').append(b);             // last: after reset view
  }
  const focused = (c) => document.activeElement === c.button && c.button.matches(':focus-visible');
  function label(c) {   // what the button says, and whether it is there at all
    if (c.asked && !c.asked.told && !ready(c) && performance.now() - c.asked.since > BUSY) {
      c.asked.told = true;
      ui.say(t('door.opening'));
    }
    const there = available(c), key = word(c), text = t(key), said = `${there} ${key} ${text}`;
    if (said === c.said) return false;
    const b = c.button;
    if (!there && document.activeElement === b) document.getElementById('room').focus({ preventScroll: true });
    c.said = said;
    b.hidden = !there;
    b.firstElementChild.textContent = text;
    b.setAttribute('aria-label', key === 'door.opening' ? text : t(`${key}.aria`));
    if (key === 'door.opening') b.setAttribute('aria-busy', 'true'); else b.removeAttribute('aria-busy');
    return true;
  }
  const width = (c) => textWidth(t(word(c))) + 24 + (c.asked?.told ? 20 : 0);
  // Which labels compete for the three places: those of the doorways in reach, with nothing between them and the eye (2.5).
  function candidates() {
    return closets.flatMap((c) => {
      const close = c.leaf && near(c);
      c.seen = !!close && sees(c, pose.x, pose.y);
      c.clear = c.seen && open(pose.x, pose.y, c.label);
      const p = c.clear && v.screen(...c.label);
      return p ? [{ id: `closet ${c.id}`, x: p.x, y: p.y, w: width(c) }] : [];
    });
  }
  function show(ids) {
    let changed = false;
    for (const c of closets) {
      const on = ids.includes(`closet ${c.id}`);
      if (on !== c.shows) { c.shows = on; changed = true; }
    }
    return changed;
  }

  const api = {
    closets,   // for the tests
    drop() {   // its flat was freed (building.js): each closet goes back to how it was before its room came, and hangs again when it comes back
      for (const c of closets) {
        c.inside?.removeFromParent();
        c.inside?.traverse((o) => { if (o.isMesh) { o.material.lightMap?.dispose(); o.material.dispose(); o.geometry.dispose(); } });
        c.button?.remove?.();
        Object.assign(c, { inside: null, getting: null, leaf: null, button: null, k: 0, to: 0, asked: null, seen: false, shows: false });
      }
    },
    press,
    // Every frame. True: draw again.
    frame(dt) {
      let changed = false;
      for (const c of closets) {
        if (!c.leaf && !c.broken && state.rooms.has(c.room)) hang(c);
        if (!c.leaf) continue;
        if (c.asked && (state.covered || !available(c))) c.asked = null;   // a jump behind the travel card (the building), or walked away
        if (c.asked && ready(c)) {
          v.endPhoto();   // a photo closes first
          if (!v.photoUp()) slide(c, 1);
        }
        if (c.k !== c.to) { move(c, dt); changed = true; }
        if (label(c)) changed = true;
      }
      return changed;
    },
    // After every drawn frame: the pill follows its point. With the keyboard on it, it always shows: at a free edge if its point is off screen.
    place() {
      for (const c of closets) if (c.button && !c.button.hidden) {
        const b = c.button, p = v.screen(...c.label), key = focused(c);
        b.classList.toggle('off', !(p && c.shows) && !key);
        const at = key ? inView(c, p) : p;
        if (at) b.style.transform = `translate3d(${at.x}px, ${at.y}px, 0)`;
      }
    },
    cancel() { for (const c of closets) c.asked = null; },   // a jump, or asking for a photo
    // A tap on a label: true if it was one.
    tapLabel(x, y) {
      const c = closets.find((o) => {
        if (!o.button || o.button.hidden || o.button.classList.contains('off')) return false;
        const r = o.button.firstElementChild.getBoundingClientRect(), up = Math.max(0, (44 - r.height) / 2);   // the pill, 44 px tall to a finger
        return x >= r.left && x <= r.right && y >= r.top - up && y <= r.bottom + up;
      });
      if (c) press(c);
      return !!c;
    },
    tapDoor(x, y) { const c = doorway(x, y); if (c) press(c); return !!c; },
    over: (x, y) => !!doorway(x, y),
    // Does a closet hold up the photo of this stop? The photos show it shut, so one whose doorway can be seen from there shuts first, once the
    // photo is ready to appear, and stays shut (1.1). shown = views.js `shown`.
    blocks(stop, shown) {
      const now = `${state.rooms.size} ${state.furnished}`;
      let wait = false;
      for (const c of closets) if (c.leaf && !shut(c)) {
        const last = c.from.get(stop.id);
        if (last?.now !== now) c.from.set(stop.id, { now, sees: sees(c, ...stop.pos) });
        if (!c.from.get(stop.id).sees) continue;
        wait = true;
        if (c.to && shown.held > (shown.key ? 1 : 0)) slide(c, 0, true);
      }
      return wait;
    },
    candidates, show,
    // Without the building: `stops` (a Set of ids) already has the stops that would show. Near a closet, its label shares their three places.
    labels(stops) {
      const mine = candidates();
      let now = [];
      if (mine.length) {
        const items = v.stops.filter((s) => stops.has(s.id)).flatMap((s) => { const p = v.screen(s.pos[0], s.pos[1], 1.1); return p ? [{ id: s.id, x: p.x, y: p.y, w: state.widthOf(s) }] : []; });
        now = pick([...items, ...mine], v.canvas.clientWidth / 2, v.canvas.clientHeight / 2, before);
        for (const { id } of items) if (!now.includes(id)) stops.delete(id);
      }
      before = now;
      if (show(now)) v.redraw();
    },
  };
  function inView(c, p) {
    const w = v.canvas.clientWidth, half = width(c) / 2 + 16, [sx, sy] = v.shift.to;   // an open sheet covers twice the shift (viewer.js setShift)
    const left = Math.max(0, -2 * sx) + half, right = w - Math.max(0, 2 * sx) - half, top = document.getElementById('top').getBoundingClientRect().bottom + 30;
    const bottom = Math.min(v.canvas.clientHeight - 2 * sy, document.getElementById('bar').getBoundingClientRect().top) - 30;
    if (p && p.x >= left && p.x <= right && p.y >= top && p.y <= bottom) return p;
    const turn = ((Math.atan2(c.label[1] - pose.y, c.label[0] - pose.x) / DEG - pose.yaw + 540) % 360 + 360) % 360 - 180;
    return { x: turn > 0 ? left : right, y: top };   // just under the top row, on the side it lies: nothing else is there
  }
  for (const c of closets) if (state.rooms.has(c.room)) hang(c);
  return api;
}
