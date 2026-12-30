// Holding tabs placed by hand (PiLight#166). A shape keeps the points itself (`VectorItem.tabs`), so they move, turn and
// scale with it, and the engine leaves a gap where its cut comes nearest to each (crates/core: VectorItemFile, tabs_at).
// A shape without any has its layer's automatic ones; the first change made to those by hand makes them its own.
import type { Doc, Layer, Path, Pt, SubLayer, VectorItem } from "./types";
import { patchSub, subKey } from "./subLayers";

type LineLayer = Layer | SubLayer;

/** The layer that cuts a shape along its lines: its own, or that one's first Line sub-layer. */
export function tabLayer(doc: Doc, it: VectorItem): { key: string; layer: LineLayer } | null {
  const l = doc.layers.find((x) => x.id === it.layerId);
  if (!l) return null;
  if (l.mode === "line") return { key: l.id, layer: l };
  const s = l.subs?.find((x) => x.mode === "line");
  return s ? { key: subKey(l.id, s.id), layer: s } : null;
}

/** The nearest point to `p` on an outline (closed loop or open line): how far along, how far off, and where. */
export function along(pts: Pt[], p: Pt, closed = true): { s: number; d: number; at: Pt } {
  let best = { s: 0, d: Infinity, at: pts[0] }, walked = 0;
  const segs = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < segs; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length], dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
    const k = len > 0 ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (len * len))) : 0;
    const at = { x: a.x + dx * k, y: a.y + dy * k }, d = Math.hypot(at.x - p.x, at.y - p.y);
    if (d < best.d) best = { s: walked + k * len, d, at };
    walked += len;
  }
  return best;
}

const lengthOf = (pts: Pt[], closed = true) => {
  const segs = closed ? pts.length : pts.length - 1;
  let sum = 0;
  for (let i = 0; i < segs; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    sum += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return sum;
};

/** A stretch of an outline (closed or open), `size` mm long round `s` mm along it. */
export function stretch(pts: Pt[], s: number, size: number, closed = true): Pt[] {
  const len = lengthOf(pts, closed);
  if (!(len > 0)) return [];
  const from = closed ? (((s - size / 2) % len) + len) % len : Math.max(0, Math.min(len, s - size / 2));
  const to = closed ? from + Math.min(size, len) : Math.max(from, Math.min(len, s + size / 2));
  const out: Pt[] = [];
  let walked = 0;
  const maxSegs = closed ? pts.length * 2 : pts.length - 1;
  for (let i = 0; i < maxSegs && walked <= to + 1e-12; i++) {
    const a = pts[i % pts.length], b = pts[(i + 1) % pts.length], d = Math.hypot(b.x - a.x, b.y - a.y);
    const at = (w: number): Pt => { const k = d > 0 ? Math.min(1, Math.max(0, (w - walked) / d)) : 0; return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k }; };
    if (walked + d >= from - 1e-12) {
      if (!out.length) out.push(at(Math.max(from, walked)));
      out.push(at(Math.min(to, walked + d)));
    }
    walked += d;
  }
  return out;
}

const closed = (it: VectorItem): Path[] => it.paths.filter((p) => p.closed && p.pts.length > 1);
const cuttable = (it: VectorItem): Path[] => it.paths.filter((p) => p.pts.length > 1);

/** The nearest point on any of a shape's cuttable outlines (closed or open). */
export function onOutline(it: VectorItem, p: Pt): { path: Path; s: number; d: number; at: Pt } | null {
  let best: { path: Path; s: number; d: number; at: Pt } | null = null;
  for (const path of cuttable(it)) {
    const n = along(path.pts, p, path.closed);
    if (!best || n.d < best.d) best = { path, ...n };
  }
  return best;
}

type Box = [number, number, number, number];
const boxOf = (pts: Pt[]): Box => pts.reduce<Box>((b, p) => [Math.min(b[0], p.x), Math.min(b[1], p.y), Math.max(b[2], p.x), Math.max(b[3], p.y)], [Infinity, Infinity, -Infinity, -Infinity]);
const area = (b: Box) => (b[2] - b[0]) * (b[3] - b[1]);
const holds = (a: Box, b: Box) => a[0] <= b[0] && a[1] <= b[1] && a[2] >= b[2] && a[3] >= b[3] && area(a) > area(b);

/** the boxes of a layer's closed outlines, kept while the design's objects stay the same */
const boxes = new WeakMap<Doc["items"], Map<string, Box[]>>();
function outlinesOn(doc: Doc, layerId: string): Box[] {
  let m = boxes.get(doc.items);
  if (!m) boxes.set(doc.items, (m = new Map()));
  let b = m.get(layerId);
  if (!b) m.set(layerId, (b = doc.items.flatMap((i) => (i.kind === "vector" && i.layerId === layerId ? closed(i).map((p) => boxOf(p.pts)) : []))));
  return b;
}

/** Where the layer puts tabs on a shape by itself, as the engine does (plan.rs `tab_runs` / `tab_runs_open`). */
export function autoTabs(doc: Doc, it: VectorItem, l: LineLayer): Pt[] {
  if (!l.tabs || l.perforate || !(l.tabCount > 0) || !(l.tabSize > 0)) return [];
  const all = l.tabsSkipInner ? outlinesOn(doc, it.layerId) : [];
  return cuttable(it).flatMap((p) => {
    const len = lengthOf(p.pts, p.closed), n = Math.round(l.tabCount);
    if (l.tabSize * n * 2 >= len) return [];
    if (p.closed && l.tabsSkipInner) { const mine = boxOf(p.pts); if (all.some((b) => holds(b, mine))) return []; }
    return Array.from({ length: n }, (_, i) => stretch(p.pts, ((i + 0.5) * len) / n, 0, p.closed)[0]).filter(Boolean);
  });
}

/** A shape's tabs as it will be cut now, and whether they're its own. */
export function tabsOf(doc: Doc, it: VectorItem): { at: Pt[]; own: boolean; size: number } {
  const l = tabLayer(doc, it)?.layer;
  if (!l || !l.tabs || l.perforate) return { at: [], own: false, size: l?.tabSize ?? 0 };
  return it.tabs ? { at: it.tabs, own: true, size: l.tabSize } : { at: autoTabs(doc, it, l), own: false, size: l.tabSize };
}

/** The design with a shape's tabs at these places. A layer without tabs gets them switched on, with no automatic ones, so
 *  its other shapes stay as they are. */
export function withTabs(doc: Doc, id: string, at: Pt[]): Doc {
  const it = doc.items.find((i) => i.id === id);
  if (it?.kind !== "vector") return doc;
  const on = tabLayer(doc, it);
  if (!on) return doc;
  const items = doc.items.map((i) => (i.id === id ? { ...it, tabs: at } : i));
  if (on.layer.tabs) return { ...doc, items };
  // (shapes that had tabs of their own while the layer's were off keep them)
  const patch = { tabs: true, tabCount: 0 };
  return { ...doc, items, layers: on.key === it.layerId ? doc.layers.map((l) => (l.id === it.layerId ? { ...l, ...patch } : l)) : patchSub(doc.layers, on.key, patch) };
}

/** How many shapes on a layer have tabs of their own; the design with those back to the layer's automatic ones. */
export const byHand = (doc: Doc, layerId: string) => doc.items.filter((i) => i.kind === "vector" && i.layerId === layerId && !!i.tabs).length;
export const automatic = (doc: Doc, layerId: string): Doc => ({
  ...doc, items: doc.items.map((i) => { if (i.kind !== "vector" || i.layerId !== layerId || !i.tabs) return i; const { tabs: _t, ...rest } = i; return rest; }),
});
