// Ruida controller memory file list pane (dockable tab): list, multi-select, calculate run time, start, delete, delete all.
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { ask } from "@tauri-apps/plugin-dialog";
import { api, events, type RuidaFile } from "../lib/api";
import { linkCaps } from "../lib/caps";
import { isPaneVisible, useDock } from "../lib/dock";
import { t } from "../lib/i18n";
import { useWin } from "../lib/panelsWindow";
import { sanitizeRuidaName } from "../lib/ruidaSendName";
import { toast, useStore } from "../lib/store";
import { Section } from "./fields";

export { sanitizeRuidaName };

function fmtMs(ms: number): string {
  if (!(ms > 0)) return "—";
  const totalS = Math.floor(ms / 1000);
  const rem = ms % 1000;
  const m = Math.floor(totalS / 60);
  const s = totalS % 60;
  return `${m}:${String(s).padStart(2, "0")}.${String(rem).padStart(3, "0")}`;
}

/** LightBurn-style filename prompt shown when clicking Send on a Ruida laser. */
export function RuidaSendDialog({
  initialName,
  onSend,
  onCancel,
}: {
  initialName: string;
  onSend: (name: string) => void;
  onCancel: () => void;
}) {
  const win = useWin();
  const [name, setName] = useState(initialName);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const el = inputRef.current;
    if (el) {
      el.focus();
      el.select();
    }
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onCancel();
      }
    };
    win.addEventListener("keydown", onKey, true);
    return () => win.removeEventListener("keydown", onKey, true);
  }, [win, onCancel]);

  const submit = () => onSend(sanitizeRuidaName(name));

  return createPortal(
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="modal ruida-send-dialog" role="dialog" aria-label={t("Send to Laser")}>
        <h2>{t("Send to Laser")}</h2>
        <label className="field">
          <span className="field-label">{t("File name")}</span>
          <input
            ref={inputRef}
            type="text"
            className="mono"
            maxLength={8}
            value={name}
            placeholder={t("Auto (PL…)")}
            onChange={(e) => setName(sanitizeRuidaName(e.target.value))}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
          />
        </label>
        <p className="muted-text">{t("Max 8 ASCII characters (A–Z, 0–9, _, -). Leave empty for an automatic name. Shift-click Send to skip this dialog.")}</p>
        <div className="row">
          <span className="spacer" />
          <button className="btn" onClick={onCancel}>{t("Cancel")}</button>
          <button className="btn go" onClick={submit}>{t("Send")}</button>
        </div>
      </div>
    </div>,
    win.document.body,
  );
}

