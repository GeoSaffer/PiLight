// Sizes and rules on shapes (parametric drawing; the user, 2026-12-29): what a shape's points, lines and circles are,
// what a change to the design means for them, and which shapes hold their size. The rules are met by the engine
// (crates/core/src/sketch); src/lib/sizes.ts asks it. Pure, so it can be tested.
import { cornerNodes, flattenNodes, mapNode, nodesOf, pathHasCurves, withNodes } from "./bezier";
import { moveRule, readOutline, type Source } from "./carry";
import { cornersOf, sharpened } from "./corners";
import { ellipsePath, itemBox, mapItem, scaleAbout, shapePaths, translate } from "./geom";
import type { CurveNode, Doc, Geo, GeoPart, Item, Path, Pt, SizeOn, SizeRule, VectorItem } from "./types";

type Ruled = VectorItem & { geo: Geo };
export const isRuled = (it: Item | undefined): it is Ruled => it?.kind === "vector" && !!it.geo;
const hyp = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);

/** kinds with a size, and those of them that aren't a length */
const SIZED = new Set(["length", "wide", "high", "apart", "radius", "diameter", "angle", "round"]);
export const isSized = (r: Pick<SizeRule, "kind">) => SIZED.has(r.kind);

// ---------------------------------------------------------------- a shape's points and lines

/** More corners than this, and the shape keeps its form as a whole: it moves, turns and grows, but doesn't bend. */
const MOST = 60;

/** The circle an outline is, or null. */
export function circleOf(p: Path): { x: number; y: number; r: number } | null {
  const n = p.nodes;
  if (!p.closed || !n || n.length !== 4 || !n.every((q) => q.in && q.out)) return null;
  const c = { x: (n[0].x + n[2].x) / 2, y: (n[0].y + n[2].y) / 2 }, r = hyp(n[0], c), near = 2e-3 * r + 1e-4;
  if (r < 1e-3 || n.some((q) => Math.abs(hyp(q, c) - r) > near)) return null;
  return p.pts.every((q) => Math.abs(hyp(q, c) - r) <= near + 0.02) ? { ...c, r } : null;
}

const plain = (p: Pt): Pt => ({ x: p.x, y: p.y });
let ruleSeq = 1;
export const newRuleId = () => `r${Date.now().toString(36)}${(ruleSeq++).toString(36)}`;
const rule = (kind: SizeRule["kind"], on: SizeOn[], more: Partial<SizeRule> = {}): SizeRule => ({ id: newRuleId(), kind, on, ...more });
/** a length that means the same whatever unit the project's sizes are typed in */
export const inMm = (v: number) => `${Number(v.toFixed(4))} mm`;

/** Right angles stay right angles; one that follows from the others needn't be said. */
function squares(parts: GeoPart[]): SizeRule[] {
  const out: SizeRule[] = [];
  let at = 0;
  for (const p of parts) {
    const n = p.pts.length, l: number[] = [];
    if (p.r === undefined) for (let i = 0; i < n; i++) {
      if (n < 3 || (!p.closed && (i === 0 || i === n - 1))) continue;
      const a = p.pts[(i + n - 1) % n], b = p.pts[i], c = p.pts[(i + 1) % n], len = hyp(a, b) * hyp(b, c);
      if (len > 1e-9 && Math.abs((a.x - b.x) * (c.x - b.x) + (a.y - b.y) * (c.y - b.y)) / len < 1e-4) l.push(i);
    }
    if (p.closed && l.length === n) l.shift();
    for (const i of l) out.push(rule("perpendicular", [["", "l", at + ((i + n - 1) % n)], ["", "l", at + i]]));
    at += n;
  }
  return out;
}

