// Box Maker geometry checks: npm run test-box
import { boxLabels, type BoxModel } from "../src/lib/boxLabels";
import { DEFAULT_BOX, makeBox, type Panel } from "../src/lib/boxMaker";
import { DEFAULT_CURVED, makeCurvedBox, type CurvedParams } from "../src/lib/curvedBox";
import { DEFAULT_HEX, makeHexBox } from "../src/lib/hexBox";

let bad = 0, n = 0;
const ok = (c: boolean, what: string) => { n++; if (!c) { bad++; console.log("FAIL " + what); } };
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;

function checkPanel(p: Panel, what: string) {
  ok(p.paths.length >= 1, what + ": has an outline");
  const pts = p.paths[0].pts;
  ok(p.paths[0].closed, what + ": closed");
  ok(pts.every((q) => Number.isFinite(q.x) && Number.isFinite(q.y)), what + ": finite points");
  const xs = pts.map((q) => q.x), ys = pts.map((q) => q.y);
  ok(Math.min(...xs) >= -1e-6 && Math.max(...xs) <= p.w + 1e-6, what + ": inside width " + p.w);
  ok(Math.min(...ys) >= -1e-6 && Math.max(...ys) <= p.h + 1e-6, what + ": inside height " + p.h);
  ok(Math.min(...xs) <= 1e-6 && Math.max(...xs) >= p.w - 1e-6, what + ": reaches both sides");
  ok(Math.min(...ys) <= 1e-6 && Math.max(...ys) >= p.h - 0.35, what + ": reaches top/bottom");
  for (let i = 1; i < pts.length; i++) {
    if (Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y) < 1e-9) { ok(false, what + ": no repeated points"); break; }
  }
}

// Rectangular box still works
const box = makeBox(DEFAULT_BOX);
ok(box.panels.length === 5, "default box: 5 panels");
box.panels.forEach((pn, i) => checkPanel(pn, "box panel " + i));

// Hex box: open top = hex bottom + 6 identical walls
const side = DEFAULT_HEX.across / Math.sqrt(3);
const hex = makeHexBox(DEFAULT_HEX);
ok(hex.panels.length === 7, "open hex: 7 panels (bottom + 6 walls)");
ok(near(hex.panels[0].w, 2 * side) && near(hex.panels[0].h, DEFAULT_HEX.across), "hex bottom is 2s wide (across corners) by across flats");
hex.panels.forEach((pn, i) => checkPanel(pn, "hex panel " + i));
ok(hex.panels.slice(1).every((pn) => near(pn.w, side) && near(pn.h, DEFAULT_HEX.height)), "six walls are side x height");
const wall0 = JSON.stringify(hex.panels[1].paths[0].pts);
ok(hex.panels.slice(1).every((pn) => JSON.stringify(pn.paths[0].pts) === wall0), "all six walls are identical");
ok(near(hex.outer.across, DEFAULT_HEX.across) && near(hex.outer.corners, 2 * side), "outer across flats and corners");
ok(near(hex.inner.across, DEFAULT_HEX.across - 2 * DEFAULT_HEX.thickness), "inside across flats");

// Hex box: fitted lid and inside dimensions round-trip
const h2 = makeHexBox({ ...DEFAULT_HEX, across: 100, height: 50, inside: true, closedTop: true });
ok(h2.panels.length === 8, "closed hex: 8 panels (bottom + 6 walls + lid)");
ok(near(h2.outer.across, 106) && near(h2.outer.height, 56), "inside sizes add 2t (height 2t with lid)");
ok(near(h2.inner.across, 100) && near(h2.inner.height, 50), "inside sizes come back");
ok(h2.panels[0].name !== h2.panels[1].name && h2.panels[2].name !== h2.panels[3].name, "panels have distinct names");
const honey = makeHexBox({ ...DEFAULT_HEX, thickness: 3, finger: 2 });
ok(honey.warnings.some((w) => w.includes("fragile")), "thin fingers warn");

