// Shown when a settings file (.piconfig) is opened: what's in it, which parts to use, then PiLight restarts with them
// (actions/config.ts).
import { useEffect, useState } from "react";
import { importSettings } from "../lib/actions";
import { PARTS, countIn, type Part } from "../lib/configFile";
import { t } from "../lib/i18n";
import { usePlugins } from "../lib/plugins/host";
import { setState, useStore } from "../lib/store";
import { Toggle } from "./fields";

const label = (part: Part, n: number) => ({
  prefs: () => t("Preferences, shortcuts, toolbars, panels and themes"),
  devices: () => t("Devices, with their calibration and macros ({n})", { n }),
  materials: () => t("Material Library, with its photos ({n})", { n }),
  art: () => t("Art Library ({n})", { n }),
})[part]();

export function ImportSettingsDialog() {
  const c = useStore((s) => s.importSettings);
  const have = usePlugins().plugins;
  const [off, setOff] = useState<Part[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setOff([]); setBusy(false); }, [c]);
  if (!c) return null;
  const close = () => { if (!busy) setState({ importSettings: null }); };
  const there = PARTS.filter((p) => countIn(c, p));
  const parts = there.filter((p) => !off.includes(p));
  const missing = c.plugins.filter((p) => !have.some((h) => h.manifest.id === p.id));
  const when = c.saved && !isNaN(Date.parse(c.saved)) ? new Date(c.saved).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "";
  const go = async () => { setBusy(true); await importSettings(c, parts); setBusy(false); };
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className="modal share-laser">
        <header>
          <h2>{t("Import Settings")}</h2>
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
        <div className="share-body">
          {when && <p className="muted-text">{t("Exported {when} from PiLight {version}", { when, version: c.app })}</p>}
          {there.length ? <p>{t("Pick what to import. Each part replaces what's on this computer.")}</p> : <p>{t("There are no settings in this file.")}</p>}
          <div className="import-parts">
            {there.map((p) => <Toggle key={p} label={label(p, countIn(c, p))} value={!off.includes(p)} onChange={(on) => setOff(on ? off.filter((x) => x !== p) : [...off, p])} />)}
          </div>
          {missing.length > 0 && <p>{t("Plugins aren't in the file. To have the same ones here, install these from Tools ▸ Plugins…: {names}", { names: missing.map((p) => p.name).join(", ") })}</p>}
          <p className="muted-text">{t("Your settings here are kept first: Undo Last Import in Preferences brings them back. Some lasers may ask to be paired again.")}</p>
          <div className="row">
            <span className="spacer" />
            <button className="btn" disabled={busy} onClick={close}>{t("Cancel")}</button>
            <button autoFocus className="btn primary" disabled={busy || !parts.length} onClick={() => void go()}>{t("Import and Restart")}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
