// Line ends that a node edit brings together become one node (the user, 2026-12-29): two halves cut out with the Scissors
// are one outline again, and an end dragged onto another joins it.
import { fromNodes, reverseNodes } from "./actions/nodes";
import { nodesOf, segment } from "./bezier";
import { cameFrom } from "./sketch";
import { pickable } from "./store";
import type { CurveNode, Doc, Path, Pt, VectorItem } from "./types";

/** Ends this near each other (mm) are at the same spot: crossings with curves aren't found more exactly than that. */
const SAME = 0.05;
/** Neighbors along one line only when they're really on top of each other: fine curves have nodes very close together. */
const ON_TOP = 1e-3;

interface End { id: string; pi: number; last: boolean; at: Pt }
const near = (a: Pt, b: Pt, r: number) => Math.hypot(a.x - b.x, a.y - b.y) <= r;
const spot = (p: Pt) => `${p.x},${p.y}`;
/** Is there more at this spot now than there was? */
const more = (was: Pt[], now: Pt[]) => {
  const n = new Map<string, number>();
  for (const p of now) n.set(spot(p), (n.get(spot(p)) ?? 0) + 1);
  for (const p of was) if (n.has(spot(p))) n.set(spot(p), n.get(spot(p))! - 1);
  return (p: Pt) => (n.get(spot(p)) ?? 0) > 0;
};
const pointsOf = (p: Path): Pt[] => p.nodes ?? p.pts;

function endsOf(it: VectorItem): End[] {
  return it.paths.flatMap((p, pi): End[] => {
    const ns = pointsOf(p);
    return p.closed || ns.length < 2 ? [] : [{ id: it.id, pi, last: false, at: ns[0] }, { id: it.id, pi, last: true, at: ns[ns.length - 1] }];
  });
}

const one = (a: CurveNode, b: CurveNode, at: Pt): CurveNode => {
  const n: CurveNode = { x: at.x, y: at.y };
  if (a.in) n.in = { x: a.in.x + at.x - a.x, y: a.in.y + at.y - a.y };
  if (b.out) n.out = { x: b.out.x + at.x - b.x, y: b.out.y + at.y - b.y };
  return n;
};

/** A path without the nodes that were moved right onto the next or the previous one. */
function withoutDoubles(p: Path, isNew: (p: Pt) => boolean): Path {
  if (pointsOf(p).length < 3 || !pointsOf(p).some(isNew)) return p;
  const ns = nodesOf(p);
  for (let i = ns.length - 1; i >= 0; i--) {
    const j = (i + 1) % ns.length, a = ns[i], b = ns[j];
    if (i === j || (!p.closed && j === 0) || !near(a, b, ON_TOP) || !(isNew(a) || isNew(b))) continue;
    // a loop from a spot back to itself is a line of its own
    if (segment(ns, i) && [a.out, b.in].some((h) => h && !near(h, a, SAME))) continue;
    if (ns.length <= (p.closed ? 3 : 2)) break;
    ns[i] = one(a, b, isNew(a) ? b : a);
    ns.splice(j, 1);
  }
  return ns.length === pointsOf(p).length ? p : fromNodes(ns, p.closed);
}

/**
 * `now` with the ends joined that this change to object `id` brought together, on one layer and in one group. Ends that
 * were already there stay apart (as Break leaves them), and so do three or more at one spot: which two belong together
 * isn't clear. Null when there's nothing to join.
 */
export function joinTouching(was: Doc, now: Doc, id: string): Doc | null {
  const before = was.items.find((i) => i.id === id), edited = now.items.find((i) => i.id === id);
  if (before?.kind !== "vector" || edited?.kind !== "vector" || before.paths === edited.paths || edited.barcode) return null;
  const isNew = more(before.paths.flatMap(pointsOf), edited.paths.flatMap(pointsOf));
  const paths = edited.paths.map((p) => withoutDoubles(p, isNew));
  let home: VectorItem = { ...edited, paths };
  let changed = paths.some((p, i) => p !== edited.paths[i]);
  const group = JSON.stringify([edited.groupId, edited.innerGroups]);
  const others = new Map<string, VectorItem>(), from = new Set([id]);
  for (const i of now.items) {
    if (i.kind === "vector" && i.id !== id && !i.barcode && i.layerId === edited.layerId && pickable(i, now) && JSON.stringify([i.groupId, i.innerGroups]) === group && i.paths.some((p) => !p.closed)) others.set(i.id, i);
  }
  const ends = endsOf(home).map((e) => e.at), fresh = ends.filter(more(endsOf(before).map((e) => e.at), ends));
  for (const at of fresh) {
    const here = [...endsOf(home), ...[...others.values()].flatMap(endsOf)].filter((e) => near(e.at, at, SAME));
    if (here.length !== 2) continue;
    const [a, b] = here[0].id === id ? here : [here[1], here[0]];
    const pa = home.paths[a.pi], pb = b.id === id ? home.paths[b.pi] : others.get(b.id)!.paths[b.pi];
    if (b.id === id && b.pi === a.pi) {
      // its own two ends: it closes
      const ns = nodesOf(pa);
      if (ns.length < 4 && !(ns.length === 3 && pa.nodes)) continue;
      ns[0] = one(ns[ns.length - 1], ns[0], ns[0]);
      ns.pop();
      home = { ...home, paths: home.paths.map((p, k) => (k === a.pi ? fromNodes(ns, true) : p)) };
    } else {
      const l = a.last ? nodesOf(pa) : reverseNodes(nodesOf(pa)), r = b.last ? reverseNodes(nodesOf(pb)) : nodesOf(pb);
      const row = [...l.slice(0, -1), one(l[l.length - 1], r[0], b.at), ...r.slice(1)];
      const swap = b.id === id ? b.pi : -1;
      home = { ...home, paths: home.paths.flatMap((p, k) => (k === a.pi ? [fromNodes(row, false)] : k === swap ? [] : [p])) };
      if (b.id !== id) {
        const o = others.get(b.id)!, { shape: _s, text: _t, made: _m, ...rest } = o;
        others.set(b.id, { ...rest, paths: o.paths.filter((_, k) => k !== b.pi) });
        from.add(b.id);
      }
    }
    changed = true;
  }
  if (!changed) return null;
  const { shape: _s, text: _t, made: _m, ...rest } = home;
  const joined = cameFrom(rest as VectorItem, [...from]);
  return { ...now, items: now.items.flatMap((i) => (i.id === id ? [joined] : from.has(i.id) ? (others.get(i.id)!.paths.length ? [others.get(i.id)!] : []) : [i])) };
}
