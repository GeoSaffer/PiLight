// Makes floating `.modal` dialogs resizable from any edge or corner and remembers each
// dialog's assigned size in localStorage (`pilight.modalSizes`). Double-clicking the
// bottom-right corner resets the dialog to its default CSS size.

const STORAGE_KEY = "pilight.modalSizes";
const MIN_W = 260;
const MIN_H = 180;
const VIEWPORT_PAD = 16;
const EDGE = 4; // no further in: a scroll bar lies along the right edge
const CORNER = 14;
const OUT = 3;

const STATE_CLASSES = new Set([
  "modal",
  "modal-dragging",
  "modal-resizing",
  "modal-resized",
  "modal-maximized",
]);

export type ResizeEdge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

export interface BoxRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface ResizedModal {
  w: number;
  h: number;
  shiftX: number;
  shiftY: number;
}

/** Detect which edge/corner of `rect` the point `(x, y)` sits on, or `null` if inside the body / outside the hit zone. */
export function detectResizeEdges(rect: BoxRect, x: number, y: number): ResizeEdge | null {
  if (x < rect.left - OUT || x > rect.right + OUT || y < rect.top - OUT || y > rect.bottom + OUT) {
    return null;
  }
  const nearL = x - rect.left <= EDGE;
  const nearR = rect.right - x <= EDGE;
  const nearT = y - rect.top <= EDGE;
  const nearB = rect.bottom - y <= EDGE;
  const cornerL = x - rect.left <= CORNER;
  const cornerR = rect.right - x <= CORNER;
  const cornerT = y - rect.top <= CORNER;
  const cornerB = rect.bottom - y <= CORNER;

  const v = nearT ? "n" : nearB ? "s" : (nearL || nearR) ? (cornerT ? "n" : cornerB ? "s" : "") : "";
  const h = nearL ? "w" : nearR ? "e" : (nearT || nearB) ? (cornerL ? "w" : cornerR ? "e" : "") : "";
  const combined = `${v}${h}`;
  return combined ? (combined as ResizeEdge) : null;
}

export function edgeCursor(edge: ResizeEdge): string {
  if (edge === "n" || edge === "s") return "ns-resize";
  if (edge === "e" || edge === "w") return "ew-resize";
  if (edge === "nw" || edge === "se") return "nwse-resize";
  return "nesw-resize";
}

/** Compute clamped size and layout shift so the opposite edge stays pinned during a drag resize. */
export function computeResizedRect(
  start: ResizedModal,
  edge: ResizeEdge,
  dx: number,
  dy: number,
  vp: { w: number; h: number },
  anchor: { x: number; y: number } = { x: 0.5, y: 0.5 },
  minW = MIN_W,
  minH = MIN_H,
): ResizedModal {
  const maxW = Math.max(minW, vp.w - VIEWPORT_PAD);
  const maxH = Math.max(minH, vp.h - VIEWPORT_PAD);
  let w = start.w;
  let h = start.h;
  let shiftX = start.shiftX;
  let shiftY = start.shiftY;

  if (edge.includes("e")) {
    w = Math.min(maxW, Math.max(minW, start.w + dx));
    shiftX = start.shiftX + (w - start.w) * anchor.x;
  } else if (edge.includes("w")) {
    w = Math.min(maxW, Math.max(minW, start.w - dx));
    shiftX = start.shiftX - (w - start.w) * (1 - anchor.x);
  }

  if (edge.includes("s")) {
    h = Math.min(maxH, Math.max(minH, start.h + dy));
    shiftY = start.shiftY + (h - start.h) * anchor.y;
  } else if (edge.includes("n")) {
    h = Math.min(maxH, Math.max(minH, start.h - dy));
    shiftY = start.shiftY - (h - start.h) * (1 - anchor.y);
  }

  return {
    w: Math.round(w),
    h: Math.round(h),
    shiftX: Math.round(shiftX),
    shiftY: Math.round(shiftY),
  };
}

/** Derive a stable storage key for a `.modal` dialog element. */
export function modalSizeKey(modal: HTMLElement): string | null {
  if (modal.dataset.modalKey) return modal.dataset.modalKey;
  const classes = [...modal.classList].filter((c) => !STATE_CLASSES.has(c)).sort();
  if (classes.length) return classes.join(".");
  const label = modal.getAttribute("aria-label")?.trim();
  if (label) return `label:${label}`;
  const heading = modal.querySelector(":scope > header h2, :scope > h2")?.textContent?.trim();
  return heading ? `title:${heading}` : null;
}

