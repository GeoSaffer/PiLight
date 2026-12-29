// Scanning offset (the user, 2026-12-28): how far engraved rows are moved along themselves for each speed, so rows
// burned left to right and right to left line up. Kept with the laser (`Machine.scanOffset`), applied by the engine
// where a job is sent (Rust `scan_offset.rs`), and found with Calibrate Laser… ▸ Scanning offset: a card of small
// striped blocks, a row for each speed and nine trial offsets across, where the user picks the sharpest in each row.
// Pure functions only, so they can be tested in node.
import type { Layer, Machine, Path, ScanOffset, ScanPoint } from "./types";

export const NO_SCAN_OFFSET: ScanOffset = { on: false, points: [], points2: [] };
export const scanOffsetOf = (m: Pick<Machine, "scanOffset">): ScanOffset => ({ ...NO_SCAN_OFFSET, ...m.scanOffset });

/** Whether a laser has a table worth keeping. */
export const hasScanOffset = (m: Pick<Machine, "scanOffset">) => { const s = scanOffsetOf(m); return s.points.length + s.points2.length > 0; };

/** The most the engine moves a row, mm (Rust `scan_offset::MOST`). */
export const MOST = 5;
const round = (v: number, d = 3) => Math.round(v * 10 ** d) / 10 ** d + 0;

/** The table's values at a speed, as the engine works them out (Rust `scan_offset::at_speed`). */
export function atSpeed(points: ScanPoint[], speed: number): { shift: number; initial: number } {
  const p = points.filter((q) => q.speed > 0).sort((a, b) => a.speed - b.speed);
  if (!p.length) return { shift: 0, initial: 0 };
  const first = p[0], last = p[p.length - 1];
  if (speed <= first.speed) return { shift: (first.shift * speed) / first.speed, initial: first.initial };
  if (speed >= last.speed) return { shift: (last.shift * speed) / last.speed, initial: last.initial };
  const i = p.findIndex((q) => q.speed >= speed);
  const a = p[i - 1], b = p[i], t = (speed - a.speed) / (b.speed - a.speed);
  return { shift: a.shift + (b.shift - a.shift) * t, initial: a.initial + (b.initial - a.initial) * t };
}

/** The next line Add puts in a table: 100 mm/s faster than the last, with what the table gives there. */
export function nextPoint(points: ScanPoint[]): ScanPoint {
  const speed = points.length ? Math.max(...points.map((p) => p.speed)) + 100 : 100;
  const v = atSpeed(points, speed);
  return { speed, shift: round(v.shift), initial: round(v.initial) };
}

// ---------------------------------------------------------------- the test card

export const SCAN_LAYER = "Scanning offset";
/** Trial offsets across the card. */
export const COLUMNS = 9;
const MIDDLE = (COLUMNS - 1) / 2;
/** Steps between them, mm: the first card's, and the finer one's. */
export const COARSE = 0.1;
export const FINE = 0.025;
/** A block: four upright bars 1 mm wide, 1 mm apart. */
export const BLOCK_W = 7;
export const BLOCK_H = 6;
export const PITCH_X = 10;
export const PITCH_Y = 9;
const LABEL_W = 15;
const LABEL_H = 5;

export interface CardRow {
  speed: number;
  /** the trial offset in the middle column, mm */
  middle: number;
  /** from one column to the next, mm */
  step: number;
}

export const trial = (r: CardRow, col: number) => round(r.middle + (col - MIDDLE) * r.step);

/** Five speeds from slow to fast, to a round number. */
export function cardSpeeds(from: number, to: number, count = 5): number[] {
  const lo = Math.max(1, Math.min(from, to)), hi = Math.max(1, from, to);
  const by = hi >= 100 ? 10 : hi >= 20 ? 5 : 1;
  const all = Array.from({ length: count }, (_, i) => lo + ((hi - lo) * i) / (count - 1));
  return [...new Set(all.map((v, i) => (i === 0 ? lo : i === count - 1 ? hi : Math.round(v / by) * by)))];
}

/** Where a test starts: up to 500 mm/s, or the laser's own top speed when that's lower. */
export function usualSpeeds(m: Pick<Machine, "maxRate">): [number, number] {
  const top = Math.min(500, Math.max(10, Math.floor(m.maxRate / 60 / 10) * 10));
  return [Math.max(1, Math.round(top / 5)), top];
}

/** The first card: round what the table has for a speed; with no table, most of it on the side lasers usually need. */
export const firstRows = (speeds: number[], points: ScanPoint[]): CardRow[] =>
  speeds.map((speed) => ({ speed, middle: points.length ? round(atSpeed(points, speed).shift, 2) : 0.2, step: COARSE }));

/** The next card, from the blocks picked: finer round the best one, or further along when the best was at an end. */
export const nextRows = (rows: CardRow[], picks: (number | undefined)[]): CardRow[] =>
  rows.map((r, i) => {
    const c = picks[i];
    if (c === undefined) return r;
    const end = c === 0 || c === COLUMNS - 1;
    return { speed: r.speed, middle: trial(r, c), step: end ? r.step : FINE };
  });

/** Whether a finer card (or one further along) would tell more than this one. */
export const canGoOn = (rows: CardRow[], picks: (number | undefined)[]) =>
  rows.some((r, i) => picks[i] !== undefined && (r.step > FINE || picks[i] === 0 || picks[i] === COLUMNS - 1));