/** A shape's points, lines and circles, for its first size or rule. Null: it can't have any. */
export function geoOf(it: Item): Geo | null {
  if (it.kind !== "vector" || it.made || it.barcode || it.text?.onPath || !it.paths.length) return null;
  if (it.geo) return it.geo;
  const s = it.shape;
  // letters and curves keep their form
  const curvy = (): Geo => ({ of: it.id, whole: true, curvy: true, parts: it.paths.map((p) => ({ pts: nodesOf(p).map(plain), closed: p.closed })), rules: [] });
  if (it.text) return curvy();
  const rounds = new Map<string, { on: SizeOn[]; r: number; cove: boolean }>();
  let sharp: Path[];
  if (s) {
    sharp = shapePaths({ ...s, radius: 0, radii: undefined });
    for (const c of cornersOf(it)) if (c.r > 0.01) note(rounds, sharp, c.pi, c.i, c.r, !!c.cove);
  } else {
    const corners = cornersOf(it);
    sharp = it.paths.map((p, pi) => {
      const mine = corners.filter((c) => c.pi === pi && c.nodes === 2);
      if (!mine.length) return p;
      const row = sharpened(p, mine), curves = row.some((o) => !o.c && (o.node.in || o.node.out));
      return curves ? p : { closed: p.closed, pts: row.map((o) => plain(o.node)) };
    });
    corners.forEach((c) => { if (c.nodes === 2 && !sharp[c.pi].nodes) note(rounds, sharp, c.pi, sharp[c.pi].pts.reduce((b, q, i, l) => (hyp(q, c.at) < hyp(l[b], c.at) ? i : b), 0), c.r, !!c.cove); });
  }
  const parts: GeoPart[] = [];
  for (const p of sharp) {
    const c = circleOf(p);
    if (c) parts.push({ pts: [{ x: c.x, y: c.y }], closed: true, r: c.r });
    else if (pathHasCurves(p)) return curvy();
    else parts.push({ pts: (p.nodes ?? p.pts).map(plain), closed: p.closed });
  }
  // a hexagon stays a hexagon; what's drawn line by line can change side by side
  const round = parts.filter((p) => p.r !== undefined).length;
  const whole = round < parts.length && ((!!s && s.type !== "rect" && s.type !== "path" && s.type !== "ellipse") || parts.reduce((n, p) => n + p.pts.length, 0) > MOST);
  if (whole && round) return curvy();
  const rules = whole ? [] : squares(parts);
  // a ring's circles stay around the same middle
  let at = 0;
  const middles: { n: number; p: Pt }[] = [];
  for (const p of parts) {
    if (p.r !== undefined) {
      const same = middles.find((m) => hyp(m.p, p.pts[0]) < 1e-3);
      if (same) rules.push(rule("middle", [["", "c", at], ["", "c", same.n]])); else middles.push({ n: at, p: p.pts[0] });
    }
    at += p.pts.length;
  }
  for (const g of rounds.values()) rules.push(rule("round", g.on, { size: inMm(g.r), v: g.r, ...(g.cove ? { cove: true } : {}) }));
  return { of: it.id, ...(whole ? { whole } : {}), parts, rules };
}
function note(to: Map<string, { on: SizeOn[]; r: number; cove: boolean }>, sharp: Path[], pi: number, i: number, r: number, cove: boolean) {
  const key = `${r.toFixed(3)}${cove}`, at = sharp.slice(0, pi).reduce((n, p) => n + (circleOf(p) ? 1 : p.pts.length), 0) + i;
  const g = to.get(key) ?? { on: [], r, cove };
  g.on.push(["", "p", at]);
  to.set(key, g);
}

/** The outline: rounded where a rule says so. A curvy shape's is its own. */
export function geoPaths(g: Geo): Path[] {
  const radii = new Map<number, { r: number; cove: boolean }>();
  for (const r of g.rules) if (r.kind === "round" && r.v) for (const o of r.on) radii.set(o[2], { r: r.v, cove: !!r.cove });
  let at = 0;
  return g.parts.map((p) => {
    const from = at;
    at += p.pts.length;
    if (p.r !== undefined) return ellipsePath(p.pts[0].x, p.pts[0].y, p.r, p.r);
    const own: Record<number, number> = {}, coves: Record<number, boolean> = {};
    p.pts.forEach((_, i) => { const r = radii.get(from + i); if (r) { own[i] = r.r; coves[i] = r.cove; } });
    const round = Object.keys(own).length > 0;
    if (!round && !p.bends) return { closed: p.closed, pts: p.pts.map(plain) };
    const row = cornerNodes(p.pts, 0, round ? own : undefined, p.closed, false, coves), n = row.length;
    for (const [k, l] of Object.entries(p.bends ?? {})) {
      const i = Number(k), a = row[i], b = row[(i + 1) % n], { x: _x, y: _y, ...start } = l[0], { x: _u, y: _v, ...end } = l[l.length - 1];
      a[a.length - 1] = { ...a[a.length - 1], ...start };
      b[0] = { ...b[0], ...end };
    }
    const nodes = row.flatMap((l, i) => (p.bends?.[i] ? [...l, ...p.bends[i].slice(1, -1).map((q) => ({ ...q }))] : l));
    return nodes.some((q) => q.in || q.out) ? withNodes(nodes, p.closed) : { closed: p.closed, pts: nodes.map(plain) };
  });
}

/** The shape with these points and rules, drawn anew. */
export function withGeo(it: VectorItem, geo: Geo): VectorItem {
  const { shape: _s, ...rest } = it;
  return geo.curvy ? { ...it, geo } : drawn({ ...rest, geo, paths: geoPaths(geo) });
}

