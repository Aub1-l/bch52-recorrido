// The shared areas in the scene (building contract): reads <area>.glb and <area>.json, and turns the front doors' leaves. It uses only
// three.js names that viewer.js uses too, because the bundle holds no others (tools/build-vendor.sh). `v`: what viewer.js lends (its init()).
import { angle } from './doors.js';

// Without baked light: the plain base colour, shaded by which way each face points, so the shapes can be read.
function plain(v, mesh, def) {
  const m = mesh.material, normals = mesh.geometry.attributes.normal;
  if (def?.opacity < 1) return new v.THREE.MeshBasicMaterial({ color: new v.THREE.Color(def.color), transparent: true, opacity: def.opacity, depthWrite: false, side: v.THREE.DoubleSide });   // glass, as the materials table says
  if (!mesh.geometry.attributes.color) {   // steps and rods share one mesh, so it is shaded once
    const shade = normals.clone();
    for (let i = 0; i < normals.count; i++) {
      const up = normals.getY(i), k = 0.8 * normals.getX(i) ** 2 + (up > 0 ? 1 : 0.45) * up * up + 0.65 * normals.getZ(i) ** 2;
      shade.setXYZ(i, k, k, k);
    }
    mesh.geometry.setAttribute('color', shade);
  }
  return new v.THREE.MeshBasicMaterial({
    color: m.color.clone().multiplyScalar(0.4).addScalar(0.015), map: m.map, vertexColors: true, side: m.side,   // 0.4 is about white on screen at the tour's exposure
  });
}

// `area`: its entry in manifest.areas, { id, lit }; `data`: its <area>.json, which is read first. Nothing is added to the scene here, so
// a failed download leaves it as it was. Returns the model.
export async function readArea(v, area, data, onBytes) {
  const base = `scene/${area.id}`;
  const [glb, lm] = await Promise.all([v.bytes(`${base}.glb`, onBytes), area.lit && v.json(`${base}_lm.json`, onBytes)]);
  const [gltf, lightMap, probe] = await Promise.all([new v.THREE.GLTFLoader().parseAsync(glb, ''), lm && v.image(`scene/${lm.file}`, onBytes), lm && v.image(`${base}_probe.jpg`, onBytes)]);
  if (lm) { v.asLightMap(lightMap); v.asProbe(probe); }
  const made = new Map();   // glTF material -> the one drawn
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    const says = (k) => o.userData[k] ?? o.parent.userData[k];   // an object with several materials arrives as a group of meshes
    if (says('tap') === false) o.layers.set(1);   // drawn, but taps go through it (the rods)
    const m = o.material, def = data.materials?.[m.name], lit = lm && says('lightmap');
    if (!made.has(m)) {
      if (lit) Object.assign(m, { lightMap, lightMapIntensity: lm.range * Math.PI });   // as in viewer.js addRoom()
      else if (lm && !def) m.envMap = probe;
      made.set(m, lit || (lm && !def) ? m : def && (lm || def.type === 'basic') ? v.unlit(def, probe, m) : plain(v, o, def));
    }
    o.material = made.get(m);
    o.material.name = m.name;
  });
  return gltf.scene;
}

// --- front doors ----------------------------------------------------------------------------
// The leaf and its handle, hung on a pivot at the hinge, and what disappears while the door isn't shut. A missing object is named once in
// the console; the door still works.
export function hang(v, d) {
  const find = (names) => (names ?? []).flatMap((name) => {
    const o = v.world.getObjectByName(name);
    if (!o) console.warn(`door ${d.id}: no object "${name}" in the scene`);
    return o ?? [];
  });
  const leaf = find(d.objects), hide = find(d.hide), pivot = new v.THREE.Group(), meshes = [];
  if (leaf.length) {
    leaf[0].parent.add(pivot);
    pivot.position.set(d.hinge[0], 0, -d.hinge[1]);
    for (const o of leaf) { pivot.attach(o); o.traverse((m) => { if (m.isMesh) meshes.push(m); }); }
  }
  return { pivot, meshes, hide, drawn: '' };
}

