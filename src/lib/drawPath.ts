// Outlines ready to draw. An object with a lot of detail (a traced picture: a thousand outlines, a hundred thousand
// points) took a quarter of a second to trace, three times for every step of a drag (PiLight#165). So its outline is made
// once, in mm, and drawn again at any zoom; a moved object uses the outline of where it came from, shifted.
import type { BBox, Path } from "./types";

/** The outline of `paths`, to draw shifted by dx, dy (mm). */
export interface Drawn { path: Path2D; dx: number; dy: number }

/** Cached rasterized image of a heavy vector object (e.g. a multi-line paragraph or detailed trace), in mm. */
export interface DrawnBitmap {
  canvas: HTMLCanvasElement;
  /** top-left of the bitmap in design mm (already including `dx`/`dy` from `movedFrom`) */
  x: number;
  y: number;
  /** size of the bitmap in design mm */
  w: number;
  h: number;
}

export interface BitmapStyle {
  scale: number;
  dpr: number;
  color: string;
  fill: boolean;
  dashed: boolean;
  selected: boolean;
  accent: string;
  baseAlpha: number;
  selAlpha: number;
  /** During active drag/pan, allow clamping large zoomed bitmaps so dragging stays smooth. */
  allowClamped: boolean;
}

/** Above this many points, rasterize once per zoom/style so hovering, panning and dragging don't re-stroke/re-fill
 *  tens of thousands of segments on CPU every frame (especially WebKitGTK/Cairo on Linux). */
const HEAVY_POINTS = 1200;
const MAX_CACHE_PX = 2048;

const made = new WeakMap<Path[], Path2D>();
const madeFill = new WeakMap<Path[], Path2D | null>();

/** How solid the color wash of a Fill layer's shapes is (the theme's "fillOpacity"; the old fixed value was 0x55 / 255). */
export const DEFAULT_FILL_OPACITY = 0.33;
let fillOpacity = DEFAULT_FILL_OPACITY;
let fillHidden = false;
export function setFillOpacity(a: number | undefined) {
  fillOpacity = typeof a === "number" && Number.isFinite(a) ? Math.min(1, Math.max(0, a)) : DEFAULT_FILL_OPACITY;
}
export const getFillOpacity = () => fillOpacity;
export function setFillHidden(hidden: boolean) {
  fillHidden = hidden;
}
export const isFillHidden = () => fillHidden;
/** Effective opacity in use: 0 while View ▸ Show/Hide Fill Color hides fills, otherwise the theme's fillOpacity. */
export const effectiveFillOpacity = () => (fillHidden ? 0 : fillOpacity);
/** `color` (#rrggbb) with the effective fill opacity. */
export function fillCss(color: string): string {
  const a = effectiveFillOpacity();
  if (a <= 0) return "transparent";
  if (!/^#[0-9a-f]{6}$/i.test(color)) return color;
  return color + Math.round(a * 255).toString(16).padStart(2, "0");
}

/** Whether any outline of `paths` is closed: an object whose nodes were all unjoined isn't filled (or engraved) as a shape. */
export const hasClosed = (paths: Path[]): boolean => paths.some((p) => p.closed);

/** The closed outlines of `paths` only, to fill: an open outline (a line, or a shape whose ends were unjoined) has no inside. */
export function drawnFill(paths: Path[]): Drawn | null {
  const { base, dx, dy } = baseOf(paths);
  const path = fillPathOf(base);
  return path ? { path, dx, dy } : null;
}
function fillPathOf(base: Path[]): Path2D | null {
  let f = madeFill.get(base);
  if (f !== undefined) return f;
  if (base.every((p) => p.closed)) {
    let all = made.get(base);
    if (!all) made.set(base, (all = build(base)));
    f = all;
  } else f = base.some((p) => p.closed) ? build(base.filter((p) => p.closed)) : null;
  madeFill.set(base, f);
  return f;
}
const came = new WeakMap<Path[], { base: Path[]; dx: number; dy: number }>();
const counts = new WeakMap<Path[], number>();
const rawBoxes = new WeakMap<Path[], BBox | null>();
type BitmapEntry = { key: string; style: string; canvas: HTMLCanvasElement; pad: number; k: number; box: BBox };
const bitmapsFilled = new WeakMap<Path[], BitmapEntry>();
const bitmapsFilledSel = new WeakMap<Path[], BitmapEntry>();
const bitmapsOutline = new WeakMap<Path[], BitmapEntry>();
const bitmapsOutlineSel = new WeakMap<Path[], BitmapEntry>();

/** Total vertex count of `paths`, cached on its base array. */
export function pointCount(paths: Path[]): number {
  const { base } = baseOf(paths);
  let n = counts.get(base);
  if (n == null) {
    n = 0;
    for (const p of base) n += p.pts.length;
    counts.set(base, n);
  }
  return n;
}

function baseBoxOf(base: Path[]): BBox | null {
  let b = rawBoxes.get(base);
  if (b !== undefined) return b;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of base) {
    for (const q of p.pts) {
      if (q.x < minX) minX = q.x;
      if (q.y < minY) minY = q.y;
      if (q.x > maxX) maxX = q.x;
      if (q.y > maxY) maxY = q.y;
    }
  }
  b = isFinite(minX) ? { minX, minY, maxX, maxY } : null;
  rawBoxes.set(base, b);
  return b;
}

