// Masking pictures (the user, 2026-12-30). Make Mask turns a shape into a mask, which is never engraved; while it lies on a
// picture the canvas shows what it leaves of it. Apply Mask cuts the picture itself, and it keeps the whole one and its masks
// for Edit Mask and Remove Mask.
//
// A picture cropped to shapes that stay in the design: the crop follows them, whatever is done to them, until the user
// applies it (PiLight#229). Only designs from PiLight 1.4 have those. Pure, so it's tested without the app (scripts/test-edits.ts).
import { imageCorners, itemBox, mapItem, translate } from "./geom";
import type { Doc, ImageItem, Item, Path, Pt, VectorItem } from "./types";

type Cropped = Extract<Item, { kind: "image" }> & { maskBy: string[] };
export const isCropped = (it: Item | undefined): it is Cropped => it?.kind === "image" && !!it.maskBy?.length;

export type Mask = VectorItem & { maskShade: number };
export const isMask = (it: Item | undefined): it is Mask => it?.kind === "vector" && typeof it.maskShade === "number";
/** 0 white … 1 black, whatever a file says */
export const shadeOf = (it: Mask) => (it.maskShade > 0 ? Math.min(1, it.maskShade) : 0);
export const canBeMask = (it: Item): it is VectorItem => it.kind === "vector" && !isMask(it) && closedOf(it.paths).length > 0;
export const notMask = ({ maskShade: _m, ...rest }: VectorItem): VectorItem => rest;

/** Which masks lie on which picture (by its id): each goes with the one it covers most of, the topmost if it's a tie.
 *  Pictures that have been cut already are left alone. `items` in the order they're drawn; `shift`: a drag that isn't in
 *  the design yet. */
export function masksOn(items: Item[], shift: (id: string) => [number, number] = () => [0, 0]): Map<string, Mask[]> {
  const out = new Map<string, Mask[]>(), masks = items.filter(isMask).filter((m) => closedOf(m.paths).length > 0);
  if (!masks.length) return out;
  const box = (it: Item) => { const b = itemBox(it), [x, y] = shift(it.id); return { x0: b.minX + x, y0: b.minY + y, x1: b.maxX + x, y1: b.maxY + y }; };
  const pics = items.filter((i) => i.kind === "image" && !i.mask?.length).map((i) => ({ id: i.id, b: box(i) }));
  for (const m of masks) {
    const a = box(m);
    let on = "", most = 0;
    for (const { id, b } of pics) {
      const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      if (w > 0 && h > 0 && w * h >= most * (1 - 1e-9)) { on = id; most = Math.max(most, w * h); }
    }
    if (on) out.set(on, [...(out.get(on) ?? []), m]);
  }
  return out;
}

/** Whether a picture that's about to be engraved has a mask on it that isn't applied. */
export function maskWaits(s: { doc: Doc; selection: string[]; selectedOnly?: boolean }): boolean {
  const layers = new Map(s.doc.layers.map((l) => [l.id, l])), runs = new Set(s.doc.items.filter((i) => layers.get(i.layerId)?.enabled && (!s.selectedOnly || s.selection.includes(i.id))).map((i) => i.id));
  return [...masksOn(s.doc.items.filter((i) => !layers.get(i.layerId)?.hidden)).keys()].some((id) => runs.has(id));
}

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
  const at = toPixels(it, wide, high);
  for (const { x, y } of pts.map(at)) {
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

/** From the design to a picture's pixels, `wide` × `high` of them. */
export function toPixels(it: ImageItem, wide: number, high: number): (p: Pt) => Pt {
  const [a, b, , d] = imageCorners(it), ux = b.x - a.x, uy = b.y - a.y, vx = d.x - a.x, vy = d.y - a.y, k = ux * vy - uy * vx || 1;
  return (q) => ({ x: (((q.x - a.x) * vy - (q.y - a.y) * vx) / k) * wide, y: ((ux * (q.y - a.y) - uy * (q.x - a.x)) / k) * high });
}

/** What a picture cut down to `part` (of its `wide` × `high` pixels) came from. Cut again, it's still the first one. */
export function wholeOf(it: ImageItem, part: { x: number; y: number; w: number; h: number }, wide: number, high: number): NonNullable<ImageItem["whole"]> {
  const o = it.whole ?? { imageId: it.imageId, x: 0, y: 0, w: 1, h: 1, ...(it.made ? { made: it.made } : {}) };
  return { ...o, x: o.x + (o.w * part.x) / wide, y: o.y + (o.h * part.y) / high, w: (o.w * part.w) / wide, h: (o.h * part.h) / high };
}

/** The picture without its crop: the whole one again if it was cut down (and `has` its file), with what it shows now
 *  staying exactly where it is. */
export function unmasked(it: ImageItem, has: (imageId: string) => boolean): ImageItem {
  const { mask: _m, maskBy: _b, cutBy: _c, whole, ...rest } = it;
  if (!whole || !(whole.w > 0 && whole.h > 0) || !has(whole.imageId)) return whole ? { ...rest, whole } : rest;
  const { made: _, ...own } = rest, [a, b, , d] = imageCorners(it), w = it.w / whole.w, h = it.h / whole.h;
  // the whole one's middle, counted in this one's widths and heights from its corner
  const m = (0.5 - whole.x) / whole.w, n = (0.5 - whole.y) / whole.h;
  const cx = a.x + m * (b.x - a.x) + n * (d.x - a.x), cy = a.y + m * (b.y - a.y) + n * (d.y - a.y);
  return { ...own, imageId: whole.imageId, x: cx - w / 2, y: cy - h / 2, w, h, ...(whole.made ? { made: whole.made } : {}) };
}

const frame = (it: ImageItem): Pt[] => { const [a, b, , d] = imageCorners(it); return [a, b, d]; };

/** The masked picture with the shapes that leave the design, after any it was masked with before. */
export const withShapes = (it: ImageItem, shapes: VectorItem[]): ImageItem => {
  const all = [...shapesOf(it), ...shapes];
  return all.length ? { ...it, cutBy: { shapes: all, at: frame(it) } } : it;
};

/** The shapes a picture was masked with, where they belong now: they go along however it was moved, turned or sized. */
export function shapesOf(it: ImageItem): VectorItem[] {
  const c = it.cutBy;
  if (!Array.isArray(c?.shapes) || !Array.isArray(c.at) || c.at.length !== 3) return [];
  const [a, b, d] = c.at, [A, B, D] = frame(it), same = (p: Pt, q: Pt) => Math.hypot(p.x - q.x, p.y - q.y) < 1e-6;
  const dx = A.x - a.x, dy = A.y - a.y, moved = (p: Pt) => ({ x: p.x + dx, y: p.y + dy });
  // only moved: it stays what it is (a rectangle, a text)
  if (same(moved(b), B) && same(moved(d), D)) return Math.hypot(dx, dy) < 1e-6 ? c.shapes : c.shapes.map((s) => translate(s, dx, dy) as VectorItem);
  const ux = b.x - a.x, uy = b.y - a.y, vx = d.x - a.x, vy = d.y - a.y, k = ux * vy - uy * vx;
  if (!k) return c.shapes;
  const f = (p: Pt) => {
    const x = p.x - a.x, y = p.y - a.y, m = (x * vy - y * vx) / k, n = (ux * y - uy * x) / k;
    return { x: A.x + m * (B.x - A.x) + n * (D.x - A.x), y: A.y + m * (B.y - A.y) + n * (D.y - A.y) };
  };
  return c.shapes.map((s) => mapItem(s, f) as VectorItem);
}