export function loadModalSizes(): Record<string, { w: number; h: number }> {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out: Record<string, { w: number; h: number }> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (!v || typeof v !== "object") continue;
      const { w, h } = v as { w?: unknown; h?: unknown };
      if (typeof w === "number" && typeof h === "number" && Number.isFinite(w) && Number.isFinite(h) && w > 60 && h > 60) {
        out[k] = { w: Math.round(w), h: Math.round(h) };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function saveModalSize(key: string, w: number, h: number) {
  try {
    const all = loadModalSizes();
    all[key] = { w: Math.round(w), h: Math.round(h) };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    /* ignore storage errors */
  }
}

function clearModalSize(key: string) {
  try {
    const all = loadModalSizes();
    if (!(key in all)) return;
    delete all[key];
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    /* ignore storage errors */
  }
}

function isResizable(modal: HTMLElement): boolean {
  return !modal.classList.contains("head-cam") && !modal.classList.contains("modal-maximized");
}

function flexAnchor(w: Window, modal: HTMLElement): { x: number; y: number } {
  const parent = modal.parentElement;
  if (!parent) return { x: 0.5, y: 0.5 };
  const cs = w.getComputedStyle(parent);
  const x = cs.justifyContent.includes("end") ? 1 : cs.justifyContent.includes("start") ? 0 : 0.5;
  const y = cs.alignItems.includes("end") ? 1 : cs.alignItems.includes("start") ? 0 : 0.5;
  return { x, y };
}

/** Attach delegated resize & size-persistence listeners to `w` (main window or detached panels window). */
export function enableResizableModals(w: Window): () => void {
  const doc = w.document;
  const HtmlEl = (w as unknown as { HTMLElement: typeof HTMLElement }).HTMLElement;
  const shifts = new WeakMap<HTMLElement, { x: number; y: number }>();
  let hoveredModal: HTMLElement | null = null;

  let active: {
    modal: HTMLElement;
    edge: ResizeEdge;
    pointerId: number;
    sx: number;
    sy: number;
    start: ResizedModal;
    anchor: { x: number; y: number };
    lastW: number;
    lastH: number;
    /** it was dragged: a click on the edge keeps no size */
    moved: boolean;
  } | null = null;

  const applySize = (modal: HTMLElement, width: number, height: number, shift?: { x: number; y: number }) => {
    modal.style.width = `${width}px`;
    modal.style.height = `${height}px`;
    modal.style.maxWidth = `calc(100vw - ${VIEWPORT_PAD}px)`;
    modal.style.maxHeight = `calc(100vh - ${VIEWPORT_PAD}px)`;
    modal.classList.add("modal-resized");
    if (shift) {
      shifts.set(modal, shift);
      modal.style.translate = shift.x || shift.y ? `${shift.x}px ${shift.y}px` : "";
    }
  };

  const restoreOne = (modal: HTMLElement) => {
    if (!isResizable(modal) || modal.dataset.modalSizeRestored === "1") return;
    modal.dataset.modalSizeRestored = "1";
    const key = modalSizeKey(modal);
    if (!key) return;
    const saved = loadModalSizes()[key];
    if (!saved) return;
    const maxW = Math.max(MIN_W, w.innerWidth - VIEWPORT_PAD);
    const maxH = Math.max(MIN_H, w.innerHeight - VIEWPORT_PAD);
    applySize(modal, Math.min(maxW, saved.w), Math.min(maxH, saved.h));
  };

  const restoreAll = () => {
    for (const el of doc.querySelectorAll(".modal")) {
      if (el instanceof HtmlEl) restoreOne(el);
    }
  };

  /** Find the topmost resizable `.modal` whose border hit-zone contains `(x, y)`. */
  const hitTest = (x: number, y: number, target: EventTarget | null): { modal: HTMLElement; edge: ResizeEdge } | null => {
    // on the window or the dimmed part round it: not on a list or another window lying over its edge
    if (!(target instanceof (w as unknown as { Element: typeof Element }).Element)) return null;
    const over = target.closest(".modal"), behind = target.classList.contains("modal-back") ? target : null;
    if (!over && !behind) return null;
    let best: { modal: HTMLElement; edge: ResizeEdge; rank: number } | null = null;
    for (const el of doc.querySelectorAll(".modal")) {
      if (!(el instanceof HtmlEl) || !isResizable(el) || (over ? el !== over : !behind!.contains(el))) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const edge = detectResizeEdges(r, x, y);
      if (!edge) continue;
      const back = el.closest(".modal-back");
      const z = back instanceof HtmlEl ? Number.parseInt(w.getComputedStyle(back).zIndex, 10) : 0;
      const rank = Number.isFinite(z) ? z : 0;
      if (!best || rank >= best.rank) best = { modal: el, edge, rank };
    }
    return best ? { modal: best.modal, edge: best.edge } : null;
  };

  const clearHoverCursor = () => {
    if (hoveredModal) {
      hoveredModal.style.cursor = "";
      hoveredModal = null;
    }
  };

  const stop = () => {
    if (!active) return;
    const { modal, lastW, lastH, moved } = active;
    modal.classList.remove("modal-resizing");
    doc.body.style.cursor = "";
    const key = modalSizeKey(modal);
    if (key && moved) saveModalSize(key, lastW, lastH);
    active = null;
  };

  const onMouseDownCapture = (e: MouseEvent) => {
    if (e.button !== 0) return;
    const hit = hitTest(e.clientX, e.clientY, e.target);
    if (!hit) return;
    // Prevent backdrop `onMouseDown` from closing the dialog when grabbing the outer 1–3 px border
    e.stopPropagation();
  };

  const onDownCapture = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const hit = hitTest(e.clientX, e.clientY, e.target);
    if (!hit) return;
    const r = hit.modal.getBoundingClientRect();
    const curShift = shifts.get(hit.modal) ?? { x: 0, y: 0 };
    active = {
      modal: hit.modal,
      edge: hit.edge,
      pointerId: e.pointerId,
      sx: e.clientX,
      sy: e.clientY,
      start: { w: r.width, h: r.height, shiftX: curShift.x, shiftY: curShift.y },
      anchor: flexAnchor(w, hit.modal),
      lastW: r.width,
      lastH: r.height,
      moved: false,
    };
    hit.modal.classList.add("modal-resizing");
    doc.body.style.cursor = edgeCursor(hit.edge);
    e.preventDefault();
    e.stopPropagation();
  };

  const onMove = (e: PointerEvent) => {
    if (active) {
      if (e.pointerId !== active.pointerId) return;
      if (!active.moved && Math.hypot(e.clientX - active.sx, e.clientY - active.sy) < 2) return;
      active.moved = true;
      const next = computeResizedRect(
        active.start,
        active.edge,
        e.clientX - active.sx,
        e.clientY - active.sy,
        { w: w.innerWidth, h: w.innerHeight },
        active.anchor,
        Math.min(MIN_W, active.start.w),
        Math.min(MIN_H, active.start.h),
      );
      active.lastW = next.w;
      active.lastH = next.h;
      applySize(active.modal, next.w, next.h, { x: next.shiftX, y: next.shiftY });
      return;
    }
    if (e.buttons !== 0) return;
    const hit = hitTest(e.clientX, e.clientY, e.target);
    if (!hit) {
      clearHoverCursor();
      return;
    }
    if (hoveredModal && hoveredModal !== hit.modal) hoveredModal.style.cursor = "";
    hoveredModal = hit.modal;
    hit.modal.style.cursor = edgeCursor(hit.edge);
  };

  const onUp = (e: PointerEvent) => {
    if (!active || e.pointerId !== active.pointerId) return;
    stop();
  };

  const onDblClickCapture = (e: MouseEvent) => {
    const hit = hitTest(e.clientX, e.clientY, e.target);
    if (!hit || hit.edge !== "se") return;
    e.preventDefault();
    e.stopPropagation();
    const m = hit.modal;
    m.style.width = "";
    m.style.height = "";
    m.style.maxWidth = "";
    m.style.maxHeight = "";
    m.style.translate = "";
    m.classList.remove("modal-resized");
    shifts.delete(m);
    const key = modalSizeKey(m);
    if (key) clearModalSize(key);
  };

  const onWindowResize = () => {
    const maxW = Math.max(MIN_W, w.innerWidth - VIEWPORT_PAD);
    const maxH = Math.max(MIN_H, w.innerHeight - VIEWPORT_PAD);
    for (const el of doc.querySelectorAll(".modal.modal-resized")) {
      if (!(el instanceof HtmlEl) || !isResizable(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width > maxW) el.style.width = `${Math.round(maxW)}px`;
      if (r.height > maxH) el.style.height = `${Math.round(maxH)}px`;
    }
  };

  const mo = new MutationObserver((records) => {
    for (const rec of records) {
      if (rec.type === "attributes") {
        if (rec.target instanceof HtmlEl && rec.target.classList.contains("modal")) restoreOne(rec.target);
      } else {
        restoreAll();
        return;
      }
    }
  });
  if (doc.body) {
    restoreAll();
    mo.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
  }

  doc.addEventListener("mousedown", onMouseDownCapture, true);
  doc.addEventListener("pointerdown", onDownCapture, true);
  w.addEventListener("pointermove", onMove);
  w.addEventListener("pointerup", onUp);
  w.addEventListener("pointercancel", onUp);
  doc.addEventListener("dblclick", onDblClickCapture, true);
  w.addEventListener("blur", stop);
  w.addEventListener("resize", onWindowResize);

  return () => {
    stop();
    clearHoverCursor();
    mo.disconnect();
    doc.removeEventListener("mousedown", onMouseDownCapture, true);
    doc.removeEventListener("pointerdown", onDownCapture, true);
    w.removeEventListener("pointermove", onMove);
    w.removeEventListener("pointerup", onUp);
    w.removeEventListener("pointercancel", onUp);
    doc.removeEventListener("dblclick", onDblClickCapture, true);
    w.removeEventListener("blur", stop);
    w.removeEventListener("resize", onWindowResize);
  };
}
