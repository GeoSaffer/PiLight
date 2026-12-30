// The message at the bottom of the window (`toast` in store.ts). A click anywhere on it closes it too.
import { t } from "../lib/i18n";
import { setState, useStore } from "../lib/store";

export function Toast() {
  const toast = useStore((s) => s.toast);
  return toast && (
    <div className={`toast ${toast.kind}`} role="status" onClick={() => setState({ toast: null })}>
      <span>{toast.text}</span>
      <button className="toast-close" title={t("Close")} aria-label={t("Close")}>✕</button>
    </div>
  );
}