/** The table with what was picked: the tested speeds replace what it had, and keep its initial offsets. */
export function pickedPoints(rows: CardRow[], picks: (number | undefined)[], was: ScanPoint[]): ScanPoint[] {
  return rows.flatMap((r, i) => (picks[i] === undefined ? [] : [{ speed: r.speed, shift: trial(r, picks[i]!), initial: round(atSpeed(was, r.speed).initial) }]))
    .sort((a, b) => a.speed - b.speed);
}

export interface CardItem { layer: Partial<Layer> & { name: string }; paths: Path[] }

/** How far the head needs to get up to speed, mm, a little over; never more than fits beside the card. */
export const runUp = (m: Pick<Machine, "accel" | "bedW">, speed: number) =>
  round(Math.max(1, Math.min((speed * speed) / (2 * Math.max(100, m.accel)) + 2, (m.bedW - cardSize(1).w) / 2 - 2)), 1);

/** Everything on a card: the numbers, then the blocks, slowest speed first. `rows` across nine trials, or `check`: two
 *  blocks a row, without the table's offset and with it. */
export function cardItems(m: Pick<Machine, "accel" | "bedW" | "bedH">, rows: CardRow[], power: number, opts: { source?: string; check?: boolean } = {}): CardItem[] {
  const cols = opts.check ? 2 : COLUMNS;
  const { w, h } = cardSize(rows.length, cols);
  const x0 = (m.bedW - w) / 2 + LABEL_W, y0 = (m.bedH - h) / 2 + LABEL_H;
  const own = opts.source ? { laserSource: opts.source } : {};
  const labels: Path[] = [];
  for (let c = 0; c < cols; c++) labels.push(...digits(String(c + 1), x0 + c * PITCH_X + BLOCK_W / 2 - 0.8, y0 - LABEL_H, 2.6));
  rows.forEach((r, i) => labels.push(...digits(String(round(r.speed, 0)), x0 - LABEL_W, y0 + i * PITCH_Y + 1.5, 2.6)));
  const out: CardItem[] = [{ layer: { name: `${SCAN_LAYER}: 1-${cols}`, mode: "line", speed: Math.min(50, rows[0]?.speed ?? 50), powerMax: power, powerMin: power, ...own }, paths: labels }];
  rows.forEach((r, i) => {
    const over = runUp(m, r.speed);
    for (let c = 0; c < cols; c++) {
      const x = x0 + c * PITCH_X, y = y0 + i * PITCH_Y;
      out.push({
        layer: {
          name: `${SCAN_LAYER}: ${round(r.speed, 0)} mm/s, ${opts.check ? c + 1 : trial(r, c)}`, mode: "fill", speed: r.speed, powerMax: power, powerMin: power,
          interval: 0.25, bidir: true, scanAngle: 0, passes: 1, overscan: over, overscanPct: (over / r.speed) * 100, ...own,
          // the check's second block goes by the laser's table, as any design does
          ...(opts.check ? (c === 0 ? { scanShift: 0 } : {}) : { scanShift: trial(r, c) }),
        },
        paths: [0, 2, 4, 6].map((d) => box(x + d, y, 1, BLOCK_H)),
      });
    }
  });
  return out;
}

export const cardSize = (rows: number, cols = COLUMNS) => ({ w: LABEL_W + (cols - 1) * PITCH_X + BLOCK_W, h: LABEL_H + (rows - 1) * PITCH_Y + BLOCK_H });

const box = (x: number, y: number, w: number, h: number): Path => ({ pts: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }], closed: true });

// each digit as strokes on a 2-wide, 4-high grid
const STROKES: Record<string, string> = {
  "0": "00 20 24 04 00", "1": "10 14", "2": "00 20 22 02 04 24", "3": "00 20 24 04|02 22", "4": "00 02 22|20 24", "5": "20 00 02 22 24 04",
  "6": "20 00 04 24 22 02", "7": "00 20 24", "8": "00 20 24 04 00|02 22", "9": "22 02 00 20 24 04",
};
/** A number drawn with single lines, `h` high, its top-left at x, y. */
export function digits(text: string, x: number, y: number, h: number): Path[] {
  const u = h / 4;
  return [...text].flatMap((ch, i) => (STROKES[ch] ?? "").split("|").filter(Boolean).map((s) => ({
    closed: false,
    pts: s.split(" ").map((p) => ({ x: x + (i * 3 + +p[0]) * u, y: y + +p[1] * u })),
  })));
}

// ---------------------------------------------------------------- from a LightBurn device file

/** A scanning offset table as a LightBurn device file has it, or null when it can't be read. The names inside aren't
 *  documented, so each line is read by what its fields are called: one with "speed", one with "init", and the shift. */
export function readTable(raw: unknown): ScanPoint[] | null {
  if (!Array.isArray(raw) || !raw.length) return null;
  const out: ScanPoint[] = [];
  for (const e of raw) {
    if (!e || typeof e !== "object" || Array.isArray(e)) return null;
    const nums = Object.entries(e as Record<string, unknown>).filter((kv): kv is [string, number] => typeof kv[1] === "number" && Number.isFinite(kv[1]));
    const speed = nums.find(([k]) => /speed/i.test(k));
    const initial = nums.find(([k]) => /init/i.test(k));
    const shift = nums.filter((n) => n !== speed && n !== initial && /shift|offset|interval|dist|line/i.test(n[0]));
    if (!speed || speed[1] <= 0 || shift.length !== 1 || Math.abs(shift[0][1]) > MOST) return null;
    out.push({ speed: speed[1], shift: shift[0][1], initial: initial?.[1] ?? 0 });
  }
  return out.sort((a, b) => a.speed - b.speed);
}
