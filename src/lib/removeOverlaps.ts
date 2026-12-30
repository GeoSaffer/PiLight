// Remove Overlapping Lines (common-line cutting): detects full AND partial collinear overlaps
// between segments on the same Cut/Line layer (including touching parts, Grid Array with Gap=0,
// nested architectural walls of different lengths, and self-overlapping paths) and trims the
// duplicate sub-segments so every shared wall is cut exactly once.
//
// Key properties:
// - Evaluates perpendicular distance at the ACTUAL overlap endpoints (so a short wall on top of
//   a long slightly-tilted CAD wall is still caught accurately).
// - Preserves each vector object individually (never collapses separate pieces into one object).
// - Protects Fill layers (only Cut/Line layers are modified so Fill contours stay closed).
// - Re-chains remaining sub-segments cleanly into continuous open polylines (including wrap-around
//   across vertex 0 of an originally closed path).
import { t as tr } from "../lib/i18n";
import { pickable } from "./store";
import { isIn } from "./groups";
import type { Doc, Item, Path, Pt, VectorItem } from "./types";

const MAX_SIN_ANGLE = 0.02; // ~1.15° — tolerates minor CAD export tilt while rejecting crossing lines
const MIN_SEG = 1e-3; // mm — ignore microscopic stubs

export interface OverlapReport {
  segmentsRemoved: number;
  overlapMm: number;
  itemsChanged: number;
  itemsRemoved: number;
}

interface IndexedSeg {
  a: Pt;
  b: Pt;
  ux: number;
  uy: number;
  len: number;
}

class SegGrid {
  private cell: number;
  private buckets = new Map<string, number[]>();
  private segs: IndexedSeg[] = [];

  constructor(cell: number) {
    this.cell = Math.max(1, cell);
  }

  private cellRange(a: Pt, b: Pt, pad: number): [number, number, number, number] {
    const c = this.cell;
    return [
      Math.floor((Math.min(a.x, b.x) - pad) / c),
      Math.floor((Math.max(a.x, b.x) + pad) / c),
      Math.floor((Math.min(a.y, b.y) - pad) / c),
      Math.floor((Math.max(a.y, b.y) + pad) / c),
    ];
  }

  add(a: Pt, b: Pt) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < MIN_SEG) return;
    const idx = this.segs.length;
    this.segs.push({ a, b, ux: dx / len, uy: dy / len, len });
    const [x0, x1, y0, y1] = this.cellRange(a, b, 0);
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        const key = `${x},${y}`;
        let list = this.buckets.get(key);
        if (!list) {
          list = [];
          this.buckets.set(key, list);
        }
        list.push(idx);
      }
    }
  }

  /** Return sorted `[lo, hi]` arc-length intervals (in mm along `a→b`) covered by earlier segments. */
  coveredIntervals(a: Pt, b: Pt, tol: number): [number, number][] {
    const dx = b.x - a.x, dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < MIN_SEG) return [];
    const ux = dx / len, uy = dy / len;
    const seen = new Set<number>();
    const raw: [number, number][] = [];
    const [x0, x1, y0, y1] = this.cellRange(a, b, tol);
    const minOverlap = Math.max(MIN_SEG, Math.min(tol * 0.5, 0.02));

    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        const list = this.buckets.get(`${x},${y}`);
        if (!list) continue;
        for (let k = 0; k < list.length; k++) {
          const idx = list[k];
          if (seen.has(idx)) continue;
          seen.add(idx);
          const s = this.segs[idx];
          // Must be nearly parallel (in either direction)
          if (Math.abs(ux * s.uy - uy * s.ux) > MAX_SIN_ANGLE) continue;
          // Project earlier segment's endpoints onto a→b's axis
          const t0 = (s.a.x - a.x) * ux + (s.a.y - a.y) * uy;
          const t1 = (s.b.x - a.x) * ux + (s.b.y - a.y) * uy;
          const lo = Math.max(0, Math.min(t0, t1));
          const hi = Math.min(len, Math.max(t0, t1));
          if (hi - lo <= minOverlap) continue;
          // Check perpendicular distance at BOTH actual overlap endpoints (not far-away line ends!)
          const loX = a.x + ux * lo, loY = a.y + uy * lo;
          const hiX = a.x + ux * hi, hiY = a.y + uy * hi;
          const dLo = Math.abs((loX - s.a.x) * s.uy - (loY - s.a.y) * s.ux);
          const dHi = Math.abs((hiX - s.a.x) * s.uy - (hiY - s.a.y) * s.ux);
          if (dLo <= tol && dHi <= tol) {
            raw.push([lo, hi]);
          }
        }
      }
    }

    if (raw.length <= 1) return raw;
    raw.sort((p, q) => p[0] - q[0]);
    const merged: [number, number][] = [raw[0]];
    for (let i = 1; i < raw.length; i++) {
      const last = merged[merged.length - 1];
      if (raw[i][0] <= last[1] + MIN_SEG) {
        if (raw[i][1] > last[1]) last[1] = raw[i][1];
      } else {
        merged.push(raw[i]);
      }
    }
    return merged;
  }
}