// Manual finger counts: fewer fingers -> fewer outline points; even counts round up with a warning
const bManual = makeBox({ ...DEFAULT_BOX, fingerCountW: 5, fingerCountD: 3, fingerCountH: 3 });
ok(bManual.panels[0].paths[0].pts.length < box.panels[0].paths[0].pts.length, "manual finger counts change the outline");
const bEven = makeBox({ ...DEFAULT_BOX, fingerCountW: 4 });
const bOdd = makeBox({ ...DEFAULT_BOX, fingerCountW: 5 });
ok(JSON.stringify(bEven.panels[0].paths[0].pts) === JSON.stringify(bOdd.panels[0].paths[0].pts), "even count rounds to the next odd");
ok(bEven.warnings.some((w) => w.includes("odd")), "even count warns");
ok(bManual.warnings.length === 0, "reasonable manual counts do not warn");
const bFragile = makeBox({ ...DEFAULT_BOX, fingerCountW: 99 });
ok(bFragile.warnings.some((w) => w.includes("fragile")), "too many manual fingers warn");
const bManualThin = makeBox({ ...DEFAULT_BOX, finger: 1, fingerCountW: 5, fingerCountD: 3, fingerCountH: 3 });
ok(bManualThin.warnings.every((w) => !w.includes("fragile")), "manual counts ignore the unused auto finger width");

// Lid hole: fitted and sliding, centered, and refused when too big
const circle = (pts: { x: number; y: number }[]) => {
  const xs = pts.map((q) => q.x), ys = pts.map((q) => q.y);
  return { cx: (Math.min(...xs) + Math.max(...xs)) / 2, cy: (Math.min(...ys) + Math.max(...ys)) / 2, r: (Math.max(...xs) - Math.min(...xs)) / 2 };
};
const bHole = makeBox({ ...DEFAULT_BOX, closedTop: true, lidHole: 10 });
ok(bHole.panels[1].paths.length === 2, "fitted lid gets a hole path");
const c1 = circle(bHole.panels[1].paths[1].pts);
ok(near(c1.cx, 60, 1e-6) && near(c1.cy, 40, 1e-6) && near(c1.r, 5, 1e-6), "fitted lid hole is centered with diameter 10");
const bSlide = makeBox({ ...DEFAULT_BOX, slidingLid: true, lidHole: 8 });
const slide = bSlide.panels.find((pn) => pn.name.toLowerCase().includes("sliding lid"))!;
ok(!!slide && slide.paths.length === 2, "sliding lid gets a hole path");
ok(slide.paths[0].pts.length > 0 && Math.min(...slide.paths[0].pts.map((q) => q.x)) >= -1e-6, "sliding lid hole inside lid");
const bBig = makeBox({ ...DEFAULT_BOX, closedTop: true, lidHole: 1000 });
ok(bBig.warnings.some((w) => w.includes("too big")) && bBig.panels[1].paths.length === 1, "too-big lid hole is refused with a warning");
ok(box.panels[0].paths.length === 1, "bottom gets no hole");

// Hex: manual counts and centred lid hole
const hManual = makeHexBox({ ...DEFAULT_HEX, fingerCountSide: 5, fingerCountH: 3 });
ok(hManual.panels[1].paths[0].pts.length < hex.panels[1].paths[0].pts.length, "hex manual finger counts change walls");
const hEven = makeHexBox({ ...DEFAULT_HEX, fingerCountSide: 4 });
const hOdd = makeHexBox({ ...DEFAULT_HEX, fingerCountSide: 5 });
ok(JSON.stringify(hEven.panels[0].paths[0].pts) === JSON.stringify(hOdd.panels[0].paths[0].pts), "hex even count rounds to odd");
ok(hEven.warnings.some((w) => w.includes("odd")), "hex even count warns");
const hHole = makeHexBox({ ...DEFAULT_HEX, closedTop: true, lidHole: 12 });
ok(hHole.panels[0].paths.length === 1, "hex bottom gets no hole");
ok(hHole.panels[1].paths.length === 2, "hex lid gets a hole path");
const hc = circle(hHole.panels[1].paths[1].pts);
ok(near(hc.cx, side, 1e-6) && near(hc.cy, DEFAULT_HEX.across / 2, 1e-6) && near(hc.r, 6, 1e-6), "hex lid hole is centered with diameter 12");
const hBig = makeHexBox({ ...DEFAULT_HEX, closedTop: true, lidHole: 1000 });
ok(hBig.warnings.some((w) => w.includes("too big")) && hBig.panels[1].paths.length === 1, "too-big hex lid hole is refused");