/** A shape with rules whose outline was moved: its points went along (`mapItem` in geom.ts). */
export function mapRuled(it: VectorItem, f: (p: Pt) => Pt): VectorItem {
  const geo = mapGeo(it.geo!, f);
  return geo.curvy ? { ...it, geo } : withGeo(it, geo);
}

/** outlines known to be what their points and rules say */
const known = new WeakMap<Path[], Geo>();
function drawn(it: Ruled): Ruled { known.set(it.paths, it.geo); return it; }
const sameSpot = (a: Pt, b: Pt) => Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01;
const sameNode = (a: CurveNode, b: CurveNode) => sameSpot(a, b) && !a.in === !b.in && !a.out === !b.out && (!a.in || sameSpot(a.in, b.in!)) && (!a.out || sameSpot(a.out, b.out!));
/** The same outline, wherever it starts. */
function sameLine(p: Path, q: Path): boolean {
  const a: CurveNode[] = p.nodes ?? p.pts, b: CurveNode[] = q.nodes ?? q.pts, n = a.length;
  if (n !== b.length || p.closed !== q.closed) return false;
  for (let k = 0; k < (p.closed ? n : 1); k++) if (sameNode(a[0], b[k]) && a.every((o, i) => sameNode(o, b[(i + k) % n]))) return true;
  return false;
}
/** Whether its outline is still the one its points and rules make: node editing and the like change only the outline. */
export function fits(it: Ruled): boolean {
  if (known.get(it.paths) === it.geo) return true;
  const g = it.geo;
  const l = g.curvy ? null : geoPaths(g);
  const ok = l
    ? it.paths.length === l.length && it.paths.every((p, i) => sameLine(p, l[i]))
    : it.paths.length === g.parts.length && it.paths.every((p, i) => { const n = p.nodes ?? p.pts; return n.length === g.parts[i].pts.length && n.every((q, k) => sameSpot(q, g.parts[i].pts[k])); });
  if (ok) known.set(it.paths, g);
  return ok;
}

/** A shape's points moved the way its outline is (`mapItem` in geom.ts): round stays round. */
export function mapGeo(g: Geo, f: (p: Pt) => Pt): Geo {
  return { ...g, parts: g.parts.map((p) => {
    const pts = p.pts.map((q) => plain(f(q)));
    if (p.r === undefined) return { ...p, pts, ...(p.bends ? { bends: Object.fromEntries(Object.entries(p.bends).map(([k, l]) => [k, l.map((q) => mapNode(q, f))])) } : {}) };
    const c = p.pts[0], a = f({ x: c.x + 1, y: c.y }), b = f({ x: c.x, y: c.y + 1 });
    return { ...p, pts, r: p.r * Math.sqrt(Math.abs((a.x - pts[0].x) * (b.y - pts[0].y) - (a.y - pts[0].y) * (b.x - pts[0].x))) };
  }) };
}

export const pointsOf = (g: Geo): Pt[] => g.parts.flatMap((p) => p.pts);
/** Each point's part, and where the part starts. */
function partAt(g: Geo, n: number): { part: GeoPart; i: number; from: number } | null {
  let from = 0;
  for (const part of g.parts) { if (n < from + part.pts.length) return { part, i: n - from, from }; from += part.pts.length; }
  return null;
}
/** The ends of the line that starts at a point. */
export function lineAt(g: Geo, n: number): [Pt, Pt] | null {
  const at = partAt(g, n);
  if (!at || at.part.r !== undefined || at.part.pts.length < 2 || at.part.bends?.[at.i]) return null;
  const { pts, closed } = at.part;
  return at.i + 1 < pts.length ? [pts[at.i], pts[at.i + 1]] : closed && pts.length > 2 ? [pts[at.i], pts[0]] : null;
}
export function circleAt(g: Geo, n: number): { x: number; y: number; r: number } | null {
  const at = partAt(g, n);
  return at?.part.r !== undefined ? { ...at.part.pts[0], r: at.part.r } : null;
}

// ---------------------------------------------------------------- rules in the design

/** A rule with the shape it's kept with, and what it's about by the shapes' own ids. */
export interface Placed { host: string; rule: SizeRule; on: SizeOn[] }
export function rulesOf(items: Item[]): Placed[] {
  return items.flatMap((it) => (isRuled(it) ? it.geo.rules.map((r) => ({ host: it.id, rule: r, on: r.on.map((o): SizeOn => [o[0] || it.id, o[1], o[2]]) })) : []));
}
/** The shapes a parameter sets something of. */
export function setByParam(items: Item[]): Set<string> {
  return new Set(rulesOf(items).filter((p) => p.rule.by).flatMap((p) => p.on.map((o) => o[0])));
}
/** All shapes that rules connect with these, by id. */
export function connected(items: Item[], ids: Iterable<string>): Set<string> {
  const near = new Map<string, string[]>();
  for (const p of rulesOf(items)) { const l = [...new Set([p.host, ...p.on.map((o) => o[0])])]; for (const a of l) near.set(a, [...(near.get(a) ?? []), ...l]); }
  const out = new Set<string>(), todo = [...ids];
  while (todo.length) { const id = todo.pop()!; if (out.has(id)) continue; out.add(id); todo.push(...(near.get(id) ?? [])); }
  return out;
}

