// Checks the panels' layout (src/lib/dock.ts): moving them to a window of their own and back keeps how they're arranged,
// and is remembered; panels can be shown and closed meanwhile; a stored layout that's odd is put right.
// Run with `npm run test-dock` (bundled by esbuild, run by node).
const kept: Record<string, string> = {};
(globalThis as Record<string, unknown>).localStorage = {
  getItem: (k: string) => kept[k] ?? null,
  setItem: (k: string, v: string) => void (kept[k] = v),
  removeItem: (k: string) => void delete kept[k],
};
// an older version's layout: nothing about a window in it
kept["pilight.dock"] = JSON.stringify({ top: { tabs: ["layers"], active: "layers" }, bottom: { tabs: ["laser", "job"], active: "job" }, floating: [], split: 0.5, width: 400 });

const { closePane, dockPane, getLayout, dockWidth, isPaneVisible, openPanes, placeOf, resetLayout, setDetached, setFilesPaneEnabled, setTabsWidth, setWidth, showPane } = await import("../src/lib/dock");

let failed = 0;
let checks = 0;
function check(ok: unknown, what: string) {
  checks++;
  if (!ok) {
    failed++;
    console.error(`✗ ${what}`);
  }
}
const stored = () => JSON.parse(kept["pilight.dock"]);

check(getLayout().detached === false, "an older layout has its panels in the main window");
check(getLayout().width === 400 && getLayout().bottom.active === "job", "an older layout is kept");

const before = JSON.stringify({ ...getLayout(), detached: null });
setDetached(true);
check(getLayout().detached && stored().detached === true, "moved to their own window, and remembered");
check(JSON.stringify({ ...getLayout(), detached: null }) === before, "arranged as they were");

showPane("rotary");
check(placeOf(getLayout(), "rotary") && getLayout().detached, "a panel shown while they're in their own window goes there");
dockPane("job", "top", 0);
check(getLayout().top.tabs[0] === "job" && getLayout().detached, "tabs move between the groups there");
closePane("job");
check(!openPanes(getLayout()).includes("job") && getLayout().detached, "and close there");

setDetached(false);
check(!getLayout().detached && stored().detached === false, "put back, and remembered");
check(openPanes(getLayout()).includes("rotary") && !openPanes(getLayout()).includes("job"), "what changed in their own window stays");

setDetached(true);
resetLayout();
check(!getLayout().detached, "Reset Panel Layout puts them back in the main window");

// the dock is never narrower than its tabs need (the user, 2026-12-20)
setWidth(300);
check(dockWidth(getLayout()) === 300, "narrowed while the tabs fit");
setTabsWidth(395.2);
check(dockWidth(getLayout()) === 396, "a dock left too narrow widens to show its tabs");
setWidth(300);
check(getLayout().width === 396, "and can't be dragged narrower");
setTabsWidth(900);
check(dockWidth(getLayout()) === 560, "with too many tabs it stops at the widest");

// the Layers panel can't be closed, and one closed before comes back; panels reopen in their own group
resetLayout();
closePane("layers");
check(placeOf(getLayout(), "layers") === "top", "the Layers panel can't be closed");
const { sanitize } = await import("../src/lib/dock");
const old = sanitize({ top: { tabs: ["console"], active: "console" }, bottom: { tabs: ["laser"], active: "laser" }, floating: [] });
check(old.top.tabs[0] === "layers" && old.top.tabs.includes("console"), "a layout saved without it gets it back at the top");
closePane("console"); showPane("console");
check(placeOf(getLayout(), "console") === "top", "the Console reopens at the top");
closePane("job"); showPane("job");
check(placeOf(getLayout(), "job") === "bottom", "the Job panel reopens at the bottom");
showPane("printcut");
check(placeOf(getLayout(), "printcut") === "top" && getLayout().top.active === "printcut", "Print & Cut opens at the top");

// Ruida-only Files panel: hidden for other lasers, restored in place when enabled
check(!openPanes(getLayout()).includes("files") && placeOf(getLayout(), "files") === null, "Files pane is hidden on non-Ruida lasers");
setFilesPaneEnabled(true);
check(openPanes(getLayout()).includes("files") && placeOf(getLayout(), "files") === "bottom", "Files pane appears for Ruida lasers");
check(!isPaneVisible(getLayout(), "files"), "Files pane is not visible while another tab is active");
showPane("files");
check(isPaneVisible(getLayout(), "files"), "Files pane becomes visible when activated");
setFilesPaneEnabled(false);
check(!openPanes(getLayout()).includes("files") && !isPaneVisible(getLayout(), "files"), "switching away from Ruida hides Files pane again");
setFilesPaneEnabled(true);
check(openPanes(getLayout()).includes("files"), "switching back to Ruida restores Files pane");

