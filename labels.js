// Which labels show (UI-SPEC-BUILDING 2.5): doors, flights, the lift, the laundry closet and stops share one limit of three. Used by closet.js
// and by the building. tools/labels.test.mjs tests pick().
export const LIMIT = 3, KEEP = 64;   // px: a label on screen stays until another is this much nearer the centre of the view
const HIGH = 28, GAP = 4;            // px: a label's height, and the least space between two

// items: [{ id, x, y, w }], the label's point on screen and its width in CSS pixels; `before`: the ids that showed last time. Returns the
// ids that show now, nearest the centre (cx, cy) first. A label that would overlap a nearer one hides, and the next one may take its place.
export function pick(items, cx, cy, before = []) {
  const off = (o) => Math.hypot(o.x - cx, o.y - cy) - (before.includes(o.id) ? KEEP : 0);
  const out = [];
  for (const o of [...items].sort((a, b) => off(a) - off(b))) {
    if (out.length === LIMIT) break;
    if (!out.some((p) => Math.abs(p.x - o.x) < (p.w + o.w) / 2 + GAP && Math.abs(p.y - o.y) < HIGH + GAP)) out.push(o);
  }
  return out.map((o) => o.id);
}

let ruler = null;
export function textWidth(text) {   // of a label's text, in CSS pixels
  ruler ??= document.createElement('canvas').getContext('2d');
  if (!ruler?.measureText) return text.length * 7;
  ruler.font = '500 13px "Instrument Sans", system-ui, sans-serif';
  return ruler.measureText(text).width;
}