/** What was done to shapes with rules: these were moved or resized, about that point. */
export interface Moved { held: Set<string>; resized: Map<string, number> }
export interface Followed { items: Item[]; moved: Moved; /** a shape whose outline a parameter holds was changed: nothing may happen */ refused?: string }

/** How a shape went from one place to another: moved and turned (`m` turns directions along), or made another size. */
function motion(a: Geo, b: Geo): { m: [number, number, number, number] } | { pin: number } | null {
  const p = pointsOf(a), q = pointsOf(b);
  if (p.length !== q.length) return { pin: 0 };
  const near = 1e-6 * (1 + p.reduce((m, o) => Math.max(m, hyp(o, p[0])), 0));
  const same = (i: number) => Math.abs(p[i].x - q[i].x) < 1e-9 && Math.abs(p[i].y - q[i].y) < 1e-9;
  const r = (g: Geo) => g.parts.map((o) => o.r ?? 0), ra = r(a), rb = r(b), sameR = ra.every((v, i) => Math.abs(v - rb[i]) < near);
  if (sameR && p.every((_, i) => same(i))) return null;
  // the point farthest from the first gives the turn, the one farthest from the line between them the mirror image
  const far = p.reduce((b, o, i) => (hyp(o, p[0]) > hyp(p[b], p[0]) ? i : b), 0);
  const u = { x: p[far].x - p[0].x, y: p[far].y - p[0].y }, v = { x: q[far].x - q[0].x, y: q[far].y - q[0].y };
  const turn = Math.atan2(v.y, v.x) - Math.atan2(u.y, u.x), cos = Math.cos(turn), sin = Math.sin(turn), axis = Math.atan2(v.y, v.x) + Math.atan2(u.y, u.x);
  const ways: [number, number, number, number][] = [[cos, sin, -sin, cos], [Math.cos(axis), Math.sin(axis), Math.sin(axis), -Math.cos(axis)]];
  if (sameR) for (const m of ways) if (p.every((o, i) => hyp({ x: q[0].x + m[0] * (o.x - p[0].x) + m[2] * (o.y - p[0].y), y: q[0].y + m[1] * (o.x - p[0].x) + m[3] * (o.y - p[0].y) }, q[i]) < near)) return { m };
  return { pin: p.reduce((b, o, i) => (hyp(o, q[i]) < hyp(p[b], q[b]) - 1e-9 ? i : b), 0) };
}

/** Which shapes a new one was made from (Weld, Combine): their sizes go along where their sides do. */
const madeFrom = new WeakMap<Item, string[]>();
export function cameFrom<T extends Item>(it: T, ids: string[]): T { madeFrom.set(it, ids); return it; }

/** a rule the shape's own outline gives it, not one someone set */
const ownRule = (r: SizeRule, on: SizeOn[]) => !r.by && (r.kind === "perpendicular" || r.kind === "round" || (r.kind === "middle" && on.length === 2 && on.every((o) => o[1] === "c" && o[0] === on[0][0])));

/**
 * Shapes whose outline was changed, or that became others: what their sizes and rules are about is found again in what
 * they are now. `geos`: what those shapes have now (undefined: nothing any more), and the shapes elsewhere whose rules are
 * about them. Refused: a side a parameter sets isn't there any more as it was.
 */