/** Merge consecutive surviving runs whose endpoints meet (including wrap-around on closed paths). */
function chainRuns(runs: Pt[][], eps = 1e-3): Path[] {
  const clean = runs.filter((r) => r.length >= 2);
  if (!clean.length) return [];
  // First merge adjacent runs
  const merged: Pt[][] = [clean[0].slice()];
  for (let i = 1; i < clean.length; i++) {
    const prev = merged[merged.length - 1];
    const next = clean[i];
    const tail = prev[prev.length - 1];
    if (Math.hypot(tail.x - next[0].x, tail.y - next[0].y) <= eps) {
      prev.push(...next.slice(1));
    } else {
      merged.push(next.slice());
    }
  }
  // Wrap-around join: if a closed path had a middle edge removed, its last run ends where its first run starts!
  if (merged.length >= 2) {
    const first = merged[0];
    const last = merged[merged.length - 1];
    const lastEnd = last[last.length - 1];
    if (Math.hypot(lastEnd.x - first[0].x, lastEnd.y - first[0].y) <= eps) {
      merged[0] = [...last, ...first.slice(1)];
      merged.pop();
    }
  }
  return merged.map((pts) => ({ pts, closed: false }));
}

/**
 * Remove overlapping collinear line segments on the same Cut/Line layer.
 * Operates on `selection` if non-empty, otherwise on all pickable Cut/Line vectors in the doc.
 */