// Curved box: sizes, the wall's length once bent, tabs that meet gaps, and cuts that never sever the wall
const area = (pts: { x: number; y: number }[]) => Math.abs(pts.reduce((a, q, i) => { const r = pts[(i + 1) % pts.length]; return a + q.x * r.y - r.x * q.y; }, 0)) / 2;
const curvedCases: [string, Partial<CurvedParams>][] = [
  ["default", {}], ["inside, lid", { inside: true, closedTop: true, lidHole: 12 }], ["one large corner", { bends: 1, radius: 30 }],
  ["two, rectangles", { bends: 2, cutShape: "rectangle", closedTop: true }], ["arcs, one row", { cutShape: "arc", cutRows: 1 }],
  ["thick and tight", { thickness: 6, radius: 5, width: 60, depth: 50 }], ["radius too big", { radius: 500 }], ["tiny", { width: 10, depth: 10, height: 10 }],
  ["wide bridges", { cutGap: 50, cutRows: 20, cutPitch: 0.5 }],
];
for (const [what, patch] of curvedCases) {
  const q: CurvedParams = { ...DEFAULT_CURVED, ...patch }, c = makeCurvedBox(q), th = q.thickness, wallP = c.panels.at(-1)!;
  for (const pn of c.panels) checkPanel(pn, `curved ${what}: ${pn.name}`);
  const o = c.outer, i = c.inner, lidT = q.closedTop ? th : 0;
  ok(near(o.w, i.w + 2 * th) && near(o.d, i.d + 2 * th) && near(o.h, i.h + th + lidT), `curved ${what}: outside is inside plus the material`);
  if (what !== "tiny") ok(near(q.inside ? i.w : o.w, q.width) && near(q.inside ? i.d : o.d, q.depth) && near(q.inside ? i.h : o.h, q.height), `curved ${what}: the asked size`);
  // walked round at half its thickness, the bent wall is as long as the flat one
  let walked = 0;
  const mid = (x: number) => { const a = c.wall.at(x); return { x: a.x + a.nx * th / 2, y: a.y + a.ny * th / 2 }; };
  const N = 20000;
  for (let j = 0; j < N; j++) { const a = mid((c.wall.length * j) / N), b = mid((c.wall.length * (j + 1)) / N); walked += Math.hypot(a.x - b.x, a.y - b.y); }
  ok(near(walked, c.wall.length, 0.02), `curved ${what}: wall length ${c.wall.length} fits round (${walked})`);
  // the bottom fills its inside outline plus exactly the places where the wall has no tab
  ok(c.wall.spans.every((s, j, all) => near(s.x0, j ? all[j - 1].x1 : 0, 1e-6)) && near(c.wall.spans.at(-1)!.x1, c.wall.length, 1e-6), `curved ${what}: the spans cover the wall`);
  const gaps = c.wall.spans.filter((s) => !s.tab), first = c.wall.spans[0];
  ok(gaps.length >= 4 && c.wall.spans.filter((s) => s.bend).every((s) => s.tab), `curved ${what}: every side has a tab of the bottom, the bends none`);
  const inside = area(Array.from({ length: 4000 }, (_, j) => c.wall.at((c.wall.length * j) / 4000)));
  ok(near(area(c.panels[0].paths[0].pts), inside + gaps.reduce((a, s) => a + (s.x1 - s.x0) * th, 0), inside * 0.002), `curved ${what}: the bottom's tabs fill the wall's gaps`);
  const flat = area(wallP.paths[0].pts), full = c.wall.length * (i.h + th + lidT);
  ok(near(flat, full - gaps.reduce((a, s) => a + (s.x1 - s.x0) * (th + lidT), 0), 1e-3), `curved ${what}: the wall's gaps are as deep as the material`);
  const seamAt = c.wall.at(0);
  ok(near(seamAt.x, o.w / 2, q.bends === 4 ? 1e-6 : o.w / 4) && near(seamAt.y, o.d - th) && first.x0 === 0, `curved ${what}: the ends meet at the back`);
  // no line of cuts goes from edge to edge: in every column some material is left, and columns stay apart
  const cols = new Map<string, number>();
  for (const path of wallP.paths.slice(1)) {
    const px = path.pts.map((r) => r.x), py = path.pts.map((r) => r.y), key = ((Math.min(...px) + Math.max(...px)) / 2).toFixed(1);
    cols.set(key, (cols.get(key) ?? 0) + Math.max(...py) - Math.min(...py));
    ok(Math.min(...py) >= -1e-6 && Math.max(...py) <= wallP.h + 1e-6, `curved ${what}: cuts stay in the wall`);
  }
  ok(c.cuts === wallP.paths.length - 1 && c.cuts > 0, `curved ${what}: has bend cuts`);
  ok([...cols.values()].every((v) => v < wallP.h - 0.2), `curved ${what}: no column cuts right through`);
}
ok(makeCurvedBox({ ...DEFAULT_CURVED, radius: 500 }).warnings.some((w) => w.includes("radius was changed")), "a radius that doesn't fit is changed, and said");
ok(makeCurvedBox(DEFAULT_CURVED).warnings.length === 0, "the usual curved box has no warnings");
ok(makeCurvedBox({ ...DEFAULT_CURVED, closedTop: true, lidHole: 1000 }).warnings.some((w) => w.includes("too big")), "too-big curved lid hole is refused");

