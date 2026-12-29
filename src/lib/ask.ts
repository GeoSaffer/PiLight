// Ask PiLight (PiLight#44): the prompt line in the toolbar. What the user types goes to the AI service they connected in
// Preferences ▸ AI Assistant; Rust (src-tauri/src/ai.rs) talks to it and runs its tools, which come back here as
// `mcp-call` events with `line` set (mcp.ts), so they're the same tools, with the same limits, as for other assistants:
// nothing it does can start the laser. The toolbar isn't there until a service is connected.
import { useSyncExternalStore } from "react";
import { api } from "./api";
import { t } from "./i18n";
import { getPrefs, type Prefs } from "./prefs";
import { getState, undoTo } from "./store";
import type { Doc } from "./types";

export interface AiService { id: string; name: string; url: string; /** picked when it's connected, if the service has it */ model?: string; /** where the user gets a key ("" = none needed) */ keys: string; /** on the user's own computer */ own?: boolean }
export const AI_SERVICES: AiService[] = [
  { id: "claude", name: "Claude", url: "https://api.anthropic.com/v1", model: "claude-opus-5-6", keys: "https://platform.claude.com/keys/api-keys" },
  { id: "openai", name: "OpenAI", url: "https://api.openai.com/v1", keys: "https://platform.openai.com/api-keys" },
  { id: "gemini", name: "Google Gemini", url: "https://generativelanguage.googleapis.com/v1beta/openai", keys: "https://aistudio.google.com/apikey" },
  { id: "deepseek", name: "DeepSeek", url: "https://api.deepseek.com", keys: "https://platform.deepseek.com/api_keys" },
  { id: "ollama", name: "Ollama", url: "http://localhost:11434/v1", keys: "", own: true },
  { id: "lmstudio", name: "LM Studio", url: "http://localhost:1234/v1", keys: "", own: true },
];
/** The service's address: its own, or the one the user typed */
export const aiUrl = (p: Pick<Prefs, "aiService" | "aiUrl">) => AI_SERVICES.find((s) => s.id === p.aiService)?.url ?? (p.aiService === "other" ? p.aiUrl.trim() : "");
/** Connected: there's a service, and a model to ask */
export const aiReady = (p: Pick<Prefs, "aiService" | "aiUrl" | "aiModel">) => !!aiUrl(p) && !!p.aiModel;
/** The model to start with: the one in use if the service has it, else its usual one, else the only one there is */
export const pickModel = (list: string[], now: string, usual?: string) => (list.includes(now) ? now : usual && list.includes(usual) ? usual : list.length === 1 ? list[0] : "");

export interface Asked {
  id: number;
  question: string;
  running: boolean;
  /** what it's doing: the last tool's name */
  step: string;
  steps: number;
  answer: string;
  error: string;
  tokens: number;
  /** it was a long conversation: the next request starts a new one */
  long: boolean;
  /** the design before and after, for Undo */
  before: Doc;
  after: Doc | null;
  tab: string;
}

let now: Asked | null = null;
let open = false;
let fresh = true;
let last = Date.now();
const subs = new Set<() => void>();
let snap: { asked: Asked | null; open: boolean } = { asked: null, open: false };
const tell = () => { snap = { asked: now, open }; subs.forEach((f) => f()); };
export const useAsk = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => snap);
const change = (id: number, p: Partial<Asked>) => { if (now?.id === id) { now = { ...now, ...p }; tell(); } };

/** Send what was typed. False: nothing to send, or it's still busy with the last one. */
export async function askPiLight(text: string): Promise<boolean> {
  const p = getPrefs();
  const question = text.trim();
  if (!question || now?.running || !aiReady(p)) return false;
  const s = getState();
  // a new number every time, also after the page is loaded again (Rust remembers the one it's working on)
  const id = (last = Math.max(last + 1, Date.now()));
  // another design: what was said before isn't about this one
  const start = fresh || now?.tab !== s.tabId;
  now = { id, question, running: true, step: "", steps: 0, answer: "", error: "", tokens: 0, long: false, before: s.doc, after: null, tab: s.tabId };
  open = true;
  fresh = false;
  tell();
  try {
    const r = await api.aiAsk(id, aiUrl(p), p.aiModel, question, start);
    change(id, { running: false, answer: r.text || t("Done."), tokens: r.tokens, long: r.long, after: getState().doc });
  } catch (e) {
    const said = String(e);
    // stopped by the user: stopAsking has said so already
    if (said !== "stopped") change(id, { running: false, error: said, after: getState().doc });
  }
  return true;
}

export function stopAsking() {
  if (!now?.running) return;
  api.aiStop(now.id).catch(() => {});
  change(now.id, { running: false, answer: t("Stopped."), after: getState().doc });
}
export function closeAsk() { open = false; tell(); }
export function showAsk() { if (now && !open) { open = true; tell(); } }
/** The box's × (the user, 2026-12-27): closes it and forgets what was said, so the next request starts a new conversation.
 *  One still at work goes on, and clicking in the line shows it again. */
export function endTalk() { if (!now?.running) now = null; open = false; fresh = true; tell(); }

/** The request changed the design, and nothing else has since */
export const canUndoAsk = (a: Asked, s: { doc: Doc; tabId: string }) => !a.running && !!a.after && a.after !== a.before && s.doc === a.after && s.tabId === a.tab;
export function undoAsk() {
  if (now && canUndoAsk(now, getState()) && undoTo(now.before)) change(now.id, { after: null });
}

/** One of its tools is about to run (mcp.ts): only for the request the user is waiting for, on the design it was about. */
export function askStep(title: string) {
  if (!now?.running) throw new Error("The user stopped this request.");
  if (getState().tabId !== now.tab) throw new Error("The user has gone to another tab, so nothing was changed. Tell them to go back to the design's tab and ask again.");
  change(now.id, { step: title, steps: now.steps + 1 });
}
