// The tour inside the LMB website (Aubin, 7 Dec 2026: "i want the tour to start at the same point where the transition ends it has to be as
// seamless as possible"). With embed=1 in the address, ui.js starts at once at the `at=` stop, without the poster, the start button or the
// how-to-move card, and tells the page around it that the first frame is drawn, or that loading failed. With view= that first frame is
// drawn from the site clip's last camera (viewer.js holdView). Pure functions: tools/embed.test.mjs runs them in node.

// Who may hear that message: the site tested on this computer (http, any port) and LMB's own site. Nothing else, never '*'.
export const ALLOW = {
  local: ['localhost', '127.0.0.1'],   // http on any port
  production: ['https://lmb-capital.com', 'https://www.lmb-capital.com'],   // LMB's site, exactly as a browser writes an origin (Aubin, 7 Dec 2026)
};

// The site's clips end on a 16:9 frame (1920 x 1080). view= is refused outside these: the lens (vertical field of view, degrees), how far
// from the at= stop (metres), the eye above the floor (metres, an ASSUMPTION: 1.6 in the tour and the clips) and the pitch (viewer.js PITCH).
export const CLIP = { aspect: 16 / 9, fov: [30, 75], near: 1.5, eye: [1.0, 2.2], pitch: [-70, 60] };

export function allowed(origin) {   // http://localhost or http://127.0.0.1 on any port, or an origin on the production list
  if (typeof origin !== 'string' || !origin) return false;
  if (ALLOW.production.includes(origin)) return true;
  let u;
  try { u = new URL(origin); } catch { return false; }
  return u.protocol === 'http:' && ALLOW.local.includes(u.hostname) && u.origin === origin;   // an origin has no path, user or upper case
}

// The origin of the page the tour is framed in: the browser's own list where it has one, else the referrer's origin; null if neither says.
export function parentOrigin(loc, doc) {
  if (loc?.ancestorOrigins?.length) return loc.ancestorOrigins[0];
  try { return doc?.referrer ? new URL(doc.referrer).origin : null; } catch { return null; }
}

export const cleanAt = (at) => (typeof at === 'string' && /^[a-z0-9]{1,8}(\.[a-z0-9_]{1,24})?$/.test(at) ? at : '');   // '<space>.<stop>', or ''

// The messages to the page around the tour: { source, type: 'ready' | 'error', at }. At most one `error` and one `ready` in a page load, in
// one of three orders: ready; error; error then ready (a Retry that worked, code review 14). Nothing when the tour is not in a frame, or its
// page is not on the list. Returns whether it posted.
export function notifier(win = globalThis) {
  const asked = new Set();
  return (type, at) => {
    if ((type !== 'ready' && type !== 'error') || asked.has(type) || asked.has('ready')) return false;
    asked.add(type);
    const parent = win.parent;
    if (!parent || parent === win) return false;
    const origin = parentOrigin(win.location, win.document);
    if (!allowed(origin)) return false;
    parent.postMessage({ source: 'bch52-tour', type, at: cleanAt(at) }, origin);
    return true;
  };
}

// view=x,y,z,yaw,pitch,fov: the camera in the building's metres and the viewer's degrees, as stops.json and the clips' shot list give them
// (x toward the street, y north, z above the pavement; yaw 0 = +x, anticlockwise; pitch below 0 looks down; fov = vertical, of the 16:9 clip).
const NUMBER = /^-?\d{1,4}(\.\d{1,6})?$/;
export function parseView(text) {   // six plain numbers, or null
  const parts = typeof text === 'string' ? text.split(',') : [];
  return parts.length === 6 && parts.every((p) => NUMBER.test(p)) ? parts.map(Number) : null;
}
// The view against the at= stop: within 1.5 m of it, where the visitor can stand (stands(x, y)), the eye 1.0 to 2.2 m above the floor there
// (floorAt(x, y): its height above the pavement), the pitch inside the viewer's limits and the lens 30 to 75 degrees. Else null: the tour
// starts at the stop as usual. Returns { x, y, eye, yaw, pitch, fov }.
export function checkView(v, stop, { stands, floorAt }) {
  if (!v || !stop) return null;
  const [x, y, z, yaw, pitch, fov] = v, eye = z - floorAt(x, y), within = (n, [lo, hi]) => n >= lo && n <= hi;
  const ok = Math.hypot(x - stop.pos[0], y - stop.pos[1]) <= CLIP.near && stands(x, y) && within(eye, CLIP.eye) && within(pitch, CLIP.pitch) && within(fov, CLIP.fov) && Math.abs(yaw) <= 360;
  return ok ? { x, y, eye, yaw, pitch, fov } : null;
}

// The vertical field of view that shows what the site shows of the clip on a screen of this aspect (width / height). The site draws the clip
// with object-fit: cover in a box the frame fills (coordinator, 7 Dec 2026): a frame narrower than the clip keeps the clip's height (its
// vertical field of view), a wider one keeps its width (its horizontal one). Then 30 to 75 degrees, as a safety net.
export function fitFov(fov, aspect, screen) {
  const fit = screen > aspect ? 2 * Math.atan(Math.tan(fov * Math.PI / 360) * aspect / screen) * 180 / Math.PI : fov;
  return Math.min(CLIP.fov[1], Math.max(CLIP.fov[0], fit));
}
