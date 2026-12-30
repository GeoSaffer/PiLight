// A shape with sizes whose outline was changed (node editing, Weld, Scissors, the eraser): its sides, points and circles
// are found again in the new outline, so the sizes stay on them, and only what changes a side a parameter sets is refused
// (the user, 2026-12-29: "If I have a shape and dimension one segment, I should still be able to edit and weld things to
// the other segments"). Pure, so it can be tested.
import { cornerCuts, flattenNodes, nodesOf, segment } from "./bezier";
import { circleOf } from "./sketch";
import type { CurveNode, Geo, GeoPart, Path, Pt, SizeOn, SizeRule } from "./types";

const hyp = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
/** the same spot, mm */
const NEAR = 0.01;
/** corners closer together than this in an outline with more than that many are left to the curves between the sides */
const MANY = 120;

/** where each part's points start */
const starts = (parts: GeoPart[]) => { let n = 0; return parts.map((p) => { const at = n; n += p.pts.length; return at; }); };

// ---------------------------------------------------------------- reading an outline

/** A corner that's rounded: where it would be, where its arc starts and ends, and the arc's middle and radius. */
interface Rounded { at: Pt; a: Pt; b: Pt; c: Pt; r: number }
function roundedIn(g: Geo): Rounded[] {
  const out: Rounded[] = [], from = starts(g.parts);
  for (const [k, p] of g.parts.entries()) {
    const own: Record<number, number> = {}, coves: Record<number, boolean> = {};
    for (const r of g.rules) if (r.kind === "round" && r.v) for (const o of r.on) { const i = o[2] - from[k]; if (i >= 0 && i < p.pts.length) { own[i] = r.v; coves[i] = !!r.cove; } }
    if (p.r !== undefined || !Object.keys(own).length) continue;
    cornerCuts(p.pts, p.closed, 0, own, false, coves).forEach((c, i) => {
      if (!c || !own[i] || c.t < NEAR) return;
      const at = p.pts[i], r = coves[i] ? c.t : c.t * c.tanHalf;
      const a = { x: at.x + c.ux * c.t, y: at.y + c.uy * c.t }, b = { x: at.x + c.vx * c.t, y: at.y + c.vy * c.t };
      const m = { x: (a.x + b.x) / 2 - at.x, y: (a.y + b.y) / 2 - at.y }, long = Math.hypot(m.x, m.y) || 1;
      // the arc's middle is on the line that halves the corner
      const far = coves[i] ? 0 : Math.hypot(c.t, r);
      out.push({ at, a, b, c: { x: at.x + (m.x / long) * far, y: at.y + (m.y / long) * far }, r });
    });
  }
  return out;
}

/** One piece between two nodes, or a whole rounded corner. */
interface Seg { a: CurveNode; b: CurveNode; bent: boolean; corner?: Pt }

/** How sharply an outline turns between two pieces, radians. */
function turn(s: Seg, t: Seg): number {
  const u = { x: s.b.x - (s.b.in ?? s.a).x, y: s.b.y - (s.b.in ?? s.a).y }, v = { x: (t.a.out ?? t.b).x - t.a.x, y: (t.a.out ?? t.b).y - t.a.y };
  return Math.abs(Math.atan2(u.x * v.y - u.y * v.x, u.x * v.x + u.y * v.y));
}
/** Two short straight pieces that stand for a curve: drawn as one, it would look the same. */
const curveLike = (s: Seg, t: Seg) => { const k = turn(s, t); return k < 0.6 && (k * Math.max(hyp(s.a, s.b), hyp(t.a, t.b))) / 8 <= 0.06; };

/** Points that say nothing of their own, on a straight line between their neighbors: Weld may leave some. */
function tidy(ns: CurveNode[], closed: boolean): CurveNode[] {
  const l = [...ns];
  for (let i = closed ? 0 : 1; i < l.length - (closed ? 0 : 1) && l.length > 3;) {
    const a = l[(i + l.length - 1) % l.length], p = l[i], b = l[(i + 1) % l.length], d = hyp(a, b);
    const flat = !p.in && !p.out && !a.out && !b.in && d > 1e-9 && Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / d < 5e-4 && (p.x - a.x) * (b.x - p.x) + (p.y - a.y) * (b.y - p.y) >= 0;
    if (flat) l.splice(i, 1); else i++;
  }
  return l;
}

