// The prompt line in the toolbar and the box under it with the answer (lib/ask.ts).
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { askPiLight, canUndoAsk, closeAsk, endTalk, showAsk, stopAsking, undoAsk, useAsk } from "../lib/ask";
import { setState, useStore } from "../lib/store";
import { isRtl, t } from "../lib/i18n";

export function AskBar() {
  const { asked, open } = useAsk();
  const [text, setText] = useState("");
  const busy = !!asked?.running;
  const send = () => { if (!busy && text.trim()) { askPiLight(text); setText(""); } };
  return (
    <div className="ask">
      <span className="field-input">
        <input
          type="text"
          value={text}
          maxLength={4000}
          placeholder={t("Ask PiLight…")}
          aria-label={t("Ask PiLight…")}
          title={t("Say what you'd like drawn or changed, and press Enter. It can't start the laser.")}
          onChange={(e) => setText(e.target.value)}
          onFocus={showAsk}
          onKeyDown={(e) => {
            // Return also ends a word being put together (Chinese, Japanese)
            if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); send(); }
            if (e.key === "Escape") { e.stopPropagation(); if (open) closeAsk(); else e.currentTarget.blur(); }
          }}
        />
      </span>
      {busy
        ? <button className="tb-btn" title={t("Stop")} onClick={stopAsking}><span className="spinner" /></button>
        : <button className="tb-btn" title={t("Ask")} disabled={!text.trim()} onClick={send}>⏎</button>}
      {open && asked && <AskBox />}
    </div>
  );
}

function AskBox() {
  const asked = useAsk().asked!;
  const undoable = useStore((s) => canUndoAsk(asked, s));
  const box = useRef<HTMLDivElement>(null);
  const [right, setRight] = useState(false);
  useLayoutEffect(() => {
    const place = () => { const line = box.current?.parentElement?.getBoundingClientRect(); if (line && box.current) setRight(isRtl() ? line.right - box.current.offsetWidth < 8 : line.left + box.current.offsetWidth > window.innerWidth - 8); };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, []);
  // a click elsewhere puts it away once it's done; while it works, the user can go on and still see it
  useEffect(() => {
    if (asked.running) return;
    const away = (e: MouseEvent) => { if (!box.current?.parentElement?.contains(e.target as Node)) closeAsk(); };
    window.addEventListener("mousedown", away);
    return () => window.removeEventListener("mousedown", away);
  }, [asked.running]);
  return (
    <div ref={box} className={`ask-box${right ? " right" : ""}`} role="status">
      <div className="ask-head"><span>{asked.question}</span><button className="icon-btn" title={t("Close, and start a new conversation next time")} onClick={endTalk}>✕</button></div>
      {asked.running && <div className="busy-line"><span className="spinner" /> {asked.step || t("Thinking…")}</div>}
      {asked.error && <div className="warning">{asked.error}</div>}
      {asked.answer && <div className="ask-answer">{asked.answer}</div>}
      {asked.long && <div className="muted-text">{t("This conversation got long. Your next request starts a new one.")}</div>}
      <div className="ask-foot">
        {asked.running
          ? <button className="btn small" onClick={stopAsking}>{t("Stop")}</button>
          : <>
              {undoable && <button className="btn small" title={t("Take back everything this request changed")} onClick={undoAsk}>{t("Undo")}</button>}
              {asked.error && <button className="btn small" onClick={() => setState({ prefsOpen: true })}>{t("Preferences…")}</button>}
            </>}
        {asked.tokens > 0 && <span className="muted-text" title={t("What the service counts for this request, and may charge you for")}>{t("{n} tokens", { n: asked.tokens.toLocaleString() })}</span>}
      </div>
    </div>
  );
}