export function FilesPane() {
  const session = useStore((s) => s.session);
  const connected = useStore((s) => s.connected);
  const supported = useStore((s) => linkCaps(s).fileList);
  const running = useStore((s) => !!s.progress?.running);
  const uploading = useStore((s) => !!s.upload);
  const dock = useDock();
  const visible = isPaneVisible(dock, "files");
  const [files, setFiles] = useState<RuidaFile[]>([]);
  const [selected, setSelected] = useState<number[]>([]);
  const [anchor, setAnchor] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const live = useRef({ visible, running, uploading });
  live.current = { visible, running, uploading };

  const refresh = () => {
    if (!connected || !supported || live.current.running || live.current.uploading) return;
    setBusy(true);
    setError(null);
    api.ruidaListFiles(session).catch((e) => {
      setError(String(e));
      setBusy(false);
    });
  };

  useEffect(() => {
    if (!connected || !supported) {
      setFiles([]);
      setSelected([]);
      setAnchor(null);
      setError(null);
      setBusy(false);
      return;
    }
    let offFiles: (() => void) | undefined;
    let offStore: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    events.ruidaFiles((msg, sess) => {
      if (sess !== session) return;
      setBusy(false);
      setError(msg.error);
      if (msg.files != null) {
        const next = msg.files;
        setFiles(next);
        setSelected((cur) => cur.filter((idx) => next.some((f) => f.index === idx)));
        setAnchor((cur) => (cur != null && next.some((f) => f.index === cur) ? cur : null));
      }
    }).then((u) => {
      if (disposed) u();
      else offFiles = u;
    });
    events.ruidaStore((msg, sess) => {
      if (sess !== session || msg.state !== "stored") return;
      // Refresh only when the Files panel is open and idle
      if (!live.current.visible || live.current.running) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!disposed && live.current.visible && !live.current.running && !live.current.uploading) refresh();
      }, 350);
    }).then((u) => {
      if (disposed) u();
      else offStore = u;
    });
    return () => {
      disposed = true;
      clearTimeout(timer);
      offFiles?.();
      offStore?.();
    };
  }, [session, connected, supported]);

  // Read the controller's file list only when the Files panel is actually open/visible and idle
  useEffect(() => {
    if (connected && supported && visible && !live.current.running && !live.current.uploading) {
      refresh();
    }
  }, [session, connected, supported, visible]);

  if (!supported) {
    return <div className="muted-text pane-note">{t("File list is available on Ruida controllers.")}</div>;
  }

  if (!connected) {
    return <div className="muted-text pane-note">{t("Connect to your Ruida laser to manage files in its memory.")}</div>;
  }

  const onRowClick = (f: RuidaFile, e: MouseEvent) => {
    if (e.shiftKey && anchor != null) {
      const a = files.findIndex((x) => x.index === anchor);
      const b = files.findIndex((x) => x.index === f.index);
      if (a >= 0 && b >= 0) {
        const [lo, hi] = a <= b ? [a, b] : [b, a];
        setSelected(files.slice(lo, hi + 1).map((x) => x.index));
        return;
      }
    }
    if (e.ctrlKey || e.metaKey) {
      setSelected((cur) => (cur.includes(f.index) ? cur.filter((i) => i !== f.index) : [...cur, f.index]));
      setAnchor(f.index);
      return;
    }
    setSelected([f.index]);
    setAnchor(f.index);
  };

  const single = selected.length === 1 ? files.find((f) => f.index === selected[0]) ?? null : null;
  const locked = busy || running || uploading;

  const calcTime = () => {
    if (!single || locked) return;
    setBusy(true);
    setError(null);
    api.ruidaFileCalcTime(session, single.index).catch((e) => {
      setError(String(e));
      setBusy(false);
    });
  };

  const startFile = async () => {
    if (!single || locked) return;
    const ok = await ask(t("Start running “{name}” (#{index}) on the laser now?", { name: single.name, index: single.index }), {
      title: t("Start stored file"),
      kind: "warning",
      okLabel: t("Start"),
      cancelLabel: t("Cancel"),
    });
    if (!ok) return;
    try {
      await api.ruidaFileStart(session, single.index, single.name);
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const deleteSelected = async () => {
    if (!selected.length || locked) return;
    const picked = files.filter((f) => selected.includes(f.index)).map((f) => ({ index: f.index, name: f.name }));
    if (!picked.length) return;
    const msg = picked.length === 1
      ? t("Delete “{name}” (#{index}) from the controller's memory? This cannot be undone.", { name: picked[0].name, index: picked[0].index })
      : t("Delete {n} selected files from the controller's memory? This cannot be undone.", { n: picked.length });
    const ok = await ask(msg, {
      title: picked.length === 1 ? t("Delete stored file") : t("Delete stored files"),
      kind: "warning",
      okLabel: t("Delete"),
      cancelLabel: t("Cancel"),
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    const req = picked.length === 1
      ? api.ruidaFileDelete(session, picked[0].index, picked[0].name)
      : api.ruidaFileDeleteMany(session, picked);
    req.catch((e) => {
      setError(String(e));
      setBusy(false);
    });
  };

  const deleteAll = async () => {
    if (!files.length || locked) return;
    const ok = await ask(t("Delete all {n} files from the controller's memory? This cannot be undone.", { n: files.length }), {
      title: t("Delete all files"),
      kind: "warning",
      okLabel: t("Delete All"),
      cancelLabel: t("Cancel"),
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    api.ruidaFileDeleteMany(session, files.map((f) => ({ index: f.index, name: f.name }))).catch((e) => {
      setError(String(e));
      setBusy(false);
    });
  };

  return (
    <Section className="ruida-files-section">
      <div className="row">
        <button className="btn small" disabled={locked} onClick={refresh}>
          {busy ? <><span className="spinner" />{t("Refreshing…")}</> : t("Refresh")}
        </button>
        <span className="muted-text">
          {selected.length > 1
            ? t("{sel} of {n} selected", { sel: selected.length, n: files.length })
            : t("{n} files in memory", { n: files.length })}
        </span>
      </div>
      {error && <div className="warning">{error}</div>}
      <div className="ruida-files-list">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>{t("Name")}</th>
              <th className="num">{t("Time")}</th>
            </tr>
          </thead>
          <tbody>
            {!files.length && (
              <tr>
                <td colSpan={3} className="muted-text">{busy ? t("Loading…") : t("No files reported.")}</td>
              </tr>
            )}
            {files.map((f) => (
              <tr key={f.index} className={selected.includes(f.index) ? "on" : ""} onClick={(e) => onRowClick(f, e)}>
                <td className="num">{f.index}</td>
                <td className="mono">{f.name}</td>
                <td className="num mono">{fmtMs(f.timeMs)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="row">
        <button
          className="btn small"
          disabled={!single || single.index > 20 || locked}
          onClick={calcTime}
          title={single && single.index > 20
            ? t("Estimated run time is only available for files #1–#20")
            : t("Ask the controller for the exact estimated run time without running the job")}
        >
          {t("Calc Time")}
        </button>
        <button className="btn small go" disabled={!single || locked} onClick={startFile}>
          {t("Start")}
        </button>
        <span className="spacer" />
        <button className="btn small danger" disabled={!selected.length || locked} onClick={deleteSelected} title={t("Delete selected file(s) (Ctrl+click or Shift+click to select multiple)")}>
          {t("Delete")}
        </button>
        <button className="btn small danger" disabled={!files.length || locked} onClick={deleteAll}>
          {t("Delete All")}
        </button>
      </div>
    </Section>
  );
}