export function removeOverlappingInDoc(
  doc: Doc,
  selection: string[],
  tolerance = 0.05,
  inGroup: string | null = null,
  /** shapes a parameter holds: they keep their line, the one beside them gives way */
  held: Set<string> = new Set(),
): { doc: Doc; selection: string[]; report: OverlapReport } | { error: string } {
  const tol = Math.max(1e-4, tolerance);
  const selSet = new Set(selection);
  const candidates = doc.items.filter((i): i is VectorItem => {
    if (i.kind !== "vector" || i.barcode) return false;
    if (selSet.size) return selSet.has(i.id);
    return pickable(i, doc) && !held.has(i.id) && (!inGroup || isIn(i, inGroup));
  });
  if (!candidates.length) {
    return { error: tr("Select vector shapes on a Cut or Line layer first.") };
  }

  const layerMode = new Map(doc.layers.map((l) => [l.id, l.mode] as const));
  const lineVectors = candidates.filter((v) => layerMode.get(v.layerId) === "line");
  if (!lineVectors.length) {
    return { error: tr("Remove Overlapping Lines only applies to Cut or Line layers (Fill shapes must stay closed).") };
  }

  // Group vectors by layer so cuts on one layer never remove markings/scores on another layer
  const byLayer = new Map<string, VectorItem[]>();
  for (const v of lineVectors) {
    let list = byLayer.get(v.layerId);
    if (!list) {
      list = [];
      byLayer.set(v.layerId, list);
    }
    list.push(v);
  }

  const report: OverlapReport = { segmentsRemoved: 0, overlapMm: 0, itemsChanged: 0, itemsRemoved: 0 };
  const replacements = new Map<string, VectorItem | null>();

  for (const all of byLayer.values()) {
    const items = held.size ? [...all.filter((i) => held.has(i.id)), ...all.filter((i) => !held.has(i.id))] : all;
    // Choose adaptive grid cell size from this layer's span
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const it of items) {
      for (const p of it.paths) {
        for (const q of p.pts) {
          if (q.x < minX) minX = q.x;
          if (q.x > maxX) maxX = q.x;
          if (q.y < minY) minY = q.y;
          if (q.y > maxY) maxY = q.y;
        }
      }
    }
    const span = Math.max(maxX - minX, maxY - minY, 1);
    const grid = new SegGrid(Math.min(25, Math.max(2, span / 64)));

    for (const it of items) {
      let itemTrimmed = false;
      const nextPaths: Path[] = [];

      for (const path of it.paths) {
        const pts = path.pts;
        const n = pts.length;
        const segCount = path.closed ? n : n - 1;
        if (segCount < 1) continue;

        let pathTrimmed = false;
        const runs: Pt[][] = [];
        let cur: Pt[] = [];

        for (let i = 0; i < segCount; i++) {
          const a = pts[i];
          const b = pts[(i + 1) % n];
          const len = Math.hypot(b.x - a.x, b.y - a.y);
          if (len < MIN_SEG) { if (cur.length) cur.push(b); continue; }

          const cov = grid.coveredIntervals(a, b, tol);
          const free: [number, number][] = [];
          let pos = 0;
          for (const [lo, hi] of cov) {
            if (lo > pos + MIN_SEG) free.push([pos, lo]);
            if (hi > pos) pos = hi;
          }
          if (len - pos > MIN_SEG) free.push([pos, len]);

          const freeLen = free.reduce((s, [lo, hi]) => s + (hi - lo), 0);
          const coveredLen = len - freeLen;
          if (coveredLen > MIN_SEG) {
            pathTrimmed = true;
            report.segmentsRemoved += cov.length;
            report.overlapMm += coveredLen;
          }

          const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
          const ptAt = (d: number): Pt => ({ x: a.x + ux * d, y: a.y + uy * d });

          for (let k = 0; k < free.length; k++) {
            const [lo, hi] = free[k];
            // a stub left over beside an overlap; a short piece of a curve that nothing covers stays
            if (cov.length && hi - lo <= Math.max(MIN_SEG, tol * 0.5)) continue;
            const sPt = lo <= 1e-9 ? a : ptAt(lo);
            const ePt = hi >= len - 1e-9 ? b : ptAt(hi);
            // Index ONLY surviving free sub-segments (including immediately for self-overlap detection!)
            grid.add(sPt, ePt);

            const tail = cur[cur.length - 1];
            if (tail && Math.hypot(tail.x - sPt.x, tail.y - sPt.y) <= 1e-3) {
              cur.push(ePt);
            } else {
              if (cur.length >= 2) runs.push(cur);
              cur = [sPt, ePt];
            }
            if (hi < len - 1e-9) {
              if (cur.length >= 2) runs.push(cur);
              cur = [];
            }
          }
          if (!free.length && cur.length >= 2) {
            runs.push(cur);
            cur = [];
          }
        }
        if (cur.length >= 2) runs.push(cur);

        if (!pathTrimmed) {
          nextPaths.push(path);
        } else {
          itemTrimmed = true;
          nextPaths.push(...chainRuns(runs));
        }
      }

      if (itemTrimmed) {
        if (!nextPaths.length) {
          replacements.set(it.id, null);
          report.itemsRemoved++;
        } else {
          const { shape: _s, text: _t, barcode: _b, made: _m, ...rest } = it;
          replacements.set(it.id, { ...rest, paths: nextPaths });
          report.itemsChanged++;
        }
      }
    }
  }

  if (!replacements.size) {
    return { doc, selection, report };
  }

  const nextItems: Item[] = [];
  for (const it of doc.items) {
    if (!replacements.has(it.id)) {
      nextItems.push(it);
    } else {
      const rep = replacements.get(it.id);
      if (rep) nextItems.push(rep);
    }
  }
  const alive = new Set(nextItems.map((i) => i.id));
  return {
    doc: { ...doc, items: nextItems },
    selection: selection.filter((id) => alive.has(id)),
    report,
  };
}