/** An outline's corners, with straight sides or curves between them. */
function read(p: Path, corners: Pt[], rounded: Rounded[], made: boolean): GeoPart {
  const ns = made ? tidy(nodesOf(p), p.closed) : nodesOf(p), n = ns.length, count = p.closed ? n : n - 1;
  // rounded corners that are still as they were
  const runs = new Map<number, { len: number; at: Pt }>(), taken = new Set<number>();
  for (const c of rounded) for (let i = 0; i < count; i++) {
    const to = hyp(ns[i], c.a) < NEAR ? c.b : hyp(ns[i], c.b) < NEAR ? c.a : null;
    if (!to || taken.has(i)) continue;
    let len = 0;
    for (let k = i; len < count && (p.closed || k < count); k++) {
      const a = ns[k % n], b = ns[(k + 1) % n], l = segment(ns, k % n) ? flattenNodes([a, b], false) : [a, b];
      const on = l.every((q, j) => Math.abs(hyp(q, c.c) - c.r) < 0.03 && (!j || Math.abs(hyp({ x: (q.x + l[j - 1].x) / 2, y: (q.y + l[j - 1].y) / 2 }, c.c) - c.r) < 0.09));
      if (!on || taken.has(k % n)) { len = 0; break; }
      len++;
      if (hyp(b, to) < NEAR) break;
    }
    if (!len || hyp(ns[(i + len) % n], to) >= NEAR) continue;
    runs.set(i, { len, at: c.at });
    for (let k = 0; k < len; k++) taken.add((i + k) % n);
    break;
  }
  const segs: Seg[] = [];
  let first = 0;
  while (first < count && taken.has(first) && !runs.has(first)) first++;
  for (let done = 0; done < count;) {
    const i = (first + done) % n, run = runs.get(i), len = run?.len ?? 1;
    segs.push({ a: ns[i], b: ns[(i + len) % n], bent: !run && !!segment(ns, i), ...(run ? { corner: run.at } : {}) });
    done += len;
  }
  const m = segs.length;
  /** a straight piece that runs on to the corner after or before it */
  const runsTo = (s: Seg, q: Pt) => !s.bent && !s.corner && Math.abs((s.b.x - s.a.x) * (q.y - s.a.y) - (s.b.y - s.a.y) * (q.x - s.a.x)) / Math.max(hyp(s.a, s.b), 1e-9) < NEAR;
  const known = (q: Pt) => corners.some((c) => hyp(c, q) < NEAR);
  // which nodes, each before the piece of its number, are corners
  const hard = segs.map((t, i) => {
    if (!p.closed && !i) return true;
    const s = segs[(i + m - 1) % m];
    if (s.corner && t.corner) return false;
    if (s.corner) return !runsTo(t, s.corner);
    if (t.corner) return !runsTo(s, t.corner);
    if (known(t.a)) return true;
    if (s.bent !== t.bent) return true;
    return s.bent ? !t.a.smooth && turn(s, t) > 0.02 : !curveLike(s, t);
  });
  // a few blunt corners in a row are corners, not a curve
  const few = hard.filter(Boolean).length <= MANY;
  if (!few) segs.forEach((t, i) => { if (hard[i] && (p.closed || i) && !known(t.a) && !t.corner && !segs[(i + m - 1) % m].corner) hard[i] = false; });
  else if (hard.some(Boolean) || segs.some((s) => s.corner)) {
    const from = Math.max(0, segs.findIndex((s, i) => hard[i] || s.corner));
    for (let k = 1; k < m;) {
      let e = k;
      while (e < m && !hard[(from + e) % m] && !segs[(from + e) % m].corner && !segs[(from + e - 1) % m].corner) e++;
      const row = Array.from({ length: e - k }, (_, j) => (from + k + j) % m);
      if (row.length && row.length < 3 && row.every((i) => !segs[i].bent)) for (const i of row) hard[i] = true;
      k = e + 1;
    }
  }
  // all one curve: two spots on it say where it is and which way round
  if (p.closed && hard.filter(Boolean).length + segs.filter((s) => s.corner).length < 2) { hard[0] = !segs[m - 1].corner; hard[Math.floor(m / 2)] = true; }

  const pts: Pt[] = [], bends: Record<number, CurveNode[]> = {}, at0 = p.closed ? Math.max(0, segs.findIndex((s, i) => hard[i] || s.corner)) : 0;
  let row: Seg[] = [];
  const close = () => {
    if (pts.length && (row.length > 1 || row[0]?.bent)) bends[pts.length - 1] = [row[0].a, ...row.map((s) => s.b)].map((q, i, l) => { const c = { ...q }; if (!i) delete c.in; if (i === l.length - 1) delete c.out; return c; });
    row = [];
  };
  for (let k = 0; k < m; k++) {
    const i = (at0 + k) % m, s = segs[i];
    if (hard[i]) { close(); pts.push({ x: s.a.x, y: s.a.y }); }
    if (s.corner) { close(); pts.push({ ...s.corner }); } else row.push(s);
  }
  close();
  if (!p.closed) pts.push({ x: ns[n - 1].x, y: ns[n - 1].y });
  return { pts, closed: p.closed, ...(Object.keys(bends).length ? { bends } : {}) };
}