function carried(was: Map<string, Item>, now: Map<string, Item>): { items: Map<string, VectorItem>; geos: Map<string, Geo | undefined>; refused?: string } | null {
  const became = new Map<string, string[]>(), from = new Map<string, string[]>();
  const add = (id: string, to: string) => { became.set(id, [...(became.get(id) ?? []), to]); from.set(to, [...(from.get(to) ?? []), id]); };
  const odd = new Set([...now.values()].filter((i) => isRuled(i) && !fits(i)).map((i) => i.id));
  for (const it of now.values()) {
    if (it.kind !== "vector") continue;
    const made = madeFrom.get(it);
    if (made) { for (const id of made) if (isRuled(was.get(id)) && (id === it.id ? odd.has(id) || made.length > 1 : !now.has(id))) add(id, it.id); }
    // pieces that came off say which shape they're from
    else if (odd.has(it.id)) { const of = it.geo!.of; if (of === it.id || (was.has(of) && (!now.has(of) || odd.has(of)))) add(of, it.id); }
  }
  if (!became.size) return null;
  const sources = new Map<string, Source>();
  for (const [id, to] of became) { const here = now.get(id), old = isRuled(here) && !madeFrom.has(here) ? here : was.get(id); if (isRuled(old)) sources.set(id, { id, geo: old.geo, to: to.includes(id) ? [id, ...to.filter((o) => o !== id)] : to }); }
  const rules = rulesOf([...[...sources].map(([id, s]) => ({ ...(was.get(id) ?? now.get(id)), id, geo: s.geo }) as Item), ...[...now.values()].filter((i) => !from.has(i.id))])
    .filter((p) => p.on.some((o) => sources.has(o[0])));
  const items = new Map<string, VectorItem>(), parts = new Map<string, GeoPart[]>(), fresh = new Map<string, Geo>(), geos = new Map<string, Geo | undefined>();
  for (const [id, ids] of from) {
    const { geo: _g, ...bare } = now.get(id) as VectorItem, geo = ids.flatMap((i) => sources.get(i)?.geo ?? []);
    // letters and curves keep their form, and are only something to be in the middle of
    const alone = !rules.some((p) => !ownRule(p.rule, p.on) && p.on.some((o) => ids.includes(o[0]) && o[1] !== "s"));
    const g = alone ? geoOf(bare) : null;
    if (g) fresh.set(id, g);
    items.set(id, bare);
    parts.set(id, g?.parts ?? (alone || bare.made || bare.barcode || bare.text ? [] : readOutline(bare.paths, geo, madeFrom.has(now.get(id)!))));
  }
  const kept = new Map<string, SizeRule[]>(), others = new Map<string, Map<string, SizeRule | null>>(), needed = new Set<string>();
  for (const p of rules) {
    const m = moveRule(p.rule, p.on, sources, parts);
    if (m === "lost" && p.rule.by) return { items, geos, refused: (was.get(p.on.find((o) => sources.has(o[0]))![0]) as VectorItem)?.name ?? "" };
    if (from.has(p.host) || sources.has(p.host)) {
      if (m === "lost") continue;
      // kept with the first shape it's about that is one of these
      const host = m.on.find((o) => from.has(o[0]))![0];
      if (!ownRule(p.rule, p.on)) for (const o of m.on) needed.add(o[0]);
      kept.set(host, [...(kept.get(host) ?? []), { ...m.rule, on: m.on.map((o): SizeOn => [o[0] === host ? "" : o[0], o[1], o[2]]) }]);
    } else {
      const l = others.get(p.host) ?? new Map<string, SizeRule | null>();
      l.set(p.rule.id, m === "lost" ? null : { ...m.rule, on: m.on.map((o): SizeOn => [o[0] === p.host ? "" : o[0], o[1], o[2]]) });
      others.set(p.host, l);
      if (m !== "lost") for (const o of m.on) needed.add(o[0]);
    }
  }
  for (const id of from.keys()) {
    const g = fresh.get(id) ?? { of: id, parts: parts.get(id)!, rules: [] };
    if (!needed.has(id) || !g.parts.length) { geos.set(id, undefined); continue; }
    // right angles as they are now; the others stay
    const own = fresh.has(id) ? g.rules : squares(g.parts), key = (r: SizeRule) => r.on.map((o) => o.join()).sort().join(" ");
    const there = new Set(own.filter((r) => r.kind === "perpendicular").map(key));
    const mine = (kept.get(id) ?? []).filter((r) => (r.kind === "perpendicular" ? !there.has(key(r)) && right(g, r) : !fresh.has(id) || r.kind !== "round"));
    geos.set(id, { ...g, of: id, rules: [...own, ...mine] });
  }
  for (const [id, l] of others) { const g = (now.get(id) as Ruled).geo; geos.set(id, { ...g, rules: g.rules.flatMap((r) => { const n = l.get(r.id); return n === undefined ? [r] : n ? [n] : []; }) }); }
  return { items, geos };
}
/** Two of a shape's own lines that are at a right angle, or one that isn't its own. */
function right(g: Geo, r: SizeRule): boolean {
  if (r.on.some((o) => o[0])) return true;
  const l = r.on.map((o) => lineAt(g, o[2]));
  if (!l[0] || !l[1]) return false;
  const [u, v] = (l as [Pt, Pt][]).map(([a, b]) => ({ x: b.x - a.x, y: b.y - a.y }));
  return Math.abs(u.x * v.x + u.y * v.y) <= 1e-4 * Math.hypot(u.x, u.y) * Math.hypot(v.x, v.y);
}

