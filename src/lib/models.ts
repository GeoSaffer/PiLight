// Models that look at photos: what a photo shows ("subject": a Mac finds that by itself), and how near each place in it is
// ("depth"). PiLight downloads each once, after asking (src-tauri/src/models.rs, src/ui/ModelDialog.tsx).
import { invoke } from "@tauri-apps/api/core";
import { getState, setState } from "./store";

export type ModelKind = "subject" | "depth";

/** "Not now" holds until PiLight starts again: a window that needs the model says so by itself */
const declined = new Set<ModelKind>();
const asking = new Map<ModelKind, Promise<boolean>>();
let answer: ((yes: boolean) => void) | null = null;

/** Can PiLight do this? Asks to download the model if that's all it takes. */
export async function modelReady(kind: ModelKind): Promise<boolean> {
  const has = await invoke<"ready" | "model" | "no">("model_state", { kind }).catch(() => "no");
  if (has !== "model") return has === "ready";
  if (declined.has(kind)) return false;
  if (!asking.has(kind)) {
    // one question at a time
    const before = [...asking.values()];
    asking.set(kind, Promise.all(before)
      .then(() => new Promise<boolean>((done) => { answer = done; setState({ modelAsked: kind }); }))
      .finally(() => { asking.delete(kind); }));
  }
  return asking.get(kind)!;
}

/** The dialog's answer: the model is there, or not now */
export function modelAnswer(there: boolean) {
  const kind = getState().modelAsked;
  if (!kind) return;
  if (!there) declined.add(kind);
  setState({ modelAsked: null });
  answer?.(there);
  answer = null;
}
