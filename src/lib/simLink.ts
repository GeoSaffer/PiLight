// The Virtual Laser runs in a window of its own ("sim"), loading
// the same page in sim mode. Laser events from Rust reach both windows; this
// file passes over what only the main window knows: the tabs' simulated lasers, with
// their job outlines and layer speeds. Main side: initSimLink / openSimWindow.
// Sim side: joinSimLink / requestPreview.
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { emitTo, listen } from "@tauri-apps/api/event";
import { api, events } from "./api";
import { getState, setState, subscribeStore, tabState, type AppState, type TabState } from "./store";
import { simulating } from "./connKinds";
import { crystalOn, type Crystal } from "./crystal";
import type { SimFrame } from "./simFrame";
import type { SimTurn } from "./rotarySim";
import type { Doc, Layer, Machine, Output } from "./types";
import { pageArea, type PageArea } from "./workArea";

/** The crystal an Inner Engraving page is for, as it stands on the laser. */
export interface SimCrystal extends Crystal {
  /** its dots are kept under this one (Rust `crystal_points`) */
  imageId: string;
  /** its middle in the design, mm, and how it's turned and mirrored */
  x: number;
  y: number;
  turned: number;
  flipX: boolean;
  flipY: boolean;
  /** what the lens reaches */
  area: PageArea;
}
const asSim = new WeakMap<object, { m: Machine; c: SimCrystal }>();
/** The same one back while neither the crystal nor the laser changed, so nothing is sent again */
function simCrystal(doc: Doc, m: Machine): SimCrystal | null {
  const it = crystalOn(doc);
  if (!it) return null;
  const had = asSim.get(it);
  if (had?.m === m) return had.c;
  const c = { ...it.crystal, imageId: it.imageId, x: it.x + it.w / 2, y: it.y + it.h / 2, turned: it.rotation ?? 0, flipX: !!it.flipX, flipY: !!it.flipY, area: pageArea(m, doc) };
  asSim.set(it, { m, c });
  return c;
}

/** One tab's virtual laser, as the virtual laser window needs it. */
interface SimLaser {
  tab: string;
  machine: Machine;
  connected: boolean;
  /** the laser's connection number: its burns and status come with it */
  session: number;
  /** the generated job: just the outline the virtual laser draws */
  output: Pick<Output, "preview" | "layerIds"> | null;
  layers: Layer[];
  /** what's engraved is inside this */
  crystal: SimCrystal | null;
  /** how many times faster than real time it runs */
  speed: number;
  /** the frame it's tracing */
  frame: SimFrame | null;
  /** Test rotation */
  turn: SimTurn | null;
}

interface SimSync {
  /** the tabs the window keeps (each with its machine and burns), and the one it shows */
  tabs: string[];
  shown: string | null;
  /** those that changed since the last sync */
  changed: SimLaser[];
}

/** This window is the virtual laser's (Tauri window "sim"). */
export const isSimWindow = () => {
  try {
    return getCurrentWindow().label === "sim";
  } catch {
    return false; // not in Tauri (plain browser)
  }
};

// ---------------------------------------------------------------- main window

let simReady = false;
/** The tabs whose simulated laser has the window open: from simulating, Start or View ▸ Virtual Laser, until the user
 *  closes it there (it's hidden, and keeps its burns) or stops simulating */
const open = new Set<string>();
/** The lasers simulated a moment ago, to see one stop */
let wasLive: string[] = [];
/** The window is meant to be showing */
let visible = false;
let readyWaiters: (() => void)[] = [];

/** The tabs the window keeps, with what they burned: those being simulated (each takes a good deal of memory) */
const kept = new Set<string>();

const tabNow = (id: string): TabState | undefined => (id === getState().tabId ? getState() : tabState(id));
const isLive = (id: string) => { const s = tabNow(id); return !!s?.machine && simulating(s); };

/** The tab whose laser the window shows: the one in front, if its laser is being simulated and the window is open there. Otherwise
 *  null, and the window is hidden (the user, 2026-12-12); a job in a tab at the back goes on burning there, unseen. */
export function simTab(): string | null {
  const { tabId } = getState();
  return open.has(tabId) && isLive(tabId) ? tabId : null;
}

/** The window is opened for the tab in front, or closed there. */
export const setSimOpen = (on: boolean) => void (on ? open.add(getState().tabId) : open.delete(getState().tabId));

