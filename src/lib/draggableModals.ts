// Makes every `.modal` dialog draggable by its `<header>` or direct `<h2>` title bar,
// keeping the title reachable inside the window (double-click to re-center), and lets
// Escape close the topmost dismissible `.modal-back` dialog like clicking its close/cancel button.

const INTERACTIVE = 'button, input, select, textarea, a, label, [role="button"], [contenteditable="true"]';
const MIN_VISIBLE_X = 80;
const TOP_MARGIN = 8;
const MIN_VISIBLE_BOTTOM = 44;

export interface ModalRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface Offset {
  x: number;
  y: number;
}

/** Clamp a modal's translation offset so its title bar always remains reachable inside the viewport. */
export function clampModalOffset(
  base: ModalRect,
  offset: Offset,
  viewport: { w: number; h: number },
): Offset {
  const minVisX = Math.min(MIN_VISIBLE_X, Math.max(0, base.width));
  const minLeft = minVisX - base.width;
  const maxLeft = Math.max(minLeft, viewport.w - minVisX);
  const left = Math.min(maxLeft, Math.max(minLeft, base.left + offset.x));

  const minTop = Math.min(TOP_MARGIN, base.top);
  const maxTop = Math.max(minTop, viewport.h - MIN_VISIBLE_BOTTOM);
  const top = Math.min(maxTop, Math.max(minTop, base.top + offset.y));

  return {
    x: Math.round(left - base.left),
    y: Math.round(top - base.top),
  };
}

/** Find the modal and drag handle if `target` is inside a modal's header or direct h2 (and not an interactive control). */
function findHandle(w: Window, target: EventTarget | null): { modal: HTMLElement; handle: HTMLElement } | null {
  const El = (w as unknown as { Element: typeof Element; HTMLElement: typeof HTMLElement }).Element;
  const HtmlEl = (w as unknown as { HTMLElement: typeof HTMLElement }).HTMLElement;
  if (!(target instanceof El)) return null;
  if (target.closest(INTERACTIVE)) return null;
  const modal = target.closest(".modal");
  if (!(modal instanceof HtmlEl)) return null;
  for (const child of modal.children) {
    if ((child.tagName === "HEADER" || child.tagName === "H2") && child.contains(target) && child instanceof HtmlEl) {
      return { modal, handle: child };
    }
  }
  return null;
}

/** Attach delegated drag listeners to `w` (main window or detached panels window). Returns a cleanup function. */
export function enableDraggableModals(w: Window): () => void {
  const doc = w.document;
  const offsets = new WeakMap<HTMLElement, Offset>();

  let active: {
    modal: HTMLElement;
    handle: HTMLElement;
    pointerId: number;
    sx: number;
    sy: number;
    ox: number;
    oy: number;
    base: ModalRect;
  } | null = null;

  const apply = (modal: HTMLElement, off: Offset) => {
    offsets.set(modal, off);
    modal.style.transform = off.x || off.y ? `translate3d(${off.x}px, ${off.y}px, 0)` : "";
  };

  const stop = () => {
    if (!active) return;
    active.modal.classList.remove("modal-dragging");
    active = null;
  };

  const onDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const hit = findHandle(w, e.target);
    if (!hit) return;
    const cur = offsets.get(hit.modal) ?? { x: 0, y: 0 };
    const r = hit.modal.getBoundingClientRect();
    active = {
      modal: hit.modal,
      handle: hit.handle,
      pointerId: e.pointerId,
      sx: e.clientX,
      sy: e.clientY,
      ox: cur.x,
      oy: cur.y,
      base: { left: r.left - cur.x, top: r.top - cur.y, width: r.width, height: r.height },
    };
    hit.modal.classList.add("modal-dragging");
    e.preventDefault();
    try {
      hit.handle.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic or uncapturable pointer */
    }
  };

  const onMove = (e: PointerEvent) => {
    if (!active || e.pointerId !== active.pointerId) return;
    const next = clampModalOffset(
      active.base,
      { x: active.ox + e.clientX - active.sx, y: active.oy + e.clientY - active.sy },
      { w: w.innerWidth, h: w.innerHeight },
    );
    apply(active.modal, next);
  };

  const onUp = (e: PointerEvent) => {
    if (!active || e.pointerId !== active.pointerId) return;
    stop();
  };

  const onDblClick = (e: MouseEvent) => {
    const hit = findHandle(w, e.target);
    if (!hit) return;
    if (offsets.has(hit.modal)) apply(hit.modal, { x: 0, y: 0 });
  };

  const onResize = () => {
    const HtmlEl = (w as unknown as { HTMLElement: typeof HTMLElement }).HTMLElement;
    const vp = { w: w.innerWidth, h: w.innerHeight };
    for (const el of doc.querySelectorAll(".modal")) {
      if (!(el instanceof HtmlEl)) continue;
      const cur = offsets.get(el);
      if (!cur || (!cur.x && !cur.y)) continue;
      const r = el.getBoundingClientRect();
      const base = { left: r.left - cur.x, top: r.top - cur.y, width: r.width, height: r.height };
      const clamped = clampModalOffset(base, cur, vp);
      if (clamped.x !== cur.x || clamped.y !== cur.y) apply(el, clamped);
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    const HtmlEl = (w as unknown as { HTMLElement: typeof HTMLElement }).HTMLElement;
    const Btn = (w as unknown as { HTMLButtonElement: typeof HTMLButtonElement }).HTMLButtonElement;
    // Pick the topmost `.modal-back` (by computed z-index, breaking ties by DOM order)
    let top: HTMLElement | null = null;
    let topZ = -Infinity;
    for (const el of doc.querySelectorAll(".modal-back")) {
      if (!(el instanceof HtmlEl)) continue;
      const z = Number.parseInt(w.getComputedStyle(el).zIndex, 10);
      const rank = Number.isFinite(z) ? z : 0;
      if (rank >= topZ) {
        topZ = rank;
        top = el;
      }
    }
    if (!top) return;
    const modal = top.querySelector(".modal");
    if (!(modal instanceof HtmlEl)) return;
    // Close via the dialog's own close/cancel button so busy/running guards still apply
    const closeBtn =
      modal.querySelector(":scope > header .icon-btn:last-of-type") ??
      modal.querySelector(":scope > .about-x") ??
      modal.querySelector("[data-modal-cancel]");
    if (closeBtn instanceof Btn && !closeBtn.disabled) {
      e.preventDefault();
      closeBtn.click();
    }
  };

  doc.addEventListener("pointerdown", onDown);
  w.addEventListener("pointermove", onMove);
  w.addEventListener("pointerup", onUp);
  w.addEventListener("pointercancel", onUp);
  doc.addEventListener("dblclick", onDblClick);
  w.addEventListener("keydown", onKeyDown);
  w.addEventListener("blur", stop);
  w.addEventListener("resize", onResize);

  return () => {
    stop();
    doc.removeEventListener("pointerdown", onDown);
    w.removeEventListener("pointermove", onMove);
    w.removeEventListener("pointerup", onUp);
    w.removeEventListener("pointercancel", onUp);
    doc.removeEventListener("dblclick", onDblClick);
    w.removeEventListener("keydown", onKeyDown);
    w.removeEventListener("blur", stop);
    w.removeEventListener("resize", onResize);
  };
}
