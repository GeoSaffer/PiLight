// About PiLight: opened from the menu or by clicking the logo in the toolbar.
import { t } from "../lib/i18n";
import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { setState, useStore } from "../lib/store";
// the app icon, drawn from its source (app-icon.svg), so it stays sharp at any size
import appIcon from "../assets/app-icon.svg";
// everyone who helped, in order of the alphabet: `npm run credit` adds people
import people from "../lib/credits.json";

export function AboutDialog() {
  const open = useStore((s) => s.aboutOpen);
  const [version, setVersion] = useState("");
  const [credits, setCredits] = useState(false);
  useEffect(() => { setCredits(false); if (open) getVersion().then(setVersion).catch(() => {}); }, [open]);
  if (!open) return null;
  const close = () => setState({ aboutOpen: false });
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className="modal about-dialog" role="dialog" aria-label={t("About PiLight")}>
        <button className="icon-btn about-x" onClick={close} autoFocus>✕</button>
        <img className="about-logo" src={appIcon} alt="" />
        <div className="about-text">
          {/* the slogan is part of the logo, as on the website, so it isn't translated; its letters are spread out to
              end exactly where the name does, whatever font the computer has */}
          <div className="about-brand">
            <div className="brand about-name"><span className="brand-pi">Pi</span><span className="brand-light">Light</span></div>
            <div className="about-slogan" role="img" aria-label="Freedom to Create">
              {[..."FREEDOM TO CREATE"].map((c, i) => <span key={i} aria-hidden="true">{c === " " ? "\u00a0" : c}</span>)}
            </div>
          </div>
          {version && <div className="about-version">{t("Version")}{" "}{version}</div>}
          <div className="about-legal">{t("Copyright © 2026 PiLight Developers")}<br />{t("Licensed under MIT or Apache-2.0.")}</div>
          <button className="btn about-credits-btn" aria-expanded={credits} onClick={() => setCredits(!credits)}>{t("Credits")}</button>
        </div>
        {credits && (
          <div className="about-credits">
            <p>{t("Thank you to everyone who has helped make PiLight:")}</p>
            <ul>{people.map((p) => <li key={p}><bdi>{p}</bdi></li>)}</ul>
          </div>
        )}
      </div>
    </div>
  );
}