function simTabs(): { shown: string | null; lasers: SimLaser[] } {
  const shown = simTab();
  const { tabs } = getState();
  for (const id of tabs) if (isLive(id)) kept.add(id);
  for (const id of kept) if (!tabs.includes(id) || !isLive(id)) kept.delete(id);
  return {
    shown,
    lasers: [...kept].map((tab) => {
      const s = tabNow(tab)!;
      return { tab, machine: s.machine!, connected: s.connected, session: s.session, output: s.output, layers: s.doc.layers, crystal: simCrystal(s.doc, s.machine!), speed: s.simSpeed, frame: s.connected ? s.simFrame : null, turn: s.connected ? s.simTurn : null };
    }),
  };
}

/** Messages to the window go one after another: sent at once they can arrive in another order, and an older "nothing to
 *  show" after the new laser left the window empty (2026-12-12). */
let sending: Promise<unknown> = Promise.resolve();
const toSim = (event: string, payload: unknown) => {
  sending = sending.then(() => emitTo("sim", event, payload)).catch(() => {});
};

/** Moves of a job's outline in one message: macOS's web view takes no message of a million of them, and the window stayed
 *  empty (the user, 2026-12-31). A longer outline follows in pieces. */
const PIECE = 100_000;
interface Piece { tab: string; first: boolean; moves: number[][]; last: string[] | null }
type Outline = SimLaser["output"];
/** The outline as the first message has it: empty for a crystal, whose dots the window draws by itself */
const inFirst = (l: SimLaser): Outline => (!l.output ? null : l.crystal ? { preview: [], layerIds: [] } : l.output.preview.length > PIECE ? null : { preview: l.output.preview, layerIds: l.output.layerIds });

/** What the window was last sent */
let sent: ReturnType<typeof simTabs> = { shown: null, lasers: [] };

/** Send what changed (everything, to a window that just opened). */
function push(all = false) {
  if (!simReady) return;
  const now = simTabs();
  const before = new Map(all ? [] : sent.lasers.map((l) => [l.tab, l]));
  const changed = now.lasers.filter((l) => {
    const b = before.get(l.tab);
    return !b || (Object.keys(l) as (keyof SimLaser)[]).some((k) => l[k] !== b[k]);
  });
  if (!all && !changed.length && now.shown === sent.shown && now.lasers.length === sent.lasers.length) return;
  sent = now;
  const sync: SimSync = {
    tabs: now.lasers.map((l) => l.tab),
    shown: now.shown,
    changed: changed.map((l) => ({ ...l, output: inFirst(l) })),
  };
  toSim("sim-sync", sync);
  for (const l of changed) {
    if (!l.output || inFirst(l)) continue;
    const { preview, layerIds } = l.output;
    for (let i = 0; i < preview.length; i += PIECE) {
      toSim("sim-outline", { tab: l.tab, first: !i, moves: preview.slice(i, i + PIECE), last: i + PIECE >= preview.length ? layerIds : null } satisfies Piece);
    }
  }
}

/** Main window: keep an open virtual laser window up to date. Returns the clean-up. */
export function initSimLink(generate: () => Promise<Output | null>): () => void {
  const unsubs: Promise<() => void>[] = [
    listen("sim-ready", () => {
      simReady = true;
      push(true);
      readyWaiters.forEach((f) => f());
      readyWaiters = [];
    }),
    listen("sim-gone", () => { simReady = false; kept.clear(); }),
    listen("sim-closed", () => { setSimOpen(false); visible = false; push(); }),
    // its speed slider (the window shows only the front tab's)
    listen<{ tab: string; speed: number }>("sim-speed", (e) => {
      const { tab, speed } = e.payload;
      if (tab !== getState().tabId) return;
      setState({ simSpeed: speed });
      api.setSimSpeed(speed, getState().session).catch(() => {});
    }),
    // the virtual laser's Instant preview: generate here, where the design is (the window shows only the front tab's)
    listen<string>("sim-preview", async (e) => {
      const out = e.payload === getState().tabId ? await generate().catch(() => null) : null;
      push();
      toSim("sim-preview-done", !!out);
    }),
  ];
  const stop = subscribeStore(() => {
    // a simulation ended: its window goes too
    const live = getState().tabs.filter(isLive);
    for (const id of wasLive) if (!live.includes(id)) open.delete(id);
    wasLive = live;
    push();
    // the window comes and goes with its tab
    const now = simTab() !== null;
    if (now === visible) return;
    visible = now;
    invoke("set_sim_visible", { visible }).catch(() => {});
  });
  return () => {
    stop();
    unsubs.forEach((p) => p.then((u) => u()));
  };
}