/**
 * What a change to the design means for the shapes with rules: copies get rules of their own, rules about what's gone go
 * too, those of one whose outline was edited stay where its sides are, and "level" turns with what was turned. Null: none
 * of it matters.
 */
export function followed(before: Item[], after: Item[]): Followed | null {
  if (before === after || !after.some((i) => isRuled(i) || madeFrom.has(i))) return null;
  const was = new Map(before.map((i) => [i.id, i])), now = new Map(after.map((i) => [i.id, i]));
  const moved: Moved = { held: new Set(), resized: new Map() };
  const change = new Map<string, Geo | undefined>(), turned = new Map<string, [number, number, number, number]>();
  const to = carried(was, now);
  if (to?.refused !== undefined) return { items: after, moved, refused: to.refused };
  for (const [id, g] of to?.geos ?? []) { change.set(id, g); if (g && to!.items.has(id)) moved.held.add(id); }
  // the k-th copies of several shapes belong together
  const copies = new Map<string, string[]>(), nth = new Map<string, number>();
  for (const it of after) if (isRuled(it) && it.geo.of !== it.id && !to?.items.has(it.id)) { const l = copies.get(it.geo.of) ?? []; nth.set(it.id, l.length); copies.set(it.geo.of, [...l, it.id]); }
  for (const it of after) {
    if (!isRuled(it) || to?.items.has(it.id) || (was.get(it.id) === it && it.geo.rules.every((r) => r.on.every((o) => !o[0] || now.has(o[0]))))) continue;
    // a copy that isn't like what it was copied from
    if (!fits(it)) { change.set(it.id, undefined); continue; }
    let g = change.get(it.id) ?? it.geo;
    if (g.of !== it.id) {
      const k = nth.get(it.id)!, rules = g.rules.flatMap((r) => {
        const on = r.on.map((o): SizeOn | null => { const to = o[0] && (o[0] === g.of ? "" : copies.get(o[0])?.[k]); return to === undefined ? null : [to, o[1], o[2]]; });
        return on.every((o) => o) ? [{ ...r, id: newRuleId(), on: on as SizeOn[] }] : [];
      });
      change.set(it.id, (g = { ...g, of: it.id, rules }));
      continue;
    }
    const old = was.get(it.id), how = isRuled(old) ? motion(old.geo, g) : null;
    if (how) { moved.held.add(it.id); if ("pin" in how) moved.resized.set(it.id, how.pin); else turned.set(it.id, how.m); }
  }
  const there = (o: SizeOn) => !o[0] || (now.has(o[0]) && (change.has(o[0]) ? !!change.get(o[0]) : isRuled(now.get(o[0]))));
  const items = after.map((was) => {
    let it = was;
    const now = to?.items.get(it.id), next = now && change.get(it.id);
    // drawn anew where that's the same outline: what Weld made of a round corner is an arc again
    if (now && next) { const drawnNow = madeFrom.has(it) && !next.curvy ? withGeo(now, next) : { ...now, geo: next }; if (!next.curvy) known.set(drawnNow.paths, next); it = drawnNow; }
    if (!isRuled(it)) return it;
    if (change.has(it.id) && !change.get(it.id)) { const { geo: _g, ...rest } = it; return rest; }
    const g = change.get(it.id) ?? it.geo;
    let same = g === it.geo;
    const rules = g.rules.flatMap((r) => {
      if (!r.on.every(there)) { same = false; return []; }
      if (!["horizontal", "vertical", "wide", "high"].includes(r.kind)) return [r];
      const l = r.on.map((o) => turned.get(o[0] || it.id)), m = l[0];
      if (!m || l.some((n) => !n || n.some((v, i) => Math.abs(v - m[i]) > 1e-6))) return [r];
      const a = ((r.way ?? 0) * Math.PI) / 180, x = Math.cos(a), y = Math.sin(a);
      let way = (Math.atan2(m[1] * x + m[3] * y, m[0] * x + m[2] * y) * 180) / Math.PI;
      if (Math.abs(way) < 1e-7) way = 0;
      if (Math.abs(way - (r.way ?? 0)) < 1e-7) return [r];
      same = false;
      return [{ ...r, way }];
    });
    if (same) return it;
    const geo = { ...g, rules };
    if (fits({ ...it, geo: g })) known.set(it.paths, geo);
    return { ...it, geo };
  });
  return { items, moved };
}

/** Whether rules tie these shapes to others. */
export const tiedOut = (items: Item[], ids: string[]) => { const l = new Set(ids); return items.some((i) => l.has(i.id) && isRuled(i)) && [...connected(items, ids)].some((id) => !l.has(id)); };

// ---------------------------------------------------------------- the engine's side of it