// Ruida LightBurn-style Send filename helpers
const { sanitizeRuidaName, projectRuidaName, incrementRuidaName, defaultRuidaSendName, loadLastRuidaSendName, saveLastRuidaSendName } = await import("../src/lib/ruidaSendName");
check(sanitizeRuidaName("Diseño_final 01.pl") === "DISENO_F", "sanitize strips accents, spaces, and clamps to 8 ASCII chars");
check(projectRuidaName("/home/user/Caja_Madera.pilight", null) === "CAJA_MAD", "project name strips directory and extension");
check(projectRuidaName(null, "molde1.lbrn2") === "MOLDE1", "fallback to projectName when no projectPath");
check(projectRuidaName(null, null) === "", "empty when no project is open");
check(incrementRuidaName("JOB1") === "JOB2", "increments trailing number");
check(incrementRuidaName("JOB09") === "JOB10", "preserves zero padding on rollover");
check(incrementRuidaName("JOB007") === "JOB008", "preserves multi-digit zero padding");
check(incrementRuidaName("ABCDEFG9") === "ABCDEF10", "trims prefix to stay within 8 chars on rollover");
check(incrementRuidaName("V1_TEST") === "V2_TEST", "increments embedded number when no trailing digits");
check(incrementRuidaName("A1_B9") === "A1_B10", "increments last numeric group when multiple numbers exist");
check(incrementRuidaName("CAJA") === "CAJA", "leaves names without numbers unchanged");
check(incrementRuidaName("99999999") === "00000001", "wraps 8-digit overflow cleanly within 8 chars");
check(defaultRuidaSendName({ lastSent: "", projectPath: "/tmp/molde1.pilight", projectName: null, autoIncrement: true }) === "MOLDE1", "first send suggests open project name without pre-incrementing");
check(defaultRuidaSendName({ lastSent: "MOLDE1", projectPath: "/tmp/other.pilight", projectName: null, autoIncrement: false }) === "MOLDE1", "remembers last sent name when auto-increment is off");
check(defaultRuidaSendName({ lastSent: "MOLDE1", projectPath: "/tmp/other.pilight", projectName: null, autoIncrement: true }) === "MOLDE2", "auto-increments last sent name when enabled");
saveLastRuidaSendName("test01");
check(loadLastRuidaSendName() === "TEST01", "persists and reloads sanitized last sent name");
saveLastRuidaSendName("");
check(loadLastRuidaSendName() === "TEST01", "empty save does not overwrite stored last sent name");

// the Macros toolbar (PiLight#211)
{
  const T = await import("../src/lib/toolbars"), M = await import("../src/lib/macros"), icons = (await import("../src/lib/icons.json")).default as Record<string, unknown>;
  T.resetToolbars();
  check(!T.isShown(T.getToolbars(), "macros") && !T.isShown(T.sanitizeToolbars({ rows: [["file"]], known: ["file"] }), "macros"), "macros are hidden until they're asked for");
  const rows = T.getToolbars().rows.length;
  T.toggleToolbar("macros");
  check(T.getToolbars().rows[rows].join() === "macros" && T.isShown(T.sanitizeToolbars(JSON.parse(localStorage.getItem("pilight.toolbars")!)), "macros"), "then on a row of their own, and remembered");
  T.toggleToolbar("macros");
  check(T.getToolbars().rows.length === rows, "and hidden again");
  check(M.MACRO_ICONS.every((i) => icons[`macro.${i}`]), "every picture is there");
  check([...M.DEFAULT_MACROS, ...M.STARTERS, ...M.MARLIN_STARTERS, ...M.SMOOTHIE_STARTERS].every((m) => M.macroIcon(m)), "every ready-made macro has one");
  check(!M.macroIcon({ name: "a", gcode: "M8", icon: "" }) && M.macroIcon({ name: "a", gcode: "G4 P1", icon: "star" }) === "star" && !M.macroIcon({ name: "a", gcode: "G4 P1" }), "the chosen one, or the name");
}

console.log(failed ? `${failed} of ${checks} dock checks failed` : `${checks} dock checks passed`);
process.exit(failed ? 1 : 0);
