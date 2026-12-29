// Scissors: the piece of a line between the two crossings nearest to a click (PiLight#253). Pure geometry.
// A place on a path is one number: the segment plus how far along it, so 2.5 is halfway along the third segment.
import { closestOnSegment, cubicAt, insertAt, nodesOf, segment } from "./bezier";
import type { CurveNode, Path, Pt } from "./types";

/** Lines that come this close count as meeting, mm: ends placed on another line are rarely exactly on it. */
const TOUCH = 0.01;

export interface Piece { pi: number; from: number; to: number } // `to` is past the last segment when it runs over a closed path's start

interface Edge { a: Pt; b: Pt; s: number; ta: number; tb: number }
type Box = [number, number, number, number];

const boxOf = (pts: Pt[]): Box => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) { if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x; if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y; }
  return [x0 - TOUCH, y0 - TOUCH, x1 + TOUCH, y1 + TOUCH];
};
const meet = (a: Box, b: Box) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
const segCount = (ns: CurveNode[], closed: boolean) => (closed ? ns.length : ns.length - 1);

/** Straight bits of a path, with where each is on it. */
function edgesOf(ns: CurveNode[], closed: boolean, near?: Box): Edge[] {
  const out: Edge[] = [];
  for (let s = 0; s < segCount(ns, closed); s++) {
    const c = segment(ns, s), a = ns[s], b = ns[(s + 1) % ns.length];
    if (near && !meet(boxOf(c ?? [a, b]), near)) continue;
    if (!c) { out.push({ a, b, s, ta: 0, tb: 1 }); continue; }
    const len = Math.hypot(c[1].x - c[0].x, c[1].y - c[0].y) + Math.hypot(c[2].x - c[1].x, c[2].y - c[1].y) + Math.hypot(c[3].x - c[2].x, c[3].y - c[2].y);
    const n = Math.max(8, Math.min(96, Math.ceil(Math.sqrt(len) * 4)));
    let p: Pt = a;
    for (let k = 1; k <= n; k++) { const q = k === n ? b : cubicAt(c, k / n); out.push({ a: p, b: q, s, ta: (k - 1) / n, tb: k / n }); p = q; }
  }
  return out;
}

/** Where two straight bits meet, 0..1 along each (a hair past an end counts); null when they don't, or run along each other. */
function crossing(e: Edge, f: Edge): [number, number] | null {
  const ux = e.b.x - e.a.x, uy = e.b.y - e.a.y, vx = f.b.x - f.a.x, vy = f.b.y - f.a.y;
  const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy), d = ux * vy - uy * vx;
  if (lu < 1e-9 || lv < 1e-9 || Math.abs(d) < 1e-6 * lu * lv) return null;
  const wx = f.a.x - e.a.x, wy = f.a.y - e.a.y;
  const t = (wx * vy - wy * vx) / d, u = (wx * uy - wy * ux) / d;
  const et = TOUCH / lu, eu = TOUCH / lv;
  return t < -et || t > 1 + et || u < -eu || u > 1 + eu ? null : [Math.max(0, Math.min(1, t)), Math.max(0, Math.min(1, u))];
}

