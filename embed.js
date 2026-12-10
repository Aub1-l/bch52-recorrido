// The tour inside the LMB website (Aubin, 7 Dec 2026: "i want the tour to start at the same point where the transition ends it has to be as
// seamless as possible"). With embed=1 in the address, ui.js starts at once at the `at=` stop, without the poster, the start button or the
// how-to-move card, and tells the page around it that the first frame is drawn, or that loading failed. With view= that first frame is
// drawn from the site clip's last camera (viewer.js holdView). Pure functions: tools/embed.test.mjs runs them in node.

// Who may hear that message: the site tested on this computer (http, any port), LMB's own site and its public copy on GitHub Pages. Nothing
// else, never '*'.
export const ALLOW = {
  local: ['localhost', '127.0.0.1'],   // http on any port
  production: ['https://lmb-capital.com', 'https://www.lmb-capital.com',   // LMB's site, exactly as a browser writes an origin (Aubin, 7 Dec 2026)
    // the site on GitHub Pages, https://aub1-l.github.io/chachalacas-52/ (Aubin, 10 Dec 2026: "can you post the new site on a public github so
    // i can share it"): his own Pages account. Every site of that account shares this origin, the tour's own copy there too
    'https://aub1-l.github.io'],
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

// The tour's language (Aubin, 9 Dec 2026). lang=es or lang=en in the address wins. Outside the website, else the language this browser
// chose last, else Spanish, and every choice is kept for the next visit, as before. Inside it (embed) the kept language is neither read nor
// written: the site's language never reaches the tour by another way than its address, and the embedded tour never changes the standalone
// tour's. store: { get(key), set(key, value) }. Returns { lang, keep(l) }: ui.js calls keep with each language it switches to.
export function language(asked, embed, store) {
  const lang = ['es', 'en'].includes(asked) ? asked : !embed && store.get('lang') === 'en' ? 'en' : 'es';
  return { lang, keep: (l) => { if (!embed) store.set('lang', l); } };
}

// What the LMB website lays over the frame, in the frame's own CSS pixels (the frame is the whole stage), as the site's own test in Aubin's
// Chrome measured it (coordinator, 9 Dec 2026). "Leave the tour" is 44 px high and 171 (EN) or 197 px (ES) wide; its left and top are 233/128
// at 1920 x 904, 57/128 at 1440 x 852 and 16/72 on a phone, under the site's logo; the menu bar is at the top centre, up to about 670 px wide.
// So the tour keeps clear of the top band, y 0 to 64, and of the top-left box: 450 x 190 px in a frame 1000 px wide or more, else 230 x 130,
// by `gap` (8 to 12 px asked).
export const SITE = { band: 64, box: { wide: [450, 190], narrow: [230, 130] }, wideFrom: 1000, gap: 12 };

export function siteAreas(width) {   // the band and the box: [x0, y0, x1, y1]
  const [w, h] = SITE.box[width >= SITE.wideFrom ? 'wide' : 'narrow'];
  return [[0, 0, width, SITE.band], [0, 0, w, h]];
}
// Where the tour's own controls start (ui.css, .embed; ui.js writes them as --embed-top, --embed-left and --embed-below): the top row below
// the band, beside the box in a wide frame and below it in a narrow one; the sheets on the left, the modals and the cards below the box.
export function embedInsets(width) {
  const [w, h] = SITE.box[width >= SITE.wideFrom ? 'wide' : 'narrow'], g = SITE.gap;
  return width >= SITE.wideFrom ? { top: SITE.band + g, left: w + g, below: h + g } : { top: h + g, left: 0, below: h + g };
}
// A label in the scene (centre x, y and width w, 44 px tall as ui.css draws it) that the site would cover, gap included: viewer.js leaves it out.
export function siteCovers({ x, y, w }, width) {
  const g = SITE.gap, [l, t, r, b] = [x - w / 2, y - 22, x + w / 2, y + 22];
  return siteAreas(width).some(([x0, y0, x1, y1]) => l < x1 + g && r > x0 - g && t < y1 + g && b > y0 - g);
}
