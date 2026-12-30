// Tools ▸ Select by Size…: select every object at least (≥) or at most (≤) a size, typed or copied from the selected
// object. Beside the design, not over it, so the result can be seen; it counts what matches as the values change.
import { useEffect, useMemo, useState } from "react";
import { objectsOf } from "../lib/groups";
import { t } from "../lib/i18n";
import { unionBox } from "../lib/geom";
import { usePersistentState } from "../lib/persist";
import { selectBySize, type SizeBy, type SizeOp } from "../lib/selectBySize";
import { pickable, selectItems, setState, useStore } from "../lib/store";
import { Num, Segmented } from "./fields";

export function SelectBySizeDialog() {
  const open = useStore((s) => s.sizeSelectOpen);
  if (!open) return null;
  return <Body />;
}

function Body() {
  const doc = useStore((s) => s.doc);
  const selection = useStore((s) => s.selection);
  const [op, setOp] = usePersistentState<SizeOp>("sizeSelect.op", "ge");
  const [by, setBy] = usePersistentState<SizeBy>("sizeSelect.by", "both");
  const [w, setW] = usePersistentState("sizeSelect.w", 50);
  const [h, setH] = usePersistentState("sizeSelect.h", 50);
  const close = () => setState({ sizeSelectOpen: false });

  // the selected object's size, to compare with
  const selected = useMemo(() => {
    const b = unionBox(doc.items.filter((i) => selection.includes(i.id)));
    return b ? { w: b.maxX - b.minX, h: b.maxY - b.minY } : null;
  }, [doc.items, selection]);
  // opened with something selected: start from its size
  useEffect(() => {
    if (selected) { setW(+selected.w.toFixed(3)); setH(+selected.h.toFixed(3)); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const found = useMemo(() => {
    const items = doc.items.filter((i) => pickable(i, doc));
    return selectBySize(objectsOf(items), { op, by, w, h });
  }, [doc, op, by, w, h]);

  const apply = () => {
    selectItems(found.ids);
  };

  return (
    <div className="modal-back offset-back" onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className="modal offset-dialog" tabIndex={-1} ref={(el) => { if (el && !el.contains(document.activeElement)) el.focus(); }}>
        <header>
          <h2>{t("Select by Size")}</h2>
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
        <div className="offset-body">
          <div className="offset-form">
            <Segmented value={op} onChange={setOp} options={[
              ["ge", t("At least ≥"), t("Objects as big as this, or bigger")],
              ["le", t("At most ≤"), t("Objects as small as this, or smaller")],
            ]} />
            <Segmented value={by} onChange={setBy} options={[
              ["both", t("Both"), t("Width and height must both pass")],
              ["either", t("Either"), t("Width or height passes")],
              ["width", t("Width")],
              ["height", t("Height")],
            ]} />
            <Num label={t("Width")} unit="mm" pick="sizeSelect.w" value={w} min={0} step={1} onChange={setW} />
            <Num label={t("Height")} unit="mm" pick="sizeSelect.h" value={h} min={0} step={1} onChange={setH} />
            <button
              className="btn small"
              disabled={!selected}
              title={t("Use the size of the object that is selected")}
              onClick={() => selected && (setW(+selected.w.toFixed(3)), setH(+selected.h.toFixed(3)))}
            >
              {t("Use the selected object's size")}
            </button>
            <div className="offset-note">{t("{n} objects match", { n: String(found.objects) })}</div>
            <button className="btn primary" disabled={!found.objects} onClick={apply}>{t("Select")}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
