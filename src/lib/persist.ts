// A useState that remembers its value between sessions (localStorage), for the tick boxes and
// options of dialogs and tools: once you set one, it stays that way next time.
import { useCallback, useState } from "react";

const PREFIX = "pilight.opt.";

export function readPersisted<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (raw == null) return fallback;
    const v = JSON.parse(raw);
    return typeof v === typeof fallback || fallback == null ? (v as T) : fallback;
  } catch { return fallback; }
}

export function writePersisted<T>(key: string, value: T): void {
  try { localStorage.setItem(PREFIX + key, JSON.stringify(value)); } catch { /* not remembered */ }
}

export function usePersistentState<T>(key: string, initial: T): [T, (v: T | ((p: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => readPersisted(key, initial));
  const set = useCallback((next: T | ((p: T) => T)) => {
    setValue((prev) => {
      const v = typeof next === "function" ? (next as (p: T) => T)(prev) : next;
      writePersisted(key, v);
      return v;
    });
  }, [key]);
  return [value, set];
}