/** `now` is `was`, moved by dx, dy. */
export function movedFrom(now: Path[], was: Path[], dx: number, dy: number) {
  if (now === was) return;
  const b = came.get(was);
  came.set(now, b ? { base: b.base, dx: b.dx + dx, dy: b.dy + dy } : { base: was, dx, dy });
}

/** Where `paths` came from, and how far it was moved; itself if it wasn't. */
export const baseOf = (paths: Path[]): { base: Path[]; dx: number; dy: number } => came.get(paths) ?? { base: paths, dx: 0, dy: 0 };

export function drawnPath(paths: Path[]): Drawn {
  const { base, dx, dy } = baseOf(paths);
  let path = made.get(base);
  if (!path) made.set(base, (path = build(base)));
  return { path, dx, dy };
}

/** Rasterize a heavy vector object (fill, optional selection glow, and outline) once into an offscreen canvas so
 *  subsequent frames only blit a bitmap. Returns null for light objects or when zoomed past the cache limit while idle. */
export function drawnBitmap(paths: Path[], st: BitmapStyle): DrawnBitmap | null {
  if (typeof document === "undefined" || pointCount(paths) < HEAVY_POINTS) return null;
  const { base, dx, dy } = baseOf(paths);
  const box = baseBoxOf(base);
  if (!box) return null;
  const bw = box.maxX - box.minX, bh = box.maxY - box.minY;
  if (!(bw > 0 || bh > 0)) return null;
  const pxScale = st.dpr * st.scale;
  const pad = Math.ceil(6 * st.dpr);
  const maxSpan = MAX_CACHE_PX - 2 * pad;
  const rawW = bw * pxScale, rawH = bh * pxScale;
  if (!st.allowClamped && (rawW > maxSpan || rawH > maxSpan)) return null;
  const k = Math.min(pxScale, maxSpan / Math.max(bw, bh, 1e-6));
  if (!(k > 0)) return null;
  const cw = Math.max(1, Math.ceil(bw * k + 2 * pad));
  const ch = Math.max(1, Math.ceil(bh * k + 2 * pad));
  const effFill = st.fill ? effectiveFillOpacity() : 0;
  const plainStyle = `${st.dpr}|${st.color}|${effFill.toFixed(3)}|${st.dashed ? 1 : 0}|${st.baseAlpha.toFixed(2)}`;
  const selStyle = `${plainStyle}|${st.accent}|${st.selAlpha.toFixed(2)}`;
  const kTag = Math.round(k * 100);
  const plainKey = `${kTag}|${plainStyle}`;
  const selKey = `${kTag}|${selStyle}`;
  const plainCache = st.fill ? bitmapsFilled : bitmapsOutline;
  const selCache = st.fill ? bitmapsFilledSel : bitmapsOutlineSel;
  const wrap = (e: BitmapEntry): DrawnBitmap => {
    const mmPerPx = 1 / e.k;
    return {
      canvas: e.canvas,
      x: e.box.minX + dx - e.pad * mmPerPx,
      y: e.box.minY + dy - e.pad * mmPerPx,
      w: e.canvas.width * mmPerPx,
      h: e.canvas.height * mmPerPx,
    };
  };
  const nearScale = (e: BitmapEntry) => e.k >= k * 0.5 && e.k <= k * 2;
  if (st.allowClamped) {
    if (st.selected) {
      const se = selCache.get(base);
      if (se && se.style === selStyle && (se.key === selKey || nearScale(se))) return wrap(se);
    }
    // During active drag/pan, reuse an already-cached unselected bitmap instead of stalling frame 0
    // to rasterize the expensive rounded selection glow across tens of thousands of vertices.
    const pe = plainCache.get(base);
    if (pe && pe.style === plainStyle && (pe.key === plainKey || nearScale(pe))) return wrap(pe);
  }
  const drawSel = st.selected && !st.allowClamped;
  const cache = drawSel ? selCache : plainCache;
  const style = drawSel ? selStyle : plainStyle;
  const key = drawSel ? selKey : plainKey;
  let entry = cache.get(base);
  if (!entry || entry.key !== key) {
    const canvas = entry?.canvas ?? document.createElement("canvas");
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    const octx = canvas.getContext("2d");
    if (!octx) return null;
    octx.setTransform(1, 0, 0, 1, 0, 0);
    octx.clearRect(0, 0, cw, ch);
    let path = made.get(base);
    if (!path) made.set(base, (path = build(base)));
    octx.setTransform(k, 0, 0, k, pad - box.minX * k, pad - box.minY * k);
    const lineScale = k / st.dpr;
    if (effFill > 0) {
      octx.globalAlpha = st.baseAlpha;
      const fp = fillPathOf(base);
      if (fp) {
        octx.fillStyle = fillCss(st.color);
        octx.fill(fp, "evenodd");
      }
    }
    if (drawSel) {
      octx.globalAlpha = 0.4;
      octx.lineJoin = "round";
      octx.strokeStyle = st.accent;
      octx.lineWidth = 5 / lineScale;
      octx.stroke(path);
      octx.lineJoin = "miter";
    }
    octx.globalAlpha = drawSel ? st.selAlpha : st.baseAlpha;
    octx.strokeStyle = st.color;
    octx.lineWidth = 1.25 / lineScale;
    if (st.dashed) octx.setLineDash([5 / lineScale, 4 / lineScale]);
    octx.stroke(path);
    entry = { key, style, canvas, pad, k, box };
    cache.set(base, entry);
  }
  return wrap(entry);
}

