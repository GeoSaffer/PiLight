// Asks before the one download that finding a photo's subject needs on Windows and Linux (src/lib/subjectModel.ts).
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { t } from "../lib/i18n";
import { useStore } from "../lib/store";
import { MODEL_MB, subjectModelAnswer } from "../lib/subjectModel";

export function SubjectModelDialog() {
  const open = useStore((s) => s.subjectModelOpen);
  const [done, setDone] = useState<number | null>(null); // bytes so far; null = not downloading
  const [err, setErr] = useState("");
  useEffect(() => {
    if (!open) return;
    setDone(null); setErr("");
    const un = listen<number>("subject-model", (e) => setDone((d) => (d === null ? d : e.payload)));
    return () => { un.then((f) => f()); };
  }, [open]);
  if (!open) return null;

  const busy = done !== null;
  const download = async () => {
    setErr(""); setDone(0);
    try {
      await invoke("subject_model_download");
      subjectModelAnswer(true);
    } catch (e) {
      setDone(null);
      setErr(String(e) === "Canceled." ? "" : String(e));
    }
  };
  return (
    <div className="modal-back" onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); if (!busy) subjectModelAnswer(false); } }}>
      <div className="modal update-dialog" role="dialog" aria-label={t("Find the subject of a photo")}>
        <header><h2>{t("Find the subject of a photo")}</h2></header>
        <div className="update-body">
          <p>{t("To find what a photo shows, PiLight needs a file of {n} MB. It's downloaded once, from GitHub. Your photos stay on this computer.", { n: MODEL_MB })}</p>
          {busy
            ? <div className="update-progress">
                <progress value={done} max={MODEL_MB * 1e6} />
                <span className="muted-text">{t("{v} of {v2}", { v: `${Math.round(done / 1e6)} MB`, v2: `${MODEL_MB} MB` })}</span>
              </div>
            : <p className="muted-text">{t("Without it, a simpler finder is used, which often misses parts. PiLight asks again the next time it's started.")}</p>}
          {err && <p className="update-error">{err}</p>}
        </div>
        <footer>
          <span style={{ flex: 1 }} />
          {busy
            ? <button className="btn" onClick={() => void invoke("subject_model_stop")}>{t("Cancel")}</button>
            : <>
                <button className="btn" onClick={() => subjectModelAnswer(false)}>{t("Not now")}</button>
                <button className="btn primary" autoFocus onClick={() => void download()}>{err ? t("Try again") : t("Download")}</button>
              </>}
        </footer>
      </div>
    </div>
  );
}
