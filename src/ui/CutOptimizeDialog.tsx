// Cut Optimization dialog (Job pane ▸ Cut Optimization… & Tools ▸ Cut Optimization…):
// Configure cut order per job like LightBurn / RDWorks: inner shapes first, order by layer / group / extractor,
// minimize rapid travel moves. Changes apply live to the current document and persist as the default.
import { t } from "../lib/i18n";
import { DEFAULT_OPTIMIZE, normalizeOptimize, saveDefaultOptimize } from "../lib/optimize";
import { commit, getState, setState, useStore } from "../lib/store";
import type { CutOrder, ExtractorSide, Optimize } from "../lib/types";
import { PopSelect, Segmented, Toggle } from "./fields";

export function CutOptimizeDialog() {
  const open = useStore((s) => s.optimizeOpen);
  if (!open) return null;
  return <Body />;
}

function Body() {
  const doc = useStore((s) => s.doc);
  const machineExhaust = useStore((s) => s.machine?.exhaust ?? "");
  const opt = normalizeOptimize(doc.optimize);
  const close = () => setState({ optimizeOpen: false });

  const update = (patch: Partial<Optimize>) => {
    const next = normalizeOptimize({ ...opt, ...patch });
    saveDefaultOptimize(next);
    commit({ ...getState().doc, optimize: next });
  };

  const reset = () => {
    saveDefaultOptimize(DEFAULT_OPTIMIZE);
    commit({ ...getState().doc, optimize: { ...DEFAULT_OPTIMIZE } });
  };

  const machineLabel = machineExhaust
    ? t("Machine setting ({side})", { side: machineExhaust })
    : t("Machine setting (default: rear)");

  return (
    <div className="modal-back offset-back" onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className="modal offset-dialog optimize-dialog" tabIndex={-1} ref={(el) => { if (el && !el.contains(document.activeElement)) el.focus(); }}>
        <header>
          <h2>{t("Cut Optimization")}</h2>
          <button className="icon-btn" title={t("Close (Esc)")} onClick={close}>✕</button>
        </header>
        <div className="offset-body">
          <div className="offset-form">
            <div className="field">
              <span className="field-label">{t("Cut order")}</span>
              <Segmented<CutOrder>
                value={opt.order}
                onChange={(order) => update({ order })}
                options={[
                  ["layer", t("By layer"), t("Finish all shapes on one layer before moving to the next layer")],
                  ["group", t("By group"), t("Finish all shapes in one group before moving to the next group")],
                  ["extractor", t("To extractor"), t("Cut from the far side towards the smoke extractor so fumes don't cross finished work")],
                ]}
              />
            </div>

            {opt.order === "extractor" && (
              <div className="field">
                <span className="field-label">{t("Extractor side")}</span>
                <PopSelect
                  value={opt.extractorSide ?? ""}
                  onChange={(v) => update({ extractorSide: v as ExtractorSide })}
                  hint={t("Which side of the bed your exhaust fan pulls smoke towards")}
                  options={[
                    { value: "", label: machineLabel },
                    { value: "rear", label: t("Rear (back)") },
                    { value: "front", label: t("Front") },
                    { value: "left", label: t("Left") },
                    { value: "right", label: t("Right") },
                  ]}
                />
              </div>
            )}

            <Toggle
              label={t("Cut inner shapes first")}
              value={opt.innerFirst}
              onChange={(innerFirst) => update({ innerFirst })}
              hint={t("Cut holes and nested interior contours before their outer outline so parts don't drop or shift mid-cut")}
            />
            <Toggle
              label={t("Minimize travel moves")}
              value={opt.reduceTravel}
              onChange={(reduceTravel) => update({ reduceTravel })}
              hint={t("Always pick the nearest next cut and start point; turn off to follow the original drawing order")}
            />

            <div className="offset-note">
              {t("Applies to this job and updates Preview & estimated time automatically. Your choice is remembered for new projects.")}
            </div>

            <div className="row" style={{ justifyContent: "space-between", marginTop: 4 }}>
              <button className="btn small" onClick={reset} title={t("Restore default optimization settings")}>{t("Reset defaults")}</button>
              <button className="btn primary" onClick={close}>{t("Done")}</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
