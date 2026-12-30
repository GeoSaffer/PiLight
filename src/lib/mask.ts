// A picture cropped to shapes that stay in the design: the crop follows them, whatever is done to them, until the user
// applies it (PiLight#229). Only designs from PiLight 1.4 have those: Mask Image cuts the picture itself now. Pure, so it's tested without the app (scripts/test-edits.ts).
import { imageCorners } from "./geom";
import type { ImageItem, Item, Path, VectorItem } from "./types";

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

/** The part of a picture (its pixels, `wide` × `high` of them) that its crop needs, in whole pixels, and where that part
 *  lies as a picture of its own. Null if that's all of it, or nothing. */
export function neededPart(it: ImageItem, wide: number, high: number): { x: number; y: number; w: number; h: number; place: Pick<ImageItem, "x" | "y" | "w" | "h"> } | null {
  const pts = (it.mask ?? []).filter((p) => p.closed && p.pts.length >= 3).flatMap((p) => p.pts);
  const [a, b, , d] = imageCorners(it), ux = b.x - a.x, uy = b.y - a.y, vx = d.x - a.x, vy = d.y - a.y, k = ux * vy - uy * vx;
  if (!pts.length || !k || !(wide > 0 && high > 0)) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const q of pts) {
    const x = (((q.x - a.x) * vy - (q.y - a.y) * vx) / k) * wide, y = ((ux * (q.y - a.y) - uy * (q.x - a.x)) / k) * high;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  // a hair over a pixel's edge doesn't take the next one in
  x0 = Math.max(0, Math.floor(x0 + 1e-3)); y0 = Math.max(0, Math.floor(y0 + 1e-3));
  x1 = Math.min(wide, Math.ceil(x1 - 1e-3)); y1 = Math.min(high, Math.ceil(y1 - 1e-3));
  const w = x1 - x0, h = y1 - y0;
  if (!(w > 0 && h > 0) || (w === wide && h === high)) return null;
  // it's turned, mirrored and leaned round its own middle, so only that has to be right
  const m = (x0 + w / 2) / wide, n = (y0 + h / 2) / high, W = (it.w * w) / wide, H = (it.h * h) / high;
  return { x: x0, y: y0, w, h, place: { x: a.x + m * ux + n * vx - W / 2, y: a.y + m * uy + n * vy - H / 2, w: W, h: H } };
}

/** What a picture cut down to `part` (of its `wide` × `high` pixels) came from. Cut again, it's still the first one. */
export function wholeOf(it: ImageItem, part: { x: number; y: number; w: number; h: number }, wide: number, high: number): NonNullable<ImageItem["whole"]> {
  const o = it.whole ?? { imageId: it.imageId, x: 0, y: 0, w: 1, h: 1, ...(it.made ? { made: it.made } : {}) };
  return { ...o, x: o.x + (o.w * part.x) / wide, y: o.y + (o.h * part.y) / high, w: (o.w * part.w) / wide, h: (o.h * part.h) / high };
}

/** The picture without its crop: the whole one again if it was cut down (and `has` its file), with what it shows now
 *  staying exactly where it is. */
export function unmasked(it: ImageItem, has: (imageId: string) => boolean): ImageItem {
  const { mask: _m, maskBy: _b, whole, ...rest } = it;
  if (!whole || !(whole.w > 0 && whole.h > 0) || !has(whole.imageId)) return whole ? { ...rest, whole } : rest;
  const { made: _, ...own } = rest, [a, b, , d] = imageCorners(it), w = it.w / whole.w, h = it.h / whole.h;
  // the whole one's middle, counted in this one's widths and heights from its corner
  const m = (0.5 - whole.x) / whole.w, n = (0.5 - whole.y) / whole.h;
  const cx = a.x + m * (b.x - a.x) + n * (d.x - a.x), cy = a.y + m * (b.y - a.y) + n * (d.y - a.y);
  return { ...own, imageId: whole.imageId, x: cx - w / 2, y: cy - h / 2, w, h, ...(whole.made ? { made: whole.made } : {}) };
}
