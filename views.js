// Photo views (UI-SPEC-BUILDING.md section 1, SCENE-CONTRACT.md section 9): when the visitor asks for it, the Cycles picture taken from
// the stop they stand on lies over the live 3D. Fetched only once the tour has started and manifest.json names an index of views.
// Six cube faces, because one 8192 x 4096 panorama is larger than the 4096 px texture limit of many phones. The live 3D is the
// loading picture: nothing shows before all six faces are on the graphics card.
import * as THREE from './vendor/three-0.187.0/three.min.js';

const FLAT = '201';                                 // the flat of a stop without `space` (stops.json of 201)
const IN = 0.5, OUT = { walk: 0.16, button: 0.3 };  // seconds (1.2)
const WAIT = 4000;                                  // ms: the longest a choice waits for its photo
const R = 10;                                       // distance of the faces (any: they carry no parallax and no depth)
const FACES = {   // the same six as 02-blender/08_views.py: direction of the middle and up, in plan axes (x, y, height)
  px: [[1, 0, 0], [0, 0, 1]], nx: [[-1, 0, 0], [0, 0, 1]], py: [[0, 1, 0], [0, 0, 1]],
  ny: [[0, -1, 0], [0, 0, 1]], up: [[0, 0, 1], [-1, 0, 0]], dn: [[0, 0, -1], [1, 0, 0]],
};
const plan = ([x, y, z], k = 1) => [x * k, z * k, -y * k];
const frame = () => new Promise(requestAnimationFrame);
const free = (maps) => maps?.forEach((t) => t.dispose());

