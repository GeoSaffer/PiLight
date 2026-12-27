// Which of a box's parts goes where, to write on the parts (the user, 2026-12-27): each part's name in its middle, and
// along its edges the names of the parts that join it there. Worked out from where the parts are in the finished box, so
// it does for PiLight's own boxes and plugins' alike.
import type { Panel, RectBoxResult } from "./boxMaker";
import type { CurvedResult } from "./curvedBox";
import { hexCorners, type HexResult } from "./hexBox";
import { cross, type Place, type PluginBox, type Vec } from "./plugins/boxes";
import type { Pt } from "./types";

export type BoxModel = { kind: "box"; box: RectBoxResult } | { kind: "hex"; box: HexResult } | { kind: "curved"; box: CurvedResult } | { kind: "plugin"; box: PluginBox };

/** Lying flat, the thickness upward */
export const lying = (x: number, y: number, z: number, lid = false): Place => ({ at: [x, y, z], right: [1, 0, 0], down: [0, 1, 0], lid });
/** the drawing's y runs down, and the thickness goes towards the inside of the box */
const standing = (x: number, y: number, h: number, angle: number): Place => ({ at: [x, y, h], right: [Math.cos(angle), Math.sin(angle), 0], down: [0, 0, -1], lid: false });

/** Where each part goes in the finished box, `t` thick; null for one that has no single place (a bent wall) */
export function placesOf(m: BoxModel, t: number): (Place | null)[] {
  if (m.kind === "plugin") return m.box.panels.map((p) => p.place);
  if (m.kind === "box") return m.box.panels.map(({ h, placement: at }) => ("angle" in at ? standing(at.x, at.y, h, at.angle) : lying(at.x ?? 0, at.y ?? 0, at.z, at.lid)));
  if (m.kind === "curved") return m.box.panels.map(() => null);
  const { across, corners, height } = m.box.outer, c = hexCorners(corners / 2), first = m.box.panels.length - 6;
  return m.box.panels.map((p, i) => {
    if (i < first) return lying(0, 0, i ? height - t : 0, i > 0);
    const a = c[i - first], b = c[(i - first + 1) % 6];
    return standing(corners / 2 + a.x, across / 2 + a.y, p.h, Math.atan2(b.y - a.y, b.x - a.x));
  });
}

/** Words on a part: their middle in the part's drawing, how far they're turned (degrees), and the room they have */
export interface BoxLabel { text: string; x: number; y: number; turn: number; size: number; room: number }

const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const inside = (pts: Pt[], x: number, y: number) => {
  let odd = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) if (pts[i].y > y !== pts[j].y > y && x < ((pts[j].x - pts[i].x) * (y - pts[i].y)) / (pts[j].y - pts[i].y) + pts[i].x) odd = !odd;
  return odd;
};
function within(p: Panel, place: Place, t: number, q: Vec): boolean {
  const r = q.map((v, i) => v - place.at[i]) as Vec, z = dot(r, cross(place.right, place.down));
  if (z <= 0 || z >= t) return false;
  const x = dot(r, place.right), y = dot(r, place.down);
  return x > 0 && y > 0 && x < p.w && y < p.h && p.paths.reduce((odd, { closed, pts }) => (closed && inside(pts, x, y) ? !odd : odd), false);
}

/** The corners of the shape an elastic band round the points takes, clockwise on the screen */
function hull(pts: Pt[]): Pt[] {
  const s = [...pts].sort((a, b) => a.x - b.x || a.y - b.y), turn = (a: Pt, b: Pt, c: Pt) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const half = (l: Pt[]) => l.reduce<Pt[]>((o, p) => { while (o.length > 1 && turn(o[o.length - 2], o[o.length - 1], p) <= 1e-6) o.pop(); o.push(p); return o; }, []).slice(0, -1);
  return [...half(s), ...half(s.reverse())];
}

/** The part's sides: of its rectangle, or of what's really another shape, not a rectangle with tabs sticking out */
function sides(p: Panel): Pt[] {
  const h = hull(p.paths[0].pts), area = h.reduce((n, a, i) => { const b = h[(i + 1) % h.length]; return n + a.x * b.y - b.x * a.y; }, 0) / 2;
  return area < 0.85 * p.w * p.h ? h : [{ x: 0, y: 0 }, { x: p.w, y: 0 }, { x: p.w, y: p.h }, { x: 0, y: p.h }];
}

const SAMPLES = 60, GAP = 1.5;

export function boxLabels(m: BoxModel, t: number): BoxLabel[][] {
  const { panels } = m.box as { panels: Panel[] }, places = placesOf(m, t);
  return panels.map((p, i) => {
    const size = Math.min(8, Math.max(2.5, Math.min(p.w, p.h) * 0.14)), small = Math.max(2, size * 0.6), place = places[i];
    const out: BoxLabel[] = [{ text: p.name, x: p.w / 2, y: p.h / 2, turn: 0, size, room: p.w * 0.6 }];
    // no room for a name at each edge and one between them
    if (!place || Math.min(p.w, p.h) < 2 * (t + GAP + small) + size + 2 * GAP) return out;
    const corners = sides(p), normal = cross(place.right, place.down);
    corners.forEach((a, k) => {
      const b = corners[(k + 1) % corners.length], long = Math.hypot(b.x - a.x, b.y - a.y);
      if (long < 0.2 * Math.max(p.w, p.h)) return;
      const ux = (b.x - a.x) / long, uy = (b.y - a.y) / long, nx = -uy, ny = ux; // the way into the part
      // which part's material is most along the edge, where this one has none: the two interlock there
      const n = new Map<number, number>();
      for (let s = 0; s < SAMPLES; s++) {
        // not the corners, where a third part can be
        const l = t + ((s + 0.5) / SAMPLES) * (long - 2 * t), x = a.x + ux * l + nx * t * 0.5, y = a.y + uy * l + ny * t * 0.5;
        const q = place.at.map((v, j) => v + place.right[j] * x + place.down[j] * y + normal[j] * t * 0.5) as Vec;
        panels.forEach((o, j) => { if (j !== i && places[j] && within(o, places[j]!, t, q)) n.set(j, (n.get(j) ?? 0) + 1); });
      }
      const [joined, times] = [...n].sort((x, y) => y[1] - x[1])[0] ?? [-1, 0];
      if (times < SAMPLES * 0.05) return;
      const off = t + GAP + small / 2;
      let turn = (Math.atan2(uy, ux) * 180) / Math.PI;
      if (turn > 90.01) turn -= 180; else if (turn < -89.99) turn += 180;
      out.push({ text: panels[joined].name, x: a.x + (ux * long) / 2 + nx * off, y: a.y + (uy * long) / 2 + ny * off, turn, size: small, room: long * 0.6 - 2 * t });
    });
    return out;
  });
}
