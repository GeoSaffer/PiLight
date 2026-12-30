// What a photo shows: a Mac finds it by itself. On Windows and Linux PiLight needs a model for it, downloaded once after asking
// (src-tauri/src/finder.rs, src/ui/SubjectModelDialog.tsx).
import { invoke } from "@tauri-apps/api/core";
import { getState, setState } from "./store";

/** its size, MB */
export const MODEL_MB = 51;
/** "Not now" holds until PiLight starts again: a window that needs the model says so by itself */
let declined = false;
let asking: Promise<boolean> | null = null;
let answer: ((yes: boolean) => void) | null = null;

/** Can PiLight find a photo's subject? Asks to download the model if that's all it takes. */
export async function subjectReady(): Promise<boolean> {
  const has = await invoke<"ready" | "model" | "no">("subject_finder").catch(() => "no");
  if (has !== "model") return has === "ready";
  if (declined) return false;
  asking ??= new Promise<boolean>((done) => { answer = done; setState({ subjectModelOpen: true }); }).finally(() => { asking = null; });
  return asking;
}

/** The dialog's answer: the model is there, or not now */
export function subjectModelAnswer(there: boolean) {
  if (!getState().subjectModelOpen) return;
  declined = !there;
  setState({ subjectModelOpen: false });
  answer?.(there);
  answer = null;
}
