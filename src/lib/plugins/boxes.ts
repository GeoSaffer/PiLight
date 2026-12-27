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
export interface Place { at: Vec; right: Vec; down: Vec; lid: boolean }
export type PluginPanel = Panel & { place: Place | null };
export interface PluginBox { panels: PluginPanel[]; outside: Vec | null; inside: Vec | null; notes: string[]; problem: string }

const MOST_PARTS = 200, MOST_POINTS = 300_000;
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

/** A path somewhere else, with its curves */
export const movePath = (p: Path, x: number, y: number): Path => {
  const to = (q: { x: number; y: number }) => ({ x: q.x + x, y: q.y + y });
  return { ...p, pts: p.pts.map(to), ...(p.nodes ? { nodes: p.nodes.map((n) => mapNode(n, to)) } : {}) };
};
const area = (p: Path) => Math.abs(p.pts.reduce((n, q, i) => { const r = p.pts[(i + 1) % p.pts.length]; return n + q.x * r.y - r.x * q.y; }, 0)) / 2;

function readPlace(v: unknown, x: number, y: number): Place {
  const o = object(v, "place", ["at", "right", "down", "lid"]), at = vec(o.at, "at");
  const right = o.right === undefined ? [1, 0, 0] as Vec : unit(o.right, "right"), down = o.down === undefined ? [0, 1, 0] as Vec : unit(o.down, "down");
  if (Math.abs(dot(right, down)) > 1e-3) throw new No("right and down must be at right angles.");
  // the drawing may start anywhere: the part is moved to 0, 0, and its place with it
  return { at: at.map((n, i) => n + right[i] * x + down[i] * y) as Vec, right, down, lid: o.lid === true };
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
