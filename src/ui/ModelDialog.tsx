// Asks before the one download that finding a photo's subject (on Windows and Linux) or its depth needs (src/lib/models.ts).
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { t } from "../lib/i18n";
import { useStore } from "../lib/store";
import { modelAnswer } from "../lib/models";
import { isMac } from "../lib/shortcuts";

/** the files' sizes, MB (src-tauri/src/finder.rs and depth.rs) */
const SIZES = { subject: 51, depth: isMac ? 291 : 352 };

export function ModelDialog() {
  const kind = useStore((s) => s.modelAsked);
  const [done, setDone] = useState<number | null>(null); // bytes so far; null = not downloading
  const [err, setErr] = useState("");
  useEffect(() => {
    if (!kind) return;
    setDone(null); setErr("");
    const un = listen<number>("model-download", (e) => setDone((d) => (d === null ? d : e.payload)));
    return () => { un.then((f) => f()); };
  }, [kind]);
  if (!kind) return null;

  const mb = SIZES[kind], title = kind === "depth" ? t("Find the depth of a photo") : t("Find the subject of a photo");
  const busy = done !== null;
  const download = async () => {
    setErr(""); setDone(0);
    try {
      await invoke("model_download", { kind });
      modelAnswer(true);
    } catch (e) {
      setDone(null);
      setErr(String(e) === "Canceled." ? "" : String(e));
    }
  };
  return (
    <div className="modal-back" onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); if (!busy) modelAnswer(false); } }}>
      <div className="modal update-dialog" role="dialog" aria-label={title}>
        <header><h2>{title}</h2></header>
        <div className="update-body">
          <p>{kind === "depth"
            ? t("To find out how near each part of a photo is, PiLight needs a file of {n} MB. It's downloaded once, from GitHub. Your photos stay on this computer.", { n: mb })
            : t("To find what a photo shows, PiLight needs a file of {n} MB. It's downloaded once, from GitHub. Your photos stay on this computer.", { n: mb })}</p>
          {busy
            ? <div className="update-progress">
                <progress value={done} max={mb * 1e6} />
                <span className="muted-text">{t("{v} of {v2}", { v: `${Math.round(done / 1e6)} MB`, v2: `${mb} MB` })}</span>
              </div>
            : <p className="muted-text">{kind === "depth"
                ? t("Without it, photos stay flat. PiLight asks again the next time it's started.")
                : t("Without it, a simpler finder is used, which often misses parts. PiLight asks again the next time it's started.")}</p>}
          {err && <p className="update-error">{err}</p>}
        </div>
        <footer>
          <span style={{ flex: 1 }} />
          {busy
            ? <button className="btn" onClick={() => void invoke("model_stop")}>{t("Cancel")}</button>
            : <>
                <button className="btn" onClick={() => modelAnswer(false)}>{t("Not now")}</button>
                <button className="btn primary" autoFocus onClick={() => void download()}>{err ? t("Try again") : t("Download")}</button>
              </>}
        </footer>
      </div>
    </div>
  );
}
