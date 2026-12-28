// Filename helpers for Ruida's LightBurn-style Send workflow (max 8 ASCII chars,
// remember last used name, fall back to open project name, and optional auto-increment).

const LAST_SEND_KEY = "pilight.ruidaLastSendName";

/** Normalize to Ruida controller filename rules: max 8 uppercase ASCII chars (A–Z, 0–9, _, -). */
export function sanitizeRuidaName(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, "")
    .slice(0, 8);
}

/** Extract a sanitized Ruida filename from the open project's path or name (without extension). */
export function projectRuidaName(projectPath: string | null, projectName: string | null): string {
  const raw = projectPath?.split(/[\\/]/).pop() ?? projectName ?? "";
  if (!raw) return "";
  return sanitizeRuidaName(raw.replace(/\.[^.]+$/, ""));
}

/** If `name` contains a number, add 1 to its last numeric group while preserving zero-padding and the 8-char limit. */
export function incrementRuidaName(name: string): string {
  const clean = sanitizeRuidaName(name);
  const m = /^(.*?)(\d+)([^\d]*)$/.exec(clean);
  if (!m) return clean;
  let [, prefix, digits, suffix] = m;
  let nextStr = String(Number(digits) + 1).padStart(digits.length, "0");
  if (nextStr.length > 8) nextStr = "00000001";
  const extra = prefix.length + nextStr.length + suffix.length - 8;
  if (extra > 0) {
    const cutPrefix = Math.min(prefix.length, extra);
    prefix = prefix.slice(0, prefix.length - cutPrefix);
    const rem = extra - cutPrefix;
    if (rem > 0) suffix = suffix.slice(0, Math.max(0, suffix.length - rem));
  }
  return prefix + nextStr + suffix;
}

/** Compute the default filename proposed by Send (or used directly on Shift+click). */
export function defaultRuidaSendName(opts: {
  lastSent: string;
  projectPath: string | null;
  projectName: string | null;
  autoIncrement: boolean;
}): string {
  const prev = sanitizeRuidaName(opts.lastSent);
  if (prev) return opts.autoIncrement ? incrementRuidaName(prev) : prev;
  return projectRuidaName(opts.projectPath, opts.projectName);
}

export function loadLastRuidaSendName(): string {
  try {
    return sanitizeRuidaName(localStorage.getItem(LAST_SEND_KEY) ?? "");
  } catch {
    return "";
  }
}

export function saveLastRuidaSendName(name: string): void {
  const clean = sanitizeRuidaName(name);
  if (!clean) return;
  try {
    localStorage.setItem(LAST_SEND_KEY, clean);
  } catch {
    /* ignore storage errors */
  }
}
