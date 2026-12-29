// A picture cropped to shapes that stay in the design: the crop follows them, whatever is done to them, until the user
// keeps it and the shapes go (PiLight#229). Pure, so it's tested without the app (scripts/test-edits.ts).
import type { Item, Path, VectorItem } from "./types";

type Cropped = Extract<Item, { kind: "image" }> & { maskBy: string[] };
export const isCropped = (it: Item | undefined): it is Cropped => it?.kind === "image" && !!it.maskBy?.length;

const kept = new WeakMap<Path[], Path[]>();
/** A shape's closed outlines, as a picture keeps them: the same ones as long as the shape is the same. */
export function closedOf(paths: Path[]): Path[] {
  let out = kept.get(paths);
  if (!out) kept.set(paths, (out = paths.filter((p) => p.closed).map((p) => ({ closed: true, pts: p.pts.map((q) => ({ x: q.x, y: q.y })) }))));
  return out;
}
const same = (a: Path[] | undefined, b: Path[]) => a?.length === b.length && a.every((p, i) => p === b[i]);
const near = (a: Path, b: Path) => a.pts.length === b.pts.length && a.pts.every((p, i) => Math.abs(p.x - b.pts[i].x) < 1e-6 && Math.abs(p.y - b.pts[i].y) < 1e-6);

/** The shapes a copied picture's crop belongs to now: those copied with it. */
function copiedWith(it: Cropped, fresh: VectorItem[]): string[] | null {
  const left = [...(it.mask ?? [])], by: string[] = [];
  for (const v of fresh) {
    const c = closedOf(v.paths);
    if (!c.length || !left.length || c.length > left.length || !c.every((p, i) => near(p, left[i]))) continue;
    left.splice(0, c.length);
    by.push(v.id);
  }
  return left.length ? null : by;
}

/** The design's objects with every crop where its shapes are now. A crop whose shapes aren't all there (deleted, welded,
 *  opened) stays as it is and goes with its picture from then on. The same list if nothing changes. */
export function followMasks(before: Item[], items: Item[]): Item[] {
  if (before === items || !items.some(isCropped)) return items;
  const now = new Map(items.map((i) => [i.id, i])), had = new Set(before.map((i) => i.id));
  let fresh: VectorItem[] | null = null, changed = false;
  const out = items.map((it) => {
    if (!isCropped(it)) return it;
    let by: string[] | null = it.maskBy;
    if (!had.has(it.id)) by = copiedWith(it, (fresh ??= items.filter((i): i is VectorItem => i.kind === "vector" && !had.has(i.id))));
    const shapes = by?.map((id) => now.get(id)).filter((s): s is VectorItem => s?.kind === "vector" && closedOf(s.paths).length > 0) ?? [];
    if (!by || shapes.length !== by.length) {
      changed = true;
      const { maskBy: _b, ...rest } = it;
      return rest as Item;
    }
    const mask = shapes.flatMap((s) => closedOf(s.paths));
    if (by === it.maskBy && same(it.mask, mask)) return it;
    changed = true;
    return { ...it, maskBy: by, mask };
  });
  return changed ? out : items;
}

/** Moving only these moves a picture without its crop's shapes, or the shapes without the picture. */
export const cropMoves = (items: Item[], ids: Iterable<string>) => {
  const moved = new Set(ids);
  return items.some((it) => isCropped(it) && it.maskBy.some((id) => moved.has(id) !== moved.has(it.id)));
};

/** The pictures whose crop follows a shape, out of what's selected: the picture itself or one of its shapes. */
export const croppedBy = (items: Item[], ids: Iterable<string>): Cropped[] => {
  const sel = new Set(ids);
  return items.filter(isCropped).filter((it) => sel.has(it.id) || it.maskBy.some((id) => sel.has(id)));
};

/** Whether a masked picture shows here (even-odd, as it's engraved). */
export function inMask(it: Extract<Item, { kind: "image" }>, p: { x: number; y: number }): boolean {
  let inside = false;
  for (const { pts } of it.mask ?? [])
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const a = pts[i], b = pts[j];
      if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    }
  return inside;
}