/** Open the virtual laser window for the tab in front (or bring it forward); resolves once it's listening. */
export async function openSimWindow(): Promise<void> {
  setSimOpen(true);
  visible = simTab() !== null;
  push();
  const ready = simReady
    ? Promise.resolve()
    : new Promise<void>((res) => {
        readyWaiters.push(res);
        setTimeout(res, 8000); // don't hold a job up forever if the window never says hello
      });
  await invoke("open_sim_window");
  await ready;
  await sending; // the job's outline too: a rotary's burns are placed by it
}

// ---------------------------------------------------------------- virtual laser window

/** Virtual laser window: one tab's laser, what it's doing, and who draws it (kept out of React state for speed). */
export interface SimSource extends SimLaser {
  status: AppState["status"];
  /** called with the burns as they come */
  onBurns: Set<(segs: number[][]) => void>;
  /** called when the job changed */
  onOutput: Set<() => void>;
}

/** Virtual laser window: mirror the tabs' virtual lasers and follow their events. `show` gets them after every
 *  change, with the tab to show. */
export function joinSimLink(show: (lasers: SimSource[], shown: string | null) => void): () => void {
  let lasers: SimSource[] = [];
  const pieces = new Map<string, number[][]>();
  const of = (sid: number) => (sid ? lasers.find((l) => l.session === sid) : undefined);
  const unsubs: Promise<() => void>[] = [
    listen<SimSync>("sim-sync", (e) => {
      const { tabs, shown, changed } = e.payload;
      for (const c of changed) {
        const l = lasers.find((x) => x.tab === c.tab);
        if (!l) {
          lasers.push({ ...c, status: null, onBurns: new Set(), onOutput: new Set() });
          continue;
        }
        if (c.session !== l.session || !c.connected) l.status = null;
        Object.assign(l, c);
        l.onOutput.forEach((f) => f());
      }
      lasers = lasers.filter((l) => tabs.includes(l.tab));
      show([...lasers], shown);
    }),
    listen<Piece>("sim-outline", (e) => {
      const { tab, first, moves, last } = e.payload, l = lasers.find((x) => x.tab === tab);
      if (!l) return;
      const all = first ? [] : pieces.get(tab) ?? [];
      for (const m of moves) all.push(m);
      if (!last) return void pieces.set(tab, all);
      pieces.delete(tab);
      l.output = { preview: all, layerIds: last };
      l.onOutput.forEach((f) => f());
    }),
    // the lasers' own events reach this window directly
    events.status((status, sid) => { const l = of(sid); if (l) l.status = status; }),
    events.burns((b, sid) => of(sid)?.onBurns.forEach((f) => f(b))),
    events.closed((sid) => { const l = of(sid); if (l) l.status = null; }),
  ];
  // say hello once listening, so the main window sends what it has
  Promise.all(unsubs).then(() => emitTo("main", "sim-ready").catch(() => {}));
  const bye = () => { emitTo("main", "sim-gone").catch(() => {}); };
  window.addEventListener("beforeunload", bye);
  return () => {
    window.removeEventListener("beforeunload", bye);
    unsubs.forEach((p) => p.then((u) => u()));
  };
}

/** Virtual laser window: run this laser so many times faster than real time. */
export const setSpeed = (tab: string, speed: number) => void emitTo("main", "sim-speed", { tab, speed }).catch(() => {});

/** Virtual laser window: have the main window generate this laser's job; false if there's none. */
export async function requestPreview(tab: string): Promise<boolean> {
  // listening before asking, so a quick answer isn't missed
  let stop: Promise<() => void> = Promise.resolve(() => {});
  const done = new Promise<boolean>((res) => {
    stop = listen<boolean>("sim-preview-done", (e) => res(e.payload));
  });
  await stop;
  await emitTo("main", "sim-preview", tab);
  const ok = await done; // the sync carrying the new job arrives just before this
  stop.then((u) => u());
  return ok;
}
