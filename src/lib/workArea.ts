// The design's work area. On a rotary it's the object's surface unrolled flat (the user, 2026-12-11), always with
// the way round the object down, top to bottom (the user, 2026-12-14; it was across): one turn of it, which may be
// more than the bed. Across is along the object: the bed's own size that way, the longest object the laser reaches
// (its width, or its depth for a galvo's object lying front to back). Only that last one is turned for the laser
// (Rust `plan::turned_for_rotary`); the others lie on the bed as drawn.
// Off the rotary it's the bed.
import { crystalOn } from "./crystal";
import { translate } from "./geom";
import type { Doc, Machine } from "./types";

export const rotaryArea = (m: Machine | null | undefined): boolean => !!m?.rotary?.enabled;

export function workArea(m: Machine | null | undefined): { w: number; h: number } {
  if (!m) return { w: 400, h: 400 };
  if (!rotaryArea(m)) return { w: m.bedW, h: m.bedH };
  const round = Math.PI * m.rotary.objectDiameter;
  return { w: m.motion === "galvo" && m.rotary.frontToBack ? m.bedH : m.bedW, h: round };
}

/** How far the lens for engraving inside crystal reaches, mm, unless the laser has its own (the user, 2026-12-31) */
export const INNER_AREA = 70;
export interface PageArea { x: number; y: number; w: number; h: number }
/** The part of the work area a page is for: all of it, or with a crystal what the lens for that reaches, in the middle
 *  (Rust `Machine::inner_area`) */
export function pageArea(m: Machine | null | undefined, doc: Pick<Doc, "items">): PageArea {
  const { w, h } = workArea(m);
  if (!crystalOn(doc)) return { x: 0, y: 0, w, h };
  const reach = m?.innerArea || INNER_AREA, iw = Math.min(w, reach), ih = Math.min(h, reach);
  return { x: (w - iw) / 2, y: (h - ih) / 2, w: iw, h: ih };
}

/** A page with a crystal as it is on this laser: the middle of the work area is under the lens, so on one of another size the
 *  crystal and what's round it move along with it. One that doesn't say where it was placed goes to the middle when it's off
 *  the area. With no laser it only moves when it's off the area. The same page back if nothing moves. */
export function onLaser(doc: Doc, m: Machine | null): Doc {
  const c = crystalOn(doc);
  if (!c) return doc;
  const { w, h } = workArea(m), was = c.crystalBed;
  if (was && was[0] === w && was[1] === h) return doc;
  const a = pageArea(m, doc), x = c.x + c.w / 2, y = c.y + c.h / 2, off = x < a.x || y < a.y || x > a.x + a.w || y > a.y + a.h;
  if (!m && !off) return doc;
  const [dx, dy] = was ? [(w - was[0]) / 2, (h - was[1]) / 2] : off ? [w / 2 - x, h / 2 - y] : [0, 0];
  return { ...doc, items: doc.items.map((i) => { const to = !dx && !dy ? i : i.kind === "image" ? { ...i, x: i.x + dx, y: i.y + dy } : translate(i, dx, dy); return i.id === c.id ? { ...to, crystalBed: [w, h] } as typeof i : to; }) };
}
