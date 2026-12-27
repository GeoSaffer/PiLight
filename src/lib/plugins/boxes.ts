// Types of box plugins add to the Box Maker's pulldown (the user, 2026-12-27): the plugin works out the parts, and PiLight
// draws them, shows the box in 3D, makes up for the kerf and puts them in the design. What a plugin gives is checked here.
import { mapNode } from "../bezier";
import type { Panel } from "../boxMaker";
import type { Path } from "../types";
import { No, num, object, plain } from "./check";
import { drawPath } from "./gate";

export type Vec = [number, number, number];
/** Where a part goes in the finished box: its drawing's top left corner, and the ways its x and y run. The sheet's
 *  thickness goes towards right × down. x is from left to right, y from front to back and z up. */
export interface Place { at: Vec; right: Vec; down: Vec; lid: boolean; /** from left to right */ bends?: Bend[] }
/** A stretch of the drawing, from one x to another, that's bent by so many degrees: towards the sheet's thickness, or away
 *  from it if negative. Its length is that of the middle of the sheet. */
export interface Bend { from: number; to: number; angle: number }
export type PluginPanel = Panel & { place: Place | null };
export interface PluginBox { panels: PluginPanel[]; outside: Vec | null; inside: Vec | null; notes: string[]; problem: string }

const MOST_PARTS = 200, MOST_POINTS = 300_000, MOST_BENDS = 50;
const vec = (v: unknown, what: string): Vec => {
  if (!Array.isArray(v) || v.length !== 3) throw new No(`${what} must be three numbers.`);
  return v.map((n) => num(n, what, -10_000, 10_000)) as Vec;
};
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (v: unknown, what: string): Vec => {
  const a = vec(v, what), l = Math.sqrt(dot(a, a));
  if (l < 1e-6) throw new No(`${what} can't be all zeros.`);
  return a.map((n) => n / l) as Vec;
};

/** The way a bent sheet's middle takes, from above its edge: along `right` and along the thickness. `k`: how much it turns
 *  per mm, `a`: which way it runs where the stretch starts. */
function stretches(bends: Bend[], t: number) {
  const out: { x0: number; x1: number; u: number; v: number; a: number; k: number }[] = [];
  let x = 0, u = 0, v = t / 2, a = 0;
  const go = (x1: number, k: number) => {
    out.push({ x0: x, x1, u, v, a, k });
    const l = Math.min(x1, 1e6) - x, b = a + k * l;
    if (k) { u += (Math.sin(b) - Math.sin(a)) / k; v -= (Math.cos(b) - Math.cos(a)) / k; } else { u += l * Math.cos(a); v += l * Math.sin(a); }
    x = x1; a = b;
  };
  for (const b of bends) { if (b.from > x) go(b.from, 0); go(b.to, (b.angle * Math.PI) / 180 / (b.to - b.from)); }
  go(Infinity, 0);
  return out;
}
/** Where a point of a part goes in the finished box: x and y in its drawing, z into its thickness */
export function toBox({ at, right, down, bends }: Place, t: number): (x: number, y: number, z: number) => Vec {
  const out = cross(right, down), s = bends?.length ? stretches(bends, t) : null;
  return (x, y, z) => {
    let u = x, v = z;
    if (s) {
      const p = s.find((q) => x <= q.x1)!, l = x - p.x0, b = p.a + p.k * l, off = z - t / 2;
      u = p.u + (p.k ? (Math.sin(b) - Math.sin(p.a)) / p.k : l * Math.cos(b)) - off * Math.sin(b);
      v = p.v + (p.k ? (Math.cos(p.a) - Math.cos(b)) / p.k : l * Math.sin(b)) + off * Math.cos(b);
    }
    return at.map((n, i) => n + right[i] * u + down[i] * y + out[i] * v) as Vec;
  };
}
/** The other way round: which point of the part is at a point of the box; null if none is */
export function toPart({ at, right, down, bends }: Place, t: number): (q: Vec) => Vec | null {
  const out = cross(right, down), s = bends?.length ? stretches(bends, t) : null;
  return (q) => {
    const r = q.map((n, i) => n - at[i]) as Vec, u = dot(r, right), y = dot(r, down), v = dot(r, out);
    if (!s) return v > 0 && v < t ? [u, y, v] : null;
    for (const p of s) {
      const du = u - p.u, dv = v - p.v;
      let l = du * Math.cos(p.a) + dv * Math.sin(p.a), off = dv * Math.cos(p.a) - du * Math.sin(p.a);
      if (p.k) {
        // from the middle it turns round
        const mu = du + Math.sin(p.a) / p.k, mv = dv - Math.cos(p.a) / p.k, far = Math.hypot(mu, mv), way = Math.sign(p.k);
        const turned = (Math.atan2(way * mu, -way * mv) - p.a) * way, full = 2 * Math.PI;
        l = (((turned % full) + full) % full) / Math.abs(p.k);
        off = 1 / p.k - way * far;
      }
      if (l >= 0 && l <= p.x1 - p.x0 && Math.abs(off) < t / 2) return [p.x0 + l, y, off + t / 2];
    }
    return null;
  };
}

