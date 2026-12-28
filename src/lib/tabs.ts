// Laser tabs: what the tab bar does (CLAUDE.md "Connection numbers and several lasers at once"). The tabs' state is
// kept in store.ts (`addTab`, `switchTab`, `removeTab`, `inTab`); this adds what goes with it: a new tab's laser, a
// series' run that came due, and closing a tab's connection.
import { ask } from "@tauri-apps/plugin-dialog";
import { linkCaps } from "./caps";
import { connectionOf, simulating } from "./connKinds";
import { t } from "./i18n";
import { designName } from "./projectName";
import { addTab, freshTab, getState, inTab, removeTab, switchTab, tabHeld, tabState, toast } from "./store";
import { stopLaser } from "./actions/laser";
import { resumeSeriesIfDue } from "./actions/production";
import { saveOrDrop } from "./actions/project";
import { endConnection } from "./takeLaser";

const busy = () => t("Wait until the job has gone to the laser, then switch tabs.");

/** File ▸ New Tab: an empty design with no laser picked yet (pick one in the Laser pane; the user, 2026-12-08). */
export function newLaserTab(): string | null {
  const id = addTab(freshTab(null, "virtual", ""));
  if (!id) toast(busy(), "info");
  return id;
}

/** Where a laser just added goes: the tab in front, or a new one if a laser is connected there (it stays connected,
 *  with its job and design). False if no tab could be had. */
export const tabForNewLaser = (): boolean => !getState().connected || newLaserTab() !== null;

/** Bring a tab to the front. */
export function goToTab(id: string): boolean {
  if (!switchTab(id)) {
    if (tabHeld()) toast(busy(), "info");
    return false;
  }
  resumeSeriesIfDue();
  return true;
}

/** Why tab `id` can't close now (a job running or on its way), or null. */
export function cantClose(id: string): string | null {
  const ts = tabState(id);
  if (!ts) return null;
  if (ts.progress?.running || ts.upload || ts.framing) return t("A job is running in this tab. Stop it first, then close the tab.");
  return null;
}

/** Why closing tab `id` can't stop what its laser does: the job is still on its way there, or PiLight can't stop that
 *  laser. Null: it can, or there's nothing to stop. */
function cantStop(id: string): string | null {
  const ts = tabState(id);
  if (!ts) return null;
  return ts.upload || linkCaps(ts).controlsOnLaser ? cantClose(id) : null;
}

/** Stop what tab `id`'s laser is doing, if anything, and wait until the laser says it has. False: it hasn't, so the
 *  tab stays, with its Stop button. A TopWisdom takes longest: it goes back to its corner and leaves USB for a moment. */
async function stopped(id: string, wait = 20000): Promise<boolean> {
  if (!cantClose(id)) return true;
  // stopping also cancels a job being got ready, which is the front tab's
  if (tabHeld()) {
    toast(busy(), "info");
    return false;
  }
  await inTab(id, stopLaser);
  for (let waited = 0; tabState(id) && cantClose(id); waited += 50) {
    if (waited >= wait) {
      toast(t("The laser hasn't said that it stopped, so the tab stays open. Check the laser, and stop it there if it's still running."), "error");
      return false;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  return true;
}

/** Close tab `id` (not the last one): its laser is disconnected. The caller asks about unsaved work first. */
export async function closeLaserTab(id: string): Promise<boolean> {
  const why = cantClose(id);
  if (why) {
    toast(why, "error");
    return false;
  }
  const session = tabState(id)?.session ?? 0;
  try {
    if (!removeTab(id)) return false;
  } finally {
    // whatever else goes wrong while it closes, and whether or not it says it's connected: a connection no tab has
    // would keep the laser from connecting anywhere until PiLight is restarted (the user, 2026-12-28)
    if (session && !getState().tabs.includes(id)) await endConnection(session);
  }
  return true;
}

/** Each tab's label: its file (or the LightBurn project it came from, or "Untitled"), its laser, connected / running / % done, unsaved. */
export interface TabLabel {
  id: string;
  file: string;
  laser: string;
  connected: boolean;
  running: boolean;
  /** it's a simulation: nothing burns */
  simulated: boolean;
  /** the laser has the whole job and carries on without PiLight */
  ownJob: boolean;
  /** 0–100 while running */
  pct: number;
  /** the laser reports an alarm */
  alarm: boolean;
  dirty: boolean;
}

export function tabLabels(): TabLabel[] {
  return getState().tabs.map((id) => {
    const ts = tabState(id)!;
    const p = ts.progress;
    return {
      id,
      file: designName(ts) ?? t("Untitled"),
      laser: ts.machine?.name ?? "",
      connected: ts.connected,
      running: !!p?.running,
      simulated: simulating(ts),
      ownJob: linkCaps(ts).upload,
      pct: p?.running && p.total ? Math.min(100, Math.round((100 * p.acked) / p.total)) : 0,
      alarm: ts.connected && /^alarm/i.test(ts.status?.state ?? ""),
      dirty: ts.dirty && (ts.doc.items.length > 0 || ts.pages.length > 1 || !!ts.projectPath),
    };
  });
}


/** Close Tab (its × or File ▸ Close Tab): a running job (it's stopped; the user, 2026-12-28) and unsaved changes are
 *  asked about first; the last tab doesn't close. */
export async function closeTabAsking(id: string): Promise<boolean> {
  const s = getState();
  if (s.tabs.length < 2) return false;
  const why = cantStop(id);
  if (why) {
    toast(why, "error");
    return false;
  }
  // a simulation, or a frame, is simply stopped
  const ts = tabState(id)!;
  if (ts.progress?.running && !ts.framing && !simulating(ts)) {
    const go = await ask(t("A job is running on {laser}. Closing the tab stops the job and disconnects the laser.", { laser: ts.machine?.name ?? t("the laser") }), {
      title: t("Job running"), kind: "warning", okLabel: t("Stop and close"), cancelLabel: t("Keep it running"),
    });
    if (!go) return false;
  }
  const l = tabLabels().find((x) => x.id === id);
  if (l?.dirty) {
    const go = await saveOrDrop(t("{file} has unsaved changes.", { file: l.file }), [id], t("Save and close"), t("Close without saving"));
    if (!go) return false;
  }
  if (!(await stopped(id))) return false;
  return closeLaserTab(id);
}

/** ⌃Tab / ⌃⇧Tab: the next or previous tab, round the end. */
export function nextTab(step: 1 | -1) {
  const { tabs, tabId } = getState();
  if (tabs.length < 2) return;
  goToTab(tabs[(tabs.indexOf(tabId) + step + tabs.length) % tabs.length]);
}

/** A tab for a project being opened: the one in front if it's empty, else a new tab with the
 *  same laser, not connected (the user, 2026-12-22). A project made for a laser on the list then switches to that one.
 *  False if no tab could be had. */
export function tabForOpening(): boolean {
  const s = getState();
  const empty = !s.projectPath && !s.dirty && s.pages.every((p) => (p.id === s.pageId ? s.doc : p.doc).items.length === 0);
  if (empty) return true;
  const c = s.machine ? connectionOf(s.machine) : null;
  return addTab(freshTab(s.machine, c?.kind ?? "virtual", c?.address ?? "")) !== null;
}