export async function photos(file, { scene, camera, renderer, reduced, ids, eye }) {
  const res = await fetch(file, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`${file}: ${res.status}`);
  const index = await res.json(), folder = file.replace(/[^/]*$/, '');
  const table = (o) => !!o && typeof o === 'object' && !Array.isArray(o);
  if (!table(index) || !Array.isArray(index.groups) || !table(index.base) || !table(index.views)) throw new Error(`${file} needs "groups", "base" and "views"`);
  for (const [key, v] of Object.entries(index.views)) {   // one broken entry loses its own photo, never a frame
    const ok = /^[A-Za-z0-9._-]+$/.test(key) && !key.includes('..')   // it goes into the address of the pictures
      && table(v) && Array.isArray(v.flats) && Array.isArray(v.position) && v.position.length === 2 && v.position.every(Number.isFinite) && table(v.shows);
    if (!ok) { console.warn(`${file}: "${key}" is not a view and is left out`); delete index.views[key]; }
  }
  const phone = matchMedia('(pointer: coarse)');   // a phone holds one view at a time, a computer two
  const box = new THREE.Group();
  box.renderOrder = 1;   // over the flat and its glass, under the floor ring and the markers (viewer.js gives those 2)
  box.visible = false;
  const names = Object.keys(FACES);
  const faces = Object.values(FACES).map(([mid, up]) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(2 * R, 2 * R), new THREE.MeshBasicMaterial({ transparent: true, depthTest: false, depthWrite: false, toneMapped: false }));   // Blender has already applied the tone curve
    m.position.set(...plan(mid, R));
    m.up.set(...plan(up));
    m.lookAt(0, 0, 0);
    m.layers.set(2);     // a layer of its own: the planar mirrors must reflect the flat, never the picture
    box.add(m);
    return m;
  });
  camera.layers.enable(2);
  scene.add(box);

  let on = null;    // { key, maps }: the view on the faces
  let next = null;  // { key, maps, ready }: the one loading, or on the graphics card and waiting; ready resolves to whether it is
  let opacity = 0, out = IN;

  async function load(key, job) {
    // Its own id in the address, so a browser never shows a stale face and fetches only the photos that changed. The id says what is
    // in the picture, not how finely it was rendered: the byte count tells two renders of the same scene apart.
    const maps = [], { id, bytes } = index.views[key], stamp = encodeURIComponent(`${id}-${bytes}`);
    try {
      for (let i = 0; i < names.length && next === job; i += 2) {   // two at a time, for small web servers
        const got = await Promise.allSettled(names.slice(i, i + 2).map((n) => new THREE.TextureLoader().loadAsync(`${folder}${key}/${n}.jpg?b=${stamp}`)));
        maps.push(...got.filter((g) => g.value).map((g) => g.value));
        const bad = got.find((g) => g.reason);
        if (bad) throw new Error(`photo ${key} did not load`, { cause: bad.reason });
      }
      for (const t of maps) {
        if (next !== job) break;
        t.colorSpace = THREE.SRGBColorSpace; t.generateMipmaps = false; t.minFilter = 1006;   // THREE.LinearFilter: mip levels would cost a third more memory
        renderer.initTexture(t);
        await frame();   // one upload a frame, so neither the glide nor the fade stutters
      }
    } catch (err) { free(maps); throw err; }
    if (next !== job) { free(maps); return false; }
    job.maps = maps;
    return true;
  }
  function start(key) {   // two tries, 2 s apart
    cancel();
    const job = (next = { key, maps: null, since: performance.now(), failed: false });
    job.ready = load(key, job).catch(async () => {
      await new Promise((done) => setTimeout(done, 2000));
      return next === job && load(key, job);
    }).catch((err) => { console.warn(err); job.failed = true; return false; });
    return job;
  }
  function cancel() { const job = next; next = null; free(job?.maps); }
  function put() {
    free(on?.maps);
    on = next; next = null;
    faces.forEach((m, i) => { m.material.map = on.maps[i]; m.material.needsUpdate = true; });
  }
  function drop() { free(on.maps); for (const m of faces) m.material.map = null; on = null; }

  return {
    // The view of a stop in the flat's present state, or null. Only an exact match counts: the stop's own spot and eye height, the
    // id this flat's photo must have today (manifest.json `photos`: 02-blender/fingerprint.py), the furniture, and every finish that shows. A missing id on either side never matches. A finish of any other group than those `index.groups`
    // lists has no pictures unless it is the base.
    match(stop, furnished, chosen) {
      const picks = Object.fromEntries([...chosen].map(({ group, option }) => [group.id, option]));
      if (Object.entries(picks).some(([id, o]) => !o.base && !index.groups.includes(id))) return null;
      const hit = Object.entries(index.views).find(([key, v]) => v.flats.includes(stop.space ?? FLAT) && v.stop === (stop.sid ?? stop.id) && v.id && v.id === ids[key] && v.eye === eye
        && v.furnished === furnished && Math.hypot(v.position[0] - stop.pos[0], v.position[1] - stop.pos[1]) < 0.001
        && Object.entries(v.shows).every(([id, o]) => (picks[id]?.id ?? index.base[id]) === o));
      return hit ? hit[0] : null;
    },
    // Before a finish or the furniture changes under an open photo: the new state's photo is on the graphics card first, so the one
    // gives way to the other (1.1). On a phone, or when nothing is open, there is nothing to wait for: it fades through the live 3D.
    async prepare(key) {
      if (!key || !opacity || key === on?.key || phone.matches) return;
      const job = next?.key === key && !next.failed ? next : start(key);
      job.held = true;
      await Promise.race([job.ready, new Promise((done) => setTimeout(done, WAIT))]);   // on a slow line the choice is made anyway and fades through the live 3D
      job.held = false;
    },
    // Once a frame, before drawing. want: the view asked for (null: none); resting: the camera is on its spot; why: how a photo ends
    // ('walk' or 'button'; 'state' is gone at once, under viewer.js snapshot()). Returns true when a new frame must be drawn.
    step({ want, resting, why, dt, position }) {
      const was = opacity, before = on;
      if (want !== on?.key) {
        if (next && next.key !== want && !(next.held && on?.key === want)) cancel();
        if (want && !next && !(phone.matches && on)) start(want);
      } else if (next && !next.held) cancel();
      const shown = on && on.key === want && resting;
      if (on && !shown) {
        if (want && resting && why === 'state' && next?.key === want && next.maps) put();   // photo to photo, the old frame fading over it
        else {
          out = why === 'state' || reduced.matches ? 0 : OUT[why] ?? OUT.walk;
          opacity = out ? Math.max(0, opacity - dt / out) : 0;
          if (!opacity) drop();
        }
      }
      if (!on && want && resting && next?.key === want && next.maps) put();
      if (on && on.key === want && resting && opacity < 1) opacity = reduced.matches || (before && before !== on) ? 1 : Math.min(1, opacity + dt / IN);
      box.visible = opacity > 0;
      box.position.set(...position);
      for (const m of faces) m.material.opacity = opacity;
      return was !== opacity || before !== on;
    },
    // 'photo' (fully in), 'loading', 'failed' or 'live': for the photo button and the tests
    status: (want) => (want && on?.key === want ? (opacity === 1 ? 'photo' : 'fading') : want && next?.key === want ? (next.failed ? 'failed' : 'loading') : 'live'),
    get shown() { return { key: on?.key ?? null, opacity, held: (on ? 1 : 0) + (next?.maps ? 1 : 0) }; },
  };
}
