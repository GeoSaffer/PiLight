// Cut Optimization settings (LightBurn / RDWorks style): choose cut ordering per job (inner shapes first,
// order by layer / group / towards extractor, minimize rapid travel) and remember the user's preferred defaults.
import { t } from "./i18n";
import type { CutOrder, ExtractorSide, Optimize } from "./types";

const STORAGE_KEY = "pilight.opt.cutOptimize";

export const DEFAULT_OPTIMIZE: Optimize = {
  order: "layer",
  innerFirst: true,
  reduceTravel: true,
  extractorSide: "",
};

export function normalizeOptimize(raw?: Partial<Optimize> | null): Optimize {
  const order: CutOrder = raw?.order === "group" || raw?.order === "extractor" ? raw.order : "layer";
  const extractorSide: ExtractorSide =
    raw?.extractorSide === "rear" || raw?.extractorSide === "front" || raw?.extractorSide === "left" || raw?.extractorSide === "right"
      ? raw.extractorSide
      : "";
  return {
    order,
    innerFirst: raw?.innerFirst !== false,
    reduceTravel: raw?.reduceTravel !== false,
    extractorSide,
  };
}

export function loadDefaultOptimize(): Optimize {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    return raw ? normalizeOptimize(raw) : { ...DEFAULT_OPTIMIZE };
  } catch {
    return { ...DEFAULT_OPTIMIZE };
  }
}

export function saveDefaultOptimize(opt: Optimize): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(normalizeOptimize(opt)));
  } catch { /* not remembered */ }
}

/** Short human-readable summary shown on the Job pane button. */
export function optimizeSummary(raw?: Partial<Optimize> | null): string {
  const o = normalizeOptimize(raw);
  const parts: string[] = [
    o.order === "group" ? t("By group") : o.order === "extractor" ? t("Toward extraction") : t("By layer"),
  ];
  // only what isn't as usual: the button is narrow
  if (!o.innerFirst) parts.push(t("inner shapes not first"));
  if (!o.reduceTravel) parts.push(t("as drawn"));
  return parts.join(" · ");
}