// the names on the parts: a joint is named on both parts, and every word is on its part
{
  const named = (what: string, m: BoxModel, joints: number) => {
    const l = boxLabels(m, 3), name = (i: number) => m.box.panels[i].name, pairs = l.flatMap((x, i) => x.slice(1).map((y) => [name(i), y.text]));
    ok(l.every((x, i) => x[0].text === name(i)), what + ": every part has its name");
    ok(pairs.length === joints, `${what}: ${pairs.length} joints named, not ${joints}`);
    ok(pairs.every(([a, b]) => a !== b && pairs.some(([c, d]) => c === b && d === a)), what + ": a joint is named on both parts");
    ok(l.every((x, i) => x.every((y) => y.x > 0 && y.y > 0 && y.x < m.box.panels[i].w && y.y < m.box.panels[i].h && Math.abs(y.turn) < 90.1)), what + ": the names are on the parts, and never upside down");
  };
  named("a box", { kind: "box", box: makeBox(DEFAULT_BOX) }, 16);
  named("a box with a lid", { kind: "box", box: makeBox({ ...DEFAULT_BOX, closedTop: true }) }, 24);
  named("a hexagonal box with a lid", { kind: "hex", box: makeHexBox({ ...DEFAULT_HEX, closedTop: true }) }, 36);
  named("a curved box", { kind: "curved", box: makeCurvedBox(DEFAULT_CURVED) }, 0);
  const front = boxLabels({ kind: "box", box: makeBox(DEFAULT_BOX) }, 3)[1];
  ok(front.some((y) => y.text === "Right side" && y.x > 100) && front.some((y) => y.text === "Bottom" && y.y > 40), "the front has the right side on its right and the bottom below");
  const divider = boxLabels({ kind: "box", box: makeBox({ ...DEFAULT_BOX, dividersX: 1 }) }, 3).at(-1)!;
  ok(["Front", "Back", "Bottom"].every((x) => divider.some((y) => y.text === x)), "a divider says which end is the front");
}

console.log(`${n - bad}/${n} checks passed`);
if (bad) process.exit(1);
