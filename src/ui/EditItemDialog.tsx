// The Edit… dialog, opened from the right-click menu: a barcode's content. A text's settings are on its badges
// (TextBadge.tsx), a shape's too (ShapeBadge.tsx).
// Position, size, rotation and the rest are on the toolbars.
import { useEffect } from "react";
import { BarcodeEditor } from "./BarcodeTool";
import { useStore } from "../lib/store";
import { setState } from "../lib/store";
import type { Item } from "../lib/types";
import { t } from "../lib/i18n";

/** What the Edit… dialog can change for this item, or null when there's nothing. */
export function editKind(it: Item | undefined): "barcode" | null {
  if (!it || it.kind !== "vector") return null;
  if (it.text) return null;
  if (it.barcode) return "barcode";
  return null;
}

export function EditItemDialog() {
  const id = useStore((s) => s.editItemId);
  const it = useStore((s) => s.doc.items.find((i) => i.id === id));
  const kind = editKind(it);
  const close = () => setState({ editItemId: null });
  useEffect(() => {
    if (!id) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [id]);
  // closed, or the item was deleted / turned into a path meanwhile
  if (!id || !it || it.kind !== "vector" || !kind) return null;
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal edit-item-dialog">
        <header>
          <h2>{t("QR Code / Barcode")}</h2>
          <span className="muted-text">{t("Changes apply as you make them")}</span>
          <button className="icon-btn" onClick={close} title={t("Close (Esc)")}>✕</button>
        </header>
        <div className="edit-item-body">
          <BarcodeEditor item={it} />
          <div className="row">
            <span className="spacer" />
            <button className="btn primary" onClick={close}>{t("Done")}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
