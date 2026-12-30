// Tools ▸ Select by Size: pick every object whose size is at least (≥) or at most (≤) a size, typed or taken from the
// object that is selected.
import { itemBox, unionBox } from "./geom";
import type { Item } from "./types";

export type SizeOp = "ge" | "le";
/** Which sides must satisfy it: both width and height, either one, or just one of them. */
export type SizeBy = "both" | "either" | "width" | "height";

export interface SizeQuery {
  op: SizeOp;
  by: SizeBy;
  /** mm */
  w: number;
  /** mm */
  h: number;
}

const EPS = 1e-3;

/** Whether a box of `w` × `h` mm passes the query. */
export function passesSize(w: number, h: number, q: SizeQuery): boolean {
  const ok = (v: number, ref: number) => (q.op === "ge" ? v >= ref - EPS : v <= ref + EPS);
  const a = ok(w, q.w), b = ok(h, q.h);
  switch (q.by) {
    case "width": return a;
    case "height": return b;
    case "either": return a || b;
    default: return a && b;
  }
}

/** The objects (each a list of items: a group is one object) that pass; a flat list of their item ids. */
export function selectBySize(objects: Item[][], q: SizeQuery): { ids: string[]; objects: number } {
  const ids: string[] = [];
  let n = 0;
  for (const obj of objects) {
    const b = unionBox(obj);
    if (!b) continue;
    if (!passesSize(b.maxX - b.minX, b.maxY - b.minY, q)) continue;
    n++;
    for (const it of obj) ids.push(it.id);
  }
  return { ids, objects: n };
}

/** Width and height of one item, mm. */
export const sizeOfItem = (it: Item): [number, number] => {
  const b = itemBox(it);
  return [b.maxX - b.minX, b.maxY - b.minY];
};