/** A path somewhere else, with its curves */
export const movePath = (p: Path, x: number, y: number): Path => {
  const to = (q: { x: number; y: number }) => ({ x: q.x + x, y: q.y + y });
  return { ...p, pts: p.pts.map(to), ...(p.nodes ? { nodes: p.nodes.map((n) => mapNode(n, to)) } : {}) };
};
const area = (p: Path) => Math.abs(p.pts.reduce((n, q, i) => { const r = p.pts[(i + 1) % p.pts.length]; return n + q.x * r.y - r.x * q.y; }, 0)) / 2;

function readPlace(v: unknown, x: number, y: number): Place {
  const o = object(v, "place", ["at", "right", "down", "lid", "bends"]), at = vec(o.at, "at");
  const right = o.right === undefined ? [1, 0, 0] as Vec : unit(o.right, "right"), down = o.down === undefined ? [0, 1, 0] as Vec : unit(o.down, "down");
  if (Math.abs(dot(right, down)) > 1e-3) throw new No("right and down must be at right angles.");
  // the drawing may start anywhere: the part is moved to 0, 0, and its place with it
  const place: Place = { at: at.map((n, i) => n + right[i] * x + down[i] * y) as Vec, right, down, lid: o.lid === true };
  if (o.bends === undefined) return place;
  if (!Array.isArray(o.bends) || o.bends.length > MOST_BENDS) throw new No(`bends must be a list of at most ${MOST_BENDS}.`);
  let last = 0;
  place.bends = o.bends.map((b) => {
    const q = object(b, "A bend", ["from", "to", "angle"]), from = num(q.from, "from", -10_000, 10_000) - x, to = num(q.to, "to", -10_000, 10_000) - x;
    if (from < last - 1e-6 || to <= from) throw new No("bends must be from left to right, inside the part, and not over each other.");
    last = to;
    return { from: Math.max(from, 0), to, angle: num(q.angle, "angle", -360, 360) };
  });
  return place;
}

/** What a plugin gave for a box's values */
export function readBox(v: unknown): PluginBox {
  const o = object(v, "The box", ["parts", "outside", "inside", "notes", "problem"]), problem = plain(o.problem, 200);
  if (!Array.isArray(o.parts ?? []) || ((o.parts as unknown[]) ?? []).length > MOST_PARTS) throw new No(`parts must be a list of at most ${MOST_PARTS}.`);
  let points = 0;
  const panels = ((o.parts ?? []) as unknown[]).map((x): PluginPanel => {
    const part = object(x, "A part", ["name", "d", "place"]), drawn = drawPath(part.d);
    if ((points += drawn.reduce((n, p) => n + p.pts.length, 0)) > MOST_POINTS) throw new No("That's too much detail for one box.");
    // the outline first, as the 3D view wants it
    const closed = drawn.filter((p) => p.closed).sort((a, b) => area(b) - area(a));
    if (!closed.length) throw new No("A part needs a closed outline: end it with Z.");
    const xs = drawn.flatMap((p) => p.pts.map((q) => q.x)), ys = drawn.flatMap((p) => p.pts.map((q) => q.y));
    const least = (l: number[]) => l.reduce((a, b) => Math.min(a, b), Infinity), most = (l: number[]) => l.reduce((a, b) => Math.max(a, b), -Infinity);
    const left = least(xs), top = least(ys);
    return {
      name: plain(part.name, 40) || "Part", w: most(xs) - left, h: most(ys) - top,
      paths: [...closed, ...drawn.filter((p) => !p.closed)].map((p) => movePath(p, -left, -top)),
      place: part.place == null ? null : readPlace(part.place, left, top),
    };
  });
  if (!panels.length && !problem) throw new No("The box has no parts.");
  const sizes = (s: unknown, what: string) => (s == null ? null : vec(s, what));
  if (o.notes !== undefined && !Array.isArray(o.notes)) throw new No("notes must be a list of texts.");
  return { panels, outside: sizes(o.outside, "outside"), inside: sizes(o.inside, "inside"), notes: ((o.notes ?? []) as unknown[]).slice(0, 5).map((n) => plain(n, 200)).filter(Boolean), problem };
}
