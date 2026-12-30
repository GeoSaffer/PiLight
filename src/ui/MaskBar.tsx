// Masks on the design (the user, 2026-12-30): under a selected mask its slider, from white (the picture shows as it is) to
// black (nothing of it shows), with Apply Mask; and on a masked picture's selection frame the button to change its mask.
import { useEffect, useRef } from "react";
import { applyMask, canApplyMask, canEditMask, editMask } from "../lib/actions";
import { unionBox } from "../lib/geom";
import { t } from "../lib/i18n";
import { isMask, shadeOf } from "../lib/mask";
import { holdHistory, updateItems, useStore } from "../lib/store";
import type { Item } from "../lib/types";
import { MenuIcon } from "./MenuIcon";

type View = { scale: number; ox: number; oy: number };
const stop = (e: { stopPropagation(): void }) => e.stopPropagation();

function useSelected(): Item[] {
  const items = useStore((s) => s.doc.items), sel = useStore((s) => s.selection);
  const ids = new Set(sel);
  return items.filter((i) => ids.has(i.id));
}

export function MaskBar({ view, size }: { view: View; size: { w: number; h: number } }) {
  const tool = useStore((s) => s.tool), masks = useSelected();
  const held = useRef<(() => void) | null>(null);
  const release = () => { held.current?.(); held.current = null; };
  useEffect(() => release, []);
  const b = unionBox(masks);
  if (!["select", "rect", "polygon", "star", "shape"].includes(tool) || !b || !masks.every(isMask)) return null;
  // under the mask, kept on screen
  const wide = 250, left = Math.max(8, Math.min(size.w - wide - 8, ((b.minX + b.maxX) / 2) * view.scale + view.ox - wide / 2));
  const top = Math.max(8, Math.min(size.h - 84, b.maxY * view.scale + view.oy + 16));
  return (
    <div className="mask-bar" style={{ left, top, width: wide }} onPointerDown={stop} onWheel={stop}>
      <input
        type="range" min={0} max={100} step={1} value={Math.round(shadeOf(masks[0]) * 100)} aria-label={t("Mask shade")}
        title={t("White shows the picture as it is, black hides it, and gray fades it")}
        // one drag is one Undo step
        onPointerDown={() => { release(); held.current = holdHistory(); }} onPointerUp={release} onLostPointerCapture={release} onBlur={release}
        onChange={(e) => { const maskShade = +e.target.value / 100; updateItems(masks.map((m) => m.id), (it) => ({ ...it, maskShade }) as Item); }}
      />
      <button className="btn small primary" disabled={!canApplyMask()} title={canApplyMask() ? undefined : t("Drag the mask onto a picture first.")} onClick={() => void applyMask()}>{t("Apply Mask")}</button>
    </div>
  );
}

export function MaskBadge({ view }: { view: View }) {
  const tool = useStore((s) => s.tool), sel = useSelected(), it = sel[0];
  if (tool !== "select" || sel.length !== 1 || !canEditMask(it)) return null;
  const b = unionBox(sel);
  if (!b) return null;
  // below the picture's pencil, and below a plugin's button if it has one there
  return (
    <button
      className="text-badge shape-badge"
      style={{ left: b.maxX * view.scale + view.ox + 8, top: b.minY * view.scale + view.oy + (it.made ? 24 : -1) }}
      title={t("Edit Mask")} onPointerDown={stop} onClick={() => editMask(it.id)}
    >
      <MenuIcon id="tools.makeMask" size={14} />
    </button>
  );
}