/** What the engine is asked (crates/core/src/sketch/mod.rs). */
export interface SketchAsk {
  unit: number; params: { name: string; value: string }[]; was?: { name: string; value: string }[];
  shapes: { parts: { pts: [number, number][]; closed: boolean; r?: number }[]; whole: boolean; locked: boolean; held: boolean; resized: boolean; pin: number }[];
  rules: { kind: string; on: [number, string, number][]; size?: string; v: number; turn?: [boolean, boolean]; way: number; cove: boolean }[];
  changed?: number; new?: boolean;
}
export interface SketchAnswer {
  trouble: string | null; against: number[]; shapes: { parts: { pts: [number, number][]; r: number | null }[] }[];
  rules: { size: string | null; v: number; by: boolean }[]; params: { name: string; value: string }[]; values: ([number, boolean] | null)[];
}
export const unitIn = (doc: Doc) => (doc.sizesIn === "in" ? 25.4 : 1);

export interface Question { ask: SketchAsk; ids: string[]; rules: Placed[] }
/** The question for these shapes and all that rules connect with them. */
export function question(doc: Doc, ids: Iterable<string>, moved: Moved | null, more: { was?: Doc["params"]; changed?: string; new?: boolean } = {}): Question {
  const all = connected(doc.items, ids), locked = new Set(doc.layers.filter((l) => l.locked).map((l) => l.id));
  const items = doc.items.filter((i): i is Ruled => all.has(i.id) && isRuled(i)), at = new Map(items.map((i, n) => [i.id, n]));
  const rules = rulesOf(items).filter((p) => p.on.every((o) => at.has(o[0])));
  const changed = more.changed === undefined ? -1 : rules.findIndex((p) => p.rule.id === more.changed);
  return {
    ids: items.map((i) => i.id), rules,
    ask: {
      unit: unitIn(doc), params: (doc.params ?? []).map(({ name, value }) => ({ name, value })), ...(more.was ? { was: more.was.map(({ name, value }) => ({ name, value })) } : {}),
      shapes: items.map(({ id, layerId, geo: g }) => ({
        parts: g.parts.map((p) => ({ pts: p.pts.map((q): [number, number] => [q.x, q.y]), closed: p.closed, ...(p.r !== undefined ? { r: p.r } : {}) })),
        whole: !!g.whole, locked: locked.has(layerId) && !moved?.held.has(id), held: !!moved?.held.has(id), resized: !!moved?.resized.has(id), pin: moved?.resized.get(id) ?? 0,
      })),
      rules: rules.map((p) => ({ kind: p.rule.kind, on: p.on.map((o): [number, string, number] => [at.get(o[0])!, o[1], o[2]]), ...(p.rule.size !== undefined ? { size: p.rule.size } : {}), v: p.rule.v ?? 0, ...(p.rule.turn ? { turn: p.rule.turn } : {}), way: p.rule.way ?? 0, cove: !!p.rule.cove })),
      ...(changed >= 0 ? { changed, new: !!more.new } : {}),
    },
  };
}

/** The shapes where the engine put them, with their rules' sizes. The same list if nothing changed. */
export function answered(items: Item[], q: Question, a: SketchAnswer): Item[] {
  const at = new Map(q.ids.map((id, n) => [id, n])), sizes = new Map(q.rules.map((p, n) => [`${p.host} ${p.rule.id}`, a.rules[n]]));
  let any = false;
  const out = items.map((it) => {
    const n = at.get(it.id);
    if (n === undefined || !isRuled(it)) return it;
    let same = true, still = true;
    const rules = it.geo.rules.map((r) => {
      const s = sizes.get(`${it.id} ${r.id}`);
      if (!s || !isSized(r) || (s.size === r.size && s.v === r.v && s.by === !!r.by)) return r;
      if (r.kind === "round") still = false;
      same = false;
      const { by: _b, ...rest } = r;
      return { ...rest, size: s.size ?? r.size, v: s.v, ...(s.by ? { by: true } : {}) };
    });
    const parts = it.geo.parts.map((p, k): GeoPart => {
      const b = a.shapes[n].parts[k];
      if (p.pts.every((o, i) => Math.abs(o.x - b.pts[i][0]) < 1e-9 && Math.abs(o.y - b.pts[i][1]) < 1e-9) && (p.r === undefined || Math.abs(p.r - b.r!) < 1e-9)) return p;
      same = still = false;
      const pts = b.pts.map(([x, y]) => ({ x, y }));
      return { ...p, pts, ...(p.r !== undefined ? { r: b.r! } : {}), ...(p.bends ? { bends: bent(p, pts) } : {}) };
    });
    if (same) return it;
    any = true;
    const geo = { ...it.geo, parts, rules };
    if (geo.curvy) { const o = still ? it : asWhole(it, pointsOf(it.geo), pointsOf(geo)); const done = { ...o, geo }; return still ? done : drawn(done); }
    if (still) { if (known.get(it.paths) === it.geo) known.set(it.paths, geo); return { ...it, geo }; }
    return withGeo(it, geo);
  });
  return any ? out : items;
}

