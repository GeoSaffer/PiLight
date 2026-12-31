// Designs are stored with y running down from the top of the work area (like
// the screen). People see coordinates the laser way: 0,0 at the lower-left
// corner, y going up; or, if they chose that for a laser with its zero at the
// rear, from that corner, as its own panel shows them (`ownZero`, PiLight#256).
// `upX` and `upY` give what's shown, `inX` and `inY` go back.
import { DEFAULT_ANCHOR, type Anchor } from "./anchor";
import { getState } from "./store";
import type { Machine } from "./types";
import { pageArea } from "./workArea";

type Placed = Pick<Machine, "origin" | "ownZero" | "rotary"> | null | undefined;
const rear = (m: Placed) => m?.origin === "rearLeft" || m?.origin === "rearRight";
/** Whether a laser can count from a zero of its own: one with it at the front left does already. */
export const hasRearZero = (m: Machine) => m.motion === "gantry" && rear(m);
/** A laser being added counts from its own zero (the user, 2026-12-29). Also with its zero at the front, where it changes
 *  nothing, so that the numbers follow when the origin is changed to a rear corner later. Lasers added before stay as they are. */
export const countsFromZero = <M extends Machine>(m: M): M => (m.motion === "gantry" ? { ...m, ownZero: true } : m);
/** Counted from the rear edge / from the right edge (not on a rotary, whose surface has no edges). */
export const fromRear = (m: Placed) => !!m?.ownZero && !m.rotary?.enabled && rear(m);
export const fromRight = (m: Placed) => fromRear(m) && m!.origin === "rearRight";

/** The anchor a new item starts with: its corner nearest 0, 0, so that X 0 and Y 0 put it in that corner of the work area. */
export const newAnchor = (m: Placed): Anchor => (fromRear(m) ? [fromRight(m) ? 1 : 0, 0] : DEFAULT_ANCHOR);

/** the page's part of the work area (on a rotary, once round the object: lib/workArea) */
const area = () => { const { machine: m, doc } = getState(); return m ? pageArea(m, doc) : { x: 0, y: 0, w: 0, h: 0 }; };
export const upX = (x: number) => { const a = area(); return fromRight(getState().machine) ? a.x + a.w - x : x - a.x; };
export const upY = (y: number) => { const a = area(); return fromRear(getState().machine) ? y - a.y : a.y + a.h - y; };
/** back from what's shown */
export const inX = (x: number) => { const a = area(); return fromRight(getState().machine) ? a.x + a.w - x : x + a.x; };
export const inY = (y: number) => { const a = area(); return fromRear(getState().machine) ? y + a.y : a.y + a.h - y; };
/** the same for positions on the bed itself (the laser head's) */
export const bedUpX = (x: number) => { const m = getState().machine; return fromRight(m) ? m!.bedW - x : x; };
export const bedUpY = (y: number) => { const m = getState().machine; return fromRear(m) ? y : (m?.bedH ?? 0) - y; };