/** Every place where a path of the shape meets one of its other paths, itself or `others`, in order. */
export function crossingsOn(paths: Path[], pi: number, others: Path[]): number[] {
  const p = paths[pi], ns = nodesOf(p), segs = segCount(ns, p.closed);
  const whole = boxOf(ns.flatMap((n) => [n, n.in ?? n, n.out ?? n]));
  const mine = edgesOf(ns, p.closed);
  const theirs: Edge[] = [];
  for (const o of [...paths.filter((_, i) => i !== pi), ...others]) if (o.pts.length > 1 && meet(boxOf(o.pts), whole)) theirs.push(...edgesOf(nodesOf(o), o.closed, whole));
  // a grid over the path, so a drawing with thousands of lines isn't compared line by line
  const cells = Math.max(1, Math.min(128, Math.ceil(Math.sqrt(mine.length + theirs.length))));
  const cw = Math.max((whole[2] - whole[0]) / cells, 1e-6), ch = Math.max((whole[3] - whole[1]) / cells, 1e-6);
  const each = (e: Edge, f: (k: number) => void) => {
    const b = boxOf([e.a, e.b]), at = (v: number) => Math.max(0, Math.min(cells - 1, Math.floor(v)));
    const x1 = at((b[2] - whole[0]) / cw), y1 = at((b[3] - whole[1]) / ch);
    for (let x = at((b[0] - whole[0]) / cw); x <= x1; x++) for (let y = at((b[1] - whole[1]) / ch); y <= y1; y++) f(x * cells + y);
  };
  const grid = new Map<number, number[]>(), all = [...mine, ...theirs];
  all.forEach((e, i) => each(e, (k) => { const l = grid.get(k); if (l) l.push(i); else grid.set(k, [i]); }));
  const found: number[] = [], pt = (e: Edge, t: number) => e.s + e.ta + (e.tb - e.ta) * t;
  mine.forEach((e, i) => {
    const seen = new Set<number>();
    each(e, (k) => {
      for (const j of grid.get(k)!) {
        if (j === i || seen.has(j)) continue;
        seen.add(j);
        const f = all[j], own = j < mine.length;
        // the next bit of the same path always touches this one
        if (own && (Math.abs(i - j) === 1 || (p.closed && Math.abs(i - j) === mine.length - 1))) continue;
        const c = crossing(e, f);
        if (c) found.push(pt(e, c[0]));
      }
    });
  });
  found.sort((a, b) => a - b);
  const xy = (v: number) => place(ns, v), out: number[] = [];
  const same = (a: number, b: number) => { const p = xy(a), q = xy(b); return Math.abs(a - b) < 0.5 && Math.hypot(p.x - q.x, p.y - q.y) < TOUCH * 3; };
  for (const v of found) if (!out.length || !same(out[out.length - 1], v)) out.push(v);
  if (p.closed && out.length > 1) { const p = xy(out[0]), q = xy(out[out.length - 1]); if (out[0] + segs - out[out.length - 1] < 0.5 && Math.hypot(p.x - q.x, p.y - q.y) < TOUCH * 3) out.pop(); }
  // a line's own ends are ends already
  return p.closed ? out : out.filter((v) => !same(v, 0) && !same(v, segs));
}

function place(ns: CurveNode[], v: number): Pt {
  const s = Math.min(Math.floor(v), ns.length - 1), t = v - s, c = segment(ns, s), a = ns[s], b = ns[(s + 1) % ns.length];
  return c ? cubicAt(c, t) : { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/** The piece a click at `at` cuts out: from the crossing before it to the one after, or to the line's end. Null when nothing
 *  crosses the path there (a closed one needs two crossings). */
export function pieceAt(p: Path, pi: number, crossings: number[], at: number): Piece | null {
  const segs = segCount(nodesOf(p), p.closed);
  if (crossings.length < (p.closed ? 2 : 1)) return null;
  const before = crossings.filter((c) => c <= at), after = crossings.filter((c) => c > at);
  if (!p.closed) return { pi, from: before.length ? before[before.length - 1] : 0, to: after.length ? after[0] : segs };
  return { pi, from: before.length ? before[before.length - 1] : crossings[crossings.length - 1] - segs, to: after.length ? after[0] : crossings[0] + segs };
}

const AT_NODE = 1e-6;

/** The path with a node at both ends of the piece, and the segments between them. */
export function splitPiece(p: Path, piece: Piece): { nodes: CurveNode[]; segs: number[] } {
  let ns = nodesOf(p);
  const n = segCount(ns, p.closed);
  const wrap = (v: number) => (p.closed ? ((v % n) + n) % n : v);
  const a = wrap(piece.from), b = wrap(piece.to);
  const round = (v: number) => (Math.abs(v - Math.round(v)) < AT_NODE ? Math.round(v) : v);
  // the later one first, so the earlier one's place still holds
  const [lo, hi] = [round(Math.min(a, b)), round(Math.max(a, b))];
  let iLo = lo, iHi = hi;
  if (hi !== Math.floor(hi)) { const s = Math.floor(hi); ns = insertAt(ns, s, hi - s); iHi = s + 1; }
  if (lo !== Math.floor(lo)) {
    const s = Math.floor(lo), t = lo - s;
    ns = insertAt(ns, s, s === Math.floor(hi) && hi !== s ? t / (hi - s) : t);
    iLo = s + 1; iHi++;
  }
  const count = segCount(ns, p.closed), [from, to] = a <= b ? [iLo, iHi] : [iHi, iLo];
  const segs: number[] = [];
  for (let i = from % ns.length, left = count; i !== to % ns.length && left > 0 && i < count; left--) { segs.push(i); i = p.closed ? (i + 1) % count : i + 1; }
  return { nodes: ns, segs };
}

/** Where on a path a point is nearest. */
export function nearestOn(p: Path, q: Pt): { at: number; d: number } {
  const ns = nodesOf(p);
  let best = { at: 0, d: Infinity };
  for (let s = 0; s < segCount(ns, p.closed); s++) { const r = closestOnSegment(ns, s, q); if (r.d < best.d) best = { at: s + r.t, d: r.d }; }
  return best;
}