function one(p: Path): Path2D {
  const out = new Path2D();
  p.pts.forEach((q, i) => (i ? out.lineTo(q.x, q.y) : out.moveTo(q.x, q.y)));
  if (p.closed) out.closePath();
  return out;
}

/** Each outline on its own first: closing one in a path that holds many takes Chrome and Edge longer the more it holds. */
function build(paths: Path[]): Path2D {
  if (paths.length === 1) return one(paths[0]);
  const all = new Path2D();
  for (const p of paths) all.addPath(one(p));
  return all;
}

/** Which objects are filled together, by id (an object that touches no other isn't in it). A layer's shapes engrave as one, so a
 *  letter's hole that is an object of its own stays empty: filled one by one, the hole came out darker than the letter
 *  (a LightBurn file of the user's, 2026-12-24). Boxes that only come near each other may land in one group; it looks the same. */
export function fillsTogether<T extends { id: string; layerId: string; paths: Path[] }>(items: T[], box: (it: T) => BBox): Map<string, T[]> {
  const out = new Map<string, T[]>();
  const layers = new Map<string, { it: T; b: BBox; n: number }[]>();
  items.forEach((it, n) => {
    // an open line isn't filled when it engraves: it mustn't turn what it crosses inside out
    if (!it.paths.length || it.paths.some((p) => !p.closed)) return;
    const l = layers.get(it.layerId);
    const x = { it, b: box(it), n };
    if (l) l.push(x); else layers.set(it.layerId, [x]);
  });
  for (const list of layers.values()) {
    if (list.length < 2) continue;
    // from left to right, joining what meets
    list.sort((a, b) => a.b.minX - b.b.minX);
    let open: { b: BBox; of: typeof list }[] = [];
    const done: typeof open = [];
    for (const x of list) {
      const g = { b: { ...x.b }, of: [x] };
      let rest: typeof open = [];
      for (let i = 0; i < open.length; i++) {
        const o = open[i];
        if (o.b.maxX < g.b.minX) done.push(o);
        else if (o.b.minY <= g.b.maxY && o.b.maxY >= g.b.minY) {
          // the bigger list takes the smaller in
          const [big, small] = o.of.length > g.of.length ? [o.of, g.of] : [g.of, o.of];
          for (const y of small) big.push(y);
          g.of = big;
          g.b = { minX: Math.min(g.b.minX, o.b.minX), minY: Math.min(g.b.minY, o.b.minY), maxX: Math.max(g.b.maxX, o.b.maxX), maxY: Math.max(g.b.maxY, o.b.maxY) };
          // it grew: it may meet one it didn't before
          open.push(...rest);
          rest = [];
        } else rest.push(o);
      }
      rest.push(g);
      open = rest;
    }
    for (const g of [...done, ...open]) {
      if (g.of.length < 2) continue;
      const of = g.of.sort((a, b) => a.n - b.n).map((y) => y.it);
      for (const it of of) out.set(it.id, of);
    }
  }
  return out;
}

const joined = new WeakMap<Path2D, { parts: Drawn[]; path: Path2D }>();

/** Several objects' outlines as one path, kept while they move together. */
export function drawnTogether(all: Path[][]): Drawn {
  const parts = all.map(drawnPath);
  const { path: key, dx, dy } = parts[0];
  const old = joined.get(key);
  const same = old && old.parts.length === parts.length && parts.every((p, i) => {
    const o = old.parts[i];
    return o.path === p.path && Math.abs(o.dx - old.parts[0].dx - p.dx + dx) < 1e-6 && Math.abs(o.dy - old.parts[0].dy - p.dy + dy) < 1e-6;
  });
  if (same) return { path: old.path, dx, dy };
  const path = new Path2D();
  for (const p of parts) path.addPath(p.path, new DOMMatrix([1, 0, 0, 1, p.dx - dx, p.dy - dy]));
  joined.set(key, { parts, path });
  return { path, dx, dy };
}
