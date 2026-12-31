// The left toolbar's flyouts. The pointer resting on a button shows its flyout while it's on the button or the flyout; a
// click in the flyout, or on the button's corner, keeps it up until a click elsewhere or Esc (the user, 2026-12-31).
import { useEffect, useRef, useState, type PointerEvent } from "react";

/** the pointer rests this long on a button before its flyout shows, so crossing the toolbar opens nothing, ms */
const REST_MS = 220;
/** how long the pointer may be off both on its way from one to the other, ms */
const GRACE_MS = 260;

interface Fly { hide(): void; kept(): boolean }
/** the one that's up: there's only one at a time */
let up: Fly | null = null;

/** `keeps`: another button's flyout doesn't take this one's place just because the pointer rests there: it has work in it.
 *  `close`: what closing one that was kept up does (else just that). `stays`: a click there doesn't close it. */
export function useFlyout({ keeps = false, close, stays }: { keeps?: boolean; close?: () => void; stays?: (at: Element) => boolean } = {}) {
  const [open, set] = useState(false), [peek, setPeek] = useState(false);
  const ref = useRef<HTMLDivElement>(null), timer = useRef(0);
  const now = useRef({ open, close, stays });
  now.current = { open, close, stays };
  const me = useRef<Fly>(null!);
  me.current ??= {
    kept: () => keeps && now.current.open,
    hide: () => {
      clearTimeout(timer.current);
      setPeek(false);
      if (now.current.open) (now.current.close ?? (() => set(false)))();
    },
  };
  const take = () => { if (up !== me.current) up?.hide(); up = me.current; };
  const setOpen = (on: boolean) => {
    clearTimeout(timer.current);
    if (on) take(); else setPeek(false);
    set(on);
  };
  const shown = open || peek;
  useEffect(() => {
    if (!shown) return;
    const away = (e: MouseEvent) => {
      const at = e.target as Element;
      if (!ref.current?.contains(at) && !now.current.stays?.(at)) me.current.hide();
    };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") me.current.hide(); };
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("mousedown", away); window.removeEventListener("keydown", esc); };
  }, [shown]);
  useEffect(() => () => { clearTimeout(timer.current); if (up === me.current) up = null; }, []);
  /** for the element round the button and its flyout */
  const rest = {
    onPointerEnter: (e: PointerEvent) => {
      clearTimeout(timer.current);
      // a finger doesn't rest, and a drag crossing the toolbar isn't after its tools
      if (e.pointerType === "touch" || e.buttons || shown) return;
      timer.current = window.setTimeout(() => { if (up !== me.current && up?.kept()) return; take(); setPeek(true); }, REST_MS);
    },
    onPointerLeave: () => {
      clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setPeek(false), GRACE_MS);
    },
  };
  return { open, shown, setOpen, ref, rest };
}