// Draws the door as doors.js says. True if anything changed.
export function drawDoor(part, d) {
  const now = `${d.k} ${d.shown} ${d.state}`;
  if (now === part.drawn) return false;
  part.drawn = now;
  part.pivot.rotation.y = angle(d) * Math.PI / 180;
  part.pivot.visible = d.shown > 0;
  for (const o of part.hide) o.visible = d.state === 'shut';
  for (const m of part.meshes) {   // a copy of the material fades, because other things use the same one
    if (d.shown > 0 && d.shown < 1) {
      if (!m.userData.solid) { m.userData.solid = m.material; m.material = m.material.clone(); m.material.transparent = true; }
      m.material.opacity = d.shown;
    } else if (m.userData.solid) { m.material.dispose(); m.material = m.userData.solid; delete m.userData.solid; }
  }
  return true;
}

// --- while an area is still loading ----------------------------------------------------------
const PLASTER = '#F3F1EC', FALLBACK = 2.4;   // FALLBACK: "opening to the car park", building_common.json. ASSUMPTION there, so only if no top is found

// How high the opening at a link is above the floor, measured in the model: up from three points of its edge to what closes it.
// null when nothing is there. `z`: the floor, in the model's own (building) height.
export function headroom(v, model, l, z) {
  model.updateMatrixWorld(true);
  const ray = new v.THREE.Raycaster(), tops = [0.25, 0.5, 0.75].map((t) => {
    const o = new v.THREE.Vector3(l.a[0] + (l.b[0] - l.a[0]) * t, z + 0.3, -(l.a[1] + (l.b[1] - l.a[1]) * t)).add(new v.THREE.Vector3(0, model.position.y, 0));
    ray.set(o, new v.THREE.Vector3(0, 1, 0));
    const hit = ray.intersectObject(model, true)[0];
    return hit ? hit.point.y - model.position.y - z : null;
  });
  return tops.every((h) => h > 1.8 && h < 4) ? Math.min(...tops) : null;
}

// A plain plaster panel across an open doorway to an area that isn't there yet (UI-SPEC-BUILDING 5.3). The link is a wall until then.
export function panel(v, l, z, height) {
  const w = Math.hypot(l.edge[1][0] - l.edge[0][0], l.edge[1][1] - l.edge[0][1]), h = height ?? FALLBACK;
  const mesh = new v.THREE.Mesh(new v.THREE.PlaneGeometry(w, h), new v.THREE.MeshBasicMaterial({ color: new v.THREE.Color(PLASTER), toneMapped: false, side: v.THREE.DoubleSide }));
  mesh.name = `panel ${l.floors.join(' ')}`;
  mesh.position.set((l.edge[0][0] + l.edge[1][0]) / 2, z + h / 2, -(l.edge[0][1] + l.edge[1][1]) / 2);
  mesh.rotation.y = Math.atan2(l.edge[1][1] - l.edge[0][1], l.edge[1][0] - l.edge[0][0]);
  return mesh;
}

// Glass that looks onto an area that isn't there yet: opaque until it is. Returns what puts the glass back.
export function frost(v, o) {
  const glass = o.material;
  o.material = new v.THREE.MeshBasicMaterial({ color: new v.THREE.Color(PLASTER), toneMapped: false, side: v.THREE.DoubleSide });   // as the panel
  o.material.name = glass.name;
  return () => { o.material.dispose(); o.material = glass; };
}

// The middle of an object, in the scene: where its label goes.
export function centre(v, o) {
  o.updateWorldMatrix(true, true);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], p = new v.THREE.Vector3();
  o.traverse((m) => {
    const at = m.geometry?.attributes.position;
    for (let i = 0; i < (at?.count ?? 0); i++) p.fromBufferAttribute(at, i).applyMatrix4(m.matrixWorld).toArray().forEach((c, k) => { lo[k] = Math.min(lo[k], c); hi[k] = Math.max(hi[k], c); });
  });
  return { x: (lo[0] + hi[0]) / 2, y: (lo[1] + hi[1]) / 2, z: (lo[2] + hi[2]) / 2 };
}