/** What shapes with sizes became: the new outline's parts, those shapes' corners and circles known in it. */
export function readOutline(paths: Path[], was: Geo[], made: boolean): GeoPart[] {
  const rounded = was.flatMap(roundedIn), corners = was.flatMap((g) => g.parts.flatMap((p) => (p.r === undefined ? p.pts : [])));
  const circles = was.flatMap((g) => g.parts.flatMap((p) => (p.r === undefined ? [] : [{ ...p.pts[0], r: p.r }])));
  return paths.filter((p) => p.pts.length > 1).map((p) => {
    const one = circleOf(p) ?? (p.closed && p.pts.length > 5 ? circles.find((c) => p.pts.every((q, i) => { const b = p.pts[(i + 1) % p.pts.length]; return Math.abs(hyp(q, c) - c.r) < 0.03 && hyp({ x: (q.x + b.x) / 2, y: (q.y + b.y) / 2 }, c) > c.r - 0.09 - 0.05 * c.r; })) : undefined);
    return one ? { pts: [{ x: one.x, y: one.y }], closed: true, r: one.r } : read(p, corners, rounded, made);
  });
}

// ---------------------------------------------------------------- finding a shape's sides in what it became

/** One of the shapes with sizes, and what it became, by the ids there. */
export interface Source { id: string; geo: Geo; to: string[] }
interface Found { on: SizeOn; /** it runs the other way now */ back?: boolean }

const lines = (p: GeoPart) => (p.r !== undefined ? [] : p.pts.flatMap((a, i) => (p.bends?.[i] || (i === p.pts.length - 1 && (!p.closed || p.pts.length < 3)) ? [] : [{ i, a, b: p.pts[(i + 1) % p.pts.length] }])));

/** Where something a rule is about is now. `whole`: a line has to be as long as it was, not only run where it did. */
export function findOn(o: SizeOn, src: Source, parts: Map<string, GeoPart[]>, whole: boolean): Found | null {
  if (o[1] === "s") return { on: [src.to[0], "s", 0] };
  const from = starts(src.geo.parts), k = from.findIndex((at, i) => o[2] >= at && o[2] < at + src.geo.parts[i].pts.length), part = src.geo.parts[k];
  if (!part) return null;
  const now = src.to.flatMap((id) => { const l = parts.get(id) ?? [], at = starts(l); return l.map((p, i) => ({ id, p, at: at[i] })); });
  const i = o[2] - from[k], q = part.pts[i];
  if (o[1] === "c") {
    const n = now.find(({ p }) => p.r !== undefined && Math.abs(p.r - part.r!) < NEAR && hyp(p.pts[0], q) < NEAR);
    return n ? { on: [n.id, "c", n.at] } : null;
  }
  if (o[1] === "p") {
    for (const { id, p, at } of now) { const j = p.r === undefined ? p.pts.findIndex((x) => hyp(x, q) < NEAR) : -1; if (j >= 0) return { on: [id, "p", at + j] }; }
    return null;
  }
  const all = now.flatMap(({ id, p, at }) => lines(p).map((l) => ({ ...l, id, at })));
  const a = q, b = part.pts[(i + 1) % part.pts.length], d = hyp(a, b);
  for (const l of all) {
    if (hyp(l.a, a) < NEAR && hyp(l.b, b) < NEAR) return { on: [l.id, "l", l.at + l.i] };
    if (hyp(l.a, b) < NEAR && hyp(l.b, a) < NEAR) return { on: [l.id, "l", l.at + l.i], back: true };
  }
  if (whole) return null;
  // a piece of the line is enough to say where it runs
  if (d < 1e-9) return null;
  const along = (x: Pt) => ((x.x - a.x) * (b.x - a.x) + (x.y - a.y) * (b.y - a.y)) / d, off = (x: Pt) => Math.abs((x.x - a.x) * (b.y - a.y) - (x.y - a.y) * (b.x - a.x)) / d;
  let best: { f: Found; long: number } | null = null;
  for (const l of all) {
    if (off(l.a) > NEAR || off(l.b) > NEAR) continue;
    const s = along(l.a), t = along(l.b), long = Math.min(d, Math.max(s, t)) - Math.max(0, Math.min(s, t));
    if (long > NEAR && (!best || long > best.long)) best = { f: { on: [l.id, "l", l.at + l.i], ...(t < s ? { back: true } : {}) }, long };
  }
  return best?.f ?? null;
}

/** kinds for which a line has to be as long as it was */
const LONG = new Set(["length", "wide", "high", "equal", "middle"]);

/** A rule on what the shapes became, or what became of it: "lost". `other`: a shape that wasn't changed. */
export function moveRule(r: SizeRule, on: SizeOn[], sources: Map<string, Source>, parts: Map<string, GeoPart[]>): { rule: SizeRule; on: SizeOn[] } | "lost" {
  const found = on.map((o): Found | null => { const s = sources.get(o[0]); return s ? findOn(o, s, parts, LONG.has(r.kind)) : { on: o }; });
  if (r.kind === "round") {
    const l = found.filter((f): f is Found => !!f);
    // a radius a parameter sets holds at every corner it's for
    return !l.length || (r.by && l.length < on.length) ? "lost" : { rule: r, on: l.map((f) => f.on) };
  }
  if (found.some((f) => !f)) return "lost";
  const l = found as Found[], turned = r.turn && l.some((f) => f.back);
  return { rule: turned ? { ...r, turn: r.turn!.map((t, i) => t !== !!l[i]?.back) as [boolean, boolean] } : r, on: l.map((f) => f.on) };
}
