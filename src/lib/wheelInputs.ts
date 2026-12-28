// Mouse wheel stepping for `<input type="range">` sliders (delegated across the whole window)
// and shared numeric step math for numeric inputs.

import { wheelClicks } from "./wheel";

/** Decimal places implied by `step` (e.g. 0.05 → 2, 1 → 0), capped at 6. */
function stepDigits(step: number): number {
  if (!Number.isFinite(step) || step <= 0) return 0;
  const s = step.toString().toLowerCase();
  if (s.includes("e-")) return Math.min(6, Number(s.split("e-")[1]) || 0);
  const dot = s.indexOf(".");
  return dot >= 0 ? Math.min(6, s.length - dot - 1) : 0;
}

/** Modifier multiplier for wheel/key stepping: Shift = 10×, Ctrl = 5×, plain = 1×. */
export function wheelMult(e: { shiftKey: boolean; ctrlKey: boolean }): number {
  return e.shiftKey ? 10 : e.ctrlKey ? 5 : 1;
}

/** Step direction for a wheel event: +1 (scroll up / increase), -1 (scroll down / decrease), or 0.
 *  Falls back to `deltaX` when `Shift` swaps vertical wheel into horizontal scroll (GTK/WebKit/macOS/Chromium). */
export function wheelDir(e: { deltaX: number; deltaY: number; shiftKey?: boolean }): 1 | -1 | 0 {
  const delta = e.deltaY !== 0 ? e.deltaY : e.shiftKey ? e.deltaX : 0;
  return delta < 0 ? 1 : delta > 0 ? -1 : 0;
}

/** Does `el` lie in something that scrolls (a panel or dialog too long for its place)? */
function inScroller(el: HTMLElement): boolean {
  const w = el.ownerDocument.defaultView!;
  for (let p = el.parentElement; p && p !== el.ownerDocument.body; p = p.parentElement) {
    if (p.scrollHeight > p.clientHeight + 1 && /auto|scroll/.test(w.getComputedStyle(p).overflowY)) return true;
  }
  return false;
}

/** What a wheel event over a number field or slider does to it: which way and how many steps, or null when it isn't for
 *  the field. Only a mouse wheel's clicks step: a trackpad would race through the values. In a panel that scrolls, only
 *  the field being typed in steps: scrolling past the others must not change a laser's settings. */
export function wheelStep(e: WheelEvent, el: HTMLElement): { dir: 1 | -1; mult: number } | null {
  const dir = wheelDir(e);
  if (!dir) return null;
  const old = e as WheelEvent & { wheelDeltaX?: number; wheelDeltaY?: number };
  const aside = e.deltaY === 0; // Shift + the wheel comes as sideways scrolling
  const clicks = wheelClicks({
    deltaX: 0, deltaY: aside ? e.deltaX : e.deltaY, deltaMode: e.deltaMode, ctrlKey: e.ctrlKey, metaKey: e.metaKey, wheelDeltaY: aside ? old.wheelDeltaX : old.wheelDeltaY,
  }, e.timeStamp);
  if (!clicks || (el.ownerDocument.activeElement !== el && inScroller(el))) return null;
  return { dir, mult: wheelMult(e) };
}

/** Step `cur` by `dir * step * mult`, clamped to `[min, max]` and rounded to avoid float noise. */
export function stepNumeric(
  cur: number,
  dir: 1 | -1,
  step: number,
  min?: number,
  max?: number,
  mult = 1,
): number {
  const s = step > 0 ? step : 1;
  let v = cur + s * mult * dir;
  if (min != null && Number.isFinite(min)) v = Math.max(min, v);
  if (max != null && Number.isFinite(max)) v = Math.min(max, v);
  const p = 10 ** stepDigits(s);
  return Math.round(v * p) / p;
}

/** Attach a non-passive delegated `wheel` listener to `w` so every enabled `<input type="range">` steps on scroll. */
export function enableRangeWheel(w: Window): () => void {
  const doc = w.document;
  const Input = (w as unknown as { HTMLInputElement: typeof HTMLInputElement }).HTMLInputElement;
  const Evt = (w as unknown as { Event: typeof Event }).Event;
  const valueSet = Object.getOwnPropertyDescriptor(Input.prototype, "value")?.set;

  const onWheel = (e: WheelEvent) => {
    if (!(e.target instanceof Input) || e.target.type !== "range" || e.target.disabled) return;
    const el = e.target, by = wheelStep(e, el);
    if (!by) return;
    const min = el.min !== "" ? Number(el.min) : 0;
    const max = el.max !== "" ? Number(el.max) : 100;
    const rawStep = el.step && el.step !== "any" ? Number(el.step) : (max - min) / 100;
    const step = Number.isFinite(rawStep) && rawStep > 0 ? rawStep : 1;
    const cur = Number(el.value);
    if (!Number.isFinite(cur)) return;
    const next = stepNumeric(cur, by.dir, step, Number.isFinite(min) ? min : undefined, Number.isFinite(max) ? max : undefined, by.mult);
    e.preventDefault();
    e.stopPropagation();
    if (next === cur) return;
    if (valueSet) valueSet.call(el, String(next));
    else el.value = String(next);
    el.dispatchEvent(new Evt("input", { bubbles: true }));
    el.dispatchEvent(new Evt("change", { bubbles: true }));
  };

  doc.addEventListener("wheel", onWheel, { passive: false });
  return () => doc.removeEventListener("wheel", onWheel);
}
