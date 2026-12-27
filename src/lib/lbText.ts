// A LightBurn text kept as text (the user, 2026-12-27). LightBurn saves the words, the font and the outlines it made of
// them; PiLight draws the words itself and compares. When the two agree, the text comes in with its settings, so it can
// be typed in, put on a path and so on; when they don't (the font isn't here, or the text is bent), it stays outlines.
import type { Linear, Path, Pt, TextSpec } from "./types";

export interface LbText {
  content: string;
  font: string;
  bold: boolean;
  italic: boolean;
  /** LightBurn's height: PiLight's size too, in the files seen */
  height: number;
  align: "left" | "center" | "right";
  /** LightBurn's extra letter spacing isn't 0 */
  spaced: boolean;
  /** the text's own axes (x along the words, y down) on the screen */
  m: Linear;
}

/** LightBurn's Font attribute is Qt's: family, size, pixel size, style hint, weight, italic, … Its weight runs to 99
 *  (75 = bold) in files from Qt 5, and to 1000 (700 = bold) in those from Qt 6. */
export function qtFont(s: string): { font: string; bold: boolean; italic: boolean } | null {
  const f = s.split(","), weight = Number(f[4]);
  if (!f[0].trim()) return null;
  return { font: f[0].trim(), bold: weight >= 100 ? weight >= 600 : weight >= 63, italic: Number(f[5]) > 0 };
}

const boxOf = (paths: Path[]) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of paths) for (const q of p.pts) { x0 = Math.min(x0, q.x); y0 = Math.min(y0, q.y); x1 = Math.max(x1, q.x); y1 = Math.max(y1, q.y); }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
};

/** Points every `step` along the outlines */
function along(paths: Path[], step: number): Pt[] {
  const out: Pt[] = [];
  for (const p of paths) for (let i = 0; i < p.pts.length - (p.closed ? 0 : 1); i++) {
    const a = p.pts[i], b = p.pts[(i + 1) % p.pts.length], n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step));
    for (let k = 0; k < n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
  }
  return out;
}

/** The share of `a` that has a point of `b` within about `d` */
function near(a: Pt[], b: Pt[], d: number): number {
  const cells = new Map<string, Pt[]>(), key = (x: number, y: number) => `${x},${y}`;
  for (const q of b) { const k = key(Math.floor(q.x / d), Math.floor(q.y / d)), c = cells.get(k); if (c) c.push(q); else cells.set(k, [q]); }
  const hit = (q: Pt) => {
    const i = Math.floor(q.x / d), j = Math.floor(q.y / d);
    for (let x = i - 1; x <= i + 1; x++) for (let y = j - 1; y <= j + 1; y++) if (cells.get(key(x, y))?.some((o) => Math.hypot(o.x - q.x, o.y - q.y) <= d)) return true;
    return false;
  };
  return a.length ? a.filter(hit).length / a.length : 0;
}

/**
 * The settings that make PiLight draw `saved` (LightBurn's outlines, as placed on the screen), or null if none do.
 * `draw`: PiLight's outlines of a text that isn't turned or skewed.
 */
export async function lbTextSpec(t: LbText, saved: Path[], draw: (s: TextSpec) => Promise<Path[]>): Promise<TextSpec | null> {
  // a project with LightBurn's axes the other way could have its letters' the other way too
  const [a, b, c, d] = t.m;
  return (await matching(t, saved, draw)) ?? matching({ ...t, m: [a, b, -c, -d] }, saved, draw);
}

async function matching(t: LbText, saved: Path[], draw: (s: TextSpec) => Promise<Path[]>): Promise<TextSpec | null> {
  const [a, b, c, d] = t.m, det = a * d - b * c, wide = Math.hypot(a, b);
  if (!(Math.abs(det) > 1e-9) || !(t.height > 0) || !t.content.trim()) return null;
  // LightBurn's outlines on the text's own axes
  const want = saved.map((p) => ({ closed: p.closed, pts: p.pts.map((q) => ({ x: (d * q.x - c * q.y) / det, y: (a * q.y - b * q.x) / det })) }));
  const W = boxOf(want), lines = t.content.split("\n").length, letters = Array.from(t.content).length;
  if (!(W.w > 0) || !(W.h > 0)) return null;
  let s: TextSpec = { content: t.content, font: t.font, size: t.height, bold: t.bold, italic: t.italic, ...(t.align !== "left" ? { align: t.align } : {}) };
  let F = boxOf(await draw(s));
  if (!(F.w > 0) || !(F.h > 0)) return null;
  if (t.spaced) {
    // the height gives the size, and the width what's between the letters: with one line, that's all there is to find
    if (lines > 1 || letters < 2) return null;
    const k = W.h / F.h;
    s = { ...s, size: s.size * k, letterSpacing: (W.w - F.w * k) / (letters - 1) };
  } else {
    // the width gives the size, and with more lines the height what's between them
    const k = W.w / F.w;
    if (lines > 1) {
      const pitch = 1.2 + (W.h / k - F.h) / ((lines - 1) * s.size);
      if (pitch < 0.3 || pitch > 5) return null;
      if (Math.abs(pitch - 1.2) > 0.005) s = { ...s, lineSpacing: Math.round(pitch * 1000) / 1000 };
    }
    s = { ...s, size: s.size * k };
  }
  const got = await draw(s);
  F = boxOf(got);
  const slack = s.size * 0.03;
  if (Math.abs(F.w - W.w) > slack * 2 || Math.abs(F.h - W.h) > slack * 2) return null;
  const dx = W.x + W.w / 2 - F.x - F.w / 2, dy = W.y + W.h / 2 - F.y - F.h / 2;
  const mine = along(got.map((p) => ({ ...p, pts: p.pts.map((q) => ({ x: q.x + dx, y: q.y + dy })) })), slack / 2), theirs = along(want, slack / 2);
  // (LightBurn's letters may overlap where PiLight's are joined, so a few of its points can be on their own)
  if (near(mine, theirs, slack) < 0.99 || near(theirs, mine, slack) < 0.9) return null;
  // turned last, so what's left before that is the skew
  const tall = Math.abs(det) / wide, cos = a / wide, sin = b / wide;
  const tidy = (v: number) => Math.round(v * 1e8) / 1e8;
  const skew: Linear = [tidy(wide / tall), 0, tidy((cos * c + sin * d) / tall), det < 0 ? -1 : 1];
  if (Math.abs(s.size / t.height - 1) < 0.003) s = { ...s, size: t.height };
  const deg = (Math.atan2(b, a) * 180) / Math.PI;
  return {
    ...s, size: Math.round(s.size * tall * 1000) / 1000, ...(s.letterSpacing ? { letterSpacing: Math.round(s.letterSpacing * tall * 1000) / 1000 } : {}),
    ...(Math.abs(deg) > 0.005 ? { rotation: tidy(deg) } : {}),
    ...([1, 0, 0, 1].some((v, i) => Math.abs(skew[i] - v) > 1e-4) ? { skew } : {}),
  };
}