/** The curves between corners that were moved: each goes along with the two it's between. */
function bent(p: GeoPart, pts: Pt[]): Record<number, CurveNode[]> {
  const n = pts.length;
  return Object.fromEntries(Object.entries(p.bends!).map(([k, l]) => {
    const i = Number(k), a = p.pts[i], b = p.pts[(i + 1) % n], c = pts[i], d = pts[(i + 1) % n];
    const u = { x: b.x - a.x, y: b.y - a.y }, v = { x: d.x - c.x, y: d.y - c.y }, long = u.x * u.x + u.y * u.y;
    const [m, w] = long < 1e-12 ? [1, 0] : [(u.x * v.x + u.y * v.y) / long, (u.x * v.y - u.y * v.x) / long];
    return [k, l.map((q) => mapNode(q, (o) => ({ x: c.x + m * (o.x - a.x) - w * (o.y - a.y), y: c.y + w * (o.x - a.x) + m * (o.y - a.y) })))];
  }));
}

/** A curvy shape moved, turned and grown as its points were. */
function asWhole(it: Ruled, p: Pt[], q: Pt[]): VectorItem {
  const far = p.reduce((b, o, i) => (hyp(o, p[0]) > hyp(p[b], p[0]) ? i : b), 0);
  const u = { x: p[far].x - p[0].x, y: p[far].y - p[0].y }, v = { x: q[far].x - q[0].x, y: q[far].y - q[0].y }, d = u.x * u.x + u.y * u.y;
  if (d < 1e-12) return translate(it, q[0].x - p[0].x, q[0].y - p[0].y) as VectorItem;
  const a = (u.x * v.x + u.y * v.y) / d, b = (u.x * v.y - u.y * v.x) / d;
  // only moved, or only grown: it keeps the settings it was made with
  if (Math.abs(b) < 1e-9) return translate(scaleAbout(it, p[0].x, p[0].y, a, a), q[0].x - p[0].x, q[0].y - p[0].y) as VectorItem;
  return mapItem(it, (o) => ({ x: q[0].x + a * (o.x - p[0].x) - b * (o.y - p[0].y), y: q[0].y + b * (o.x - p[0].x) + a * (o.y - p[0].y) })) as VectorItem;
}

/** A shape without its sizes and rules: its outline stays (Convert to Path). */
export function bare(it: VectorItem): VectorItem {
  const { geo: _g, ...rest } = it;
  return rest;
}

// ---------------------------------------------------------------- finding what's under the mouse

export interface Spot { on: SizeOn; d: number }
/** The point, circle, line or whole shape nearest to `p`, within `tol` mm: points before lines, lines before shapes.
 *  Without `corners`, a line's ends are the line too. */
export function spotAt(items: Item[], p: Pt, tol: number, geoFor: (it: VectorItem) => Geo | null, corners = true): SizeOn | null {
  let point: Spot | null = null, line: Spot | null = null, inside: { on: SizeOn; size: number } | null = null;
  const near = (a: Spot | null, on: SizeOn, d: number): Spot | null => (d <= tol && (!a || d < a.d) ? { on, d } : a);
  for (const it of items) {
    if (it.kind !== "vector") continue;
    const b = itemBox(it);
    if (p.x < b.minX - tol || p.x > b.maxX + tol || p.y < b.minY - tol || p.y > b.maxY + tol) continue;
    const g = geoFor(it);
    if (!g) continue;
    if (!g.curvy) {
      pointsOf(g).forEach((q, i) => {
        const c = circleAt(g, i);
        if (c) { line = near(line, [it.id, "c", i], Math.abs(hyp(c, p) - c.r)); point = near(point, [it.id, "c", i], hyp(c, p)); return; }
        if (corners) point = near(point, [it.id, "p", i], hyp(q, p));
        const l = lineAt(g, i);
        if (l) line = near(line, [it.id, "l", i], fromLine(p, l[0], l[1]));
      });
    }
    const size = (b.maxX - b.minX) * (b.maxY - b.minY);
    if ((!inside || size < inside.size) && p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY) inside = { on: [it.id, "s", 0], size };
  }
  return ((point ?? line) as Spot | null)?.on ?? (inside as { on: SizeOn } | null)?.on ?? null;
}
export function fromLine(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x, dy = b.y - a.y, k = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return hyp(p, { x: a.x + k * dx, y: a.y + k * dy });
}
