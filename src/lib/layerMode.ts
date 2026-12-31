// The layer types people pick from: Cut, Line, Fill, Image, plus Tool. Cut is a line (`mode: "line"` with
// `cut: true`) with Kerf offset, which the planner only makes up for on Cut layers (crates/core/src/kerf.rs; the user,
// 2026-12-15; Cut and Score had been merged into Line on 2026-12-08). Fill was Engrave until 2026-12-07. A score in an older library keeps "Score" in its name (`fromOperation`, `normalizeEntry`). The offset pattern (offsetFill: tracing the outline
// inward instead of scanning) is a Fill layer option, not a type: it's how the area is filled, not a material
// setting, so the library neither stores nor applies it. The same names are used on layers and in the library.
import type { Dither, Layer, Machine } from "./types";
import { t } from "./i18n";

export type ModeChoice = "cut" | "line" | "fill" | "image" | "tool" | "inner";

export const MODE_CHOICES: [ModeChoice, string, string][] = [
  ["cut", "Cut", "Goes through the material. Kerf offset makes up for the width the beam burns away, so parts come out the size you drew"],
  ["line", "Line", "Marks or scores right along the lines. Use Cut for a layer that goes through the material"],
  ["fill", "Fill", "Engrave the inside of closed shapes"],
  ["image", "Image", "Engrave an image"],
  ["tool", "Tool", "Shown on the design (guides, jigs, notes) but never engraved"],
  ["inner", "Inner Engraving", "Dots inside a piece of crystal, from the bottom up. It's a job of its own"],
];

type ModeFields = Pick<Layer, "mode" | "cut">;

export const modeChoice = (l: ModeFields): ModeChoice => (l.mode === "line" && l.cut ? "cut" : l.mode);

/** The fields a type sets on a layer (the offset pattern stays as it is). */
export const modePatch = (c: ModeChoice): ModeFields => (c === "cut" ? { mode: "line", cut: true } : { mode: c, cut: undefined });

/** "Line", "Fill"… for a layer or a library entry's settings, in English: it's also written into shared laser
 *  files and read back by `fromOperation`. Show `modeName` instead. */
export const modeLabel = (l: ModeFields) => MODE_CHOICES.find(([c]) => c === modeChoice(l))![1];

/** A type's name and what it does, in the interface language (for showing only). */
export const modeText = (c: ModeChoice): string =>
  ({ cut: t("Cut||layer type"), line: t("Line||layer type"), fill: t("Fill||layer type"), image: t("Image"), tool: t("Tool"), inner: t("Inner Engraving") })[c];
export const modeHint = (c: ModeChoice): string =>
  ({
    cut: t("Goes through the material. Kerf offset makes up for the width the beam burns away, so parts come out the size you drew"),
    line: t("Marks or scores right along the lines. Use Cut for a layer that goes through the material"),
    fill: t("Engrave the inside of closed shapes"),
    image: t("Engrave an image"),
    tool: t("Shown on the design (guides, jigs, notes) but never engraved"),
    inner: t("Dots inside a piece of crystal, from the bottom up. It's a job of its own"),
  })[c];
/** `modeLabel` in the interface language. */
export const modeName = (l: ModeFields) => modeText(modeChoice(l));

/** Words that only name the type, taken out of an old free-text operation. */
const TYPE_WORDS = /\b(cut|cutting|engrave|engraving|fill|line|image|photo|picture|offset|setting|default)\b/gi;

/** An old free-text operation ("Score", "Deep engrave", "color blue") → the short name left once the type words are
 *  taken out ("Score", "Deep", "Color blue"; "" for plain "Cut"). Score stays in the name: it says what the line
 *  setting is for, now that Cut and Score are one type. */
export function fromOperation(op: string | undefined): { name: string } {
  const rest = (op ?? "").trim().replace(/^(line|cut|fill)\s*·\s*/i, "").replace(TYPE_WORDS, " ").replace(/\s+/g, " ").trim().replace(/^\((.*)\)$/, "$1");
  return { name: rest ? rest[0].toUpperCase() + rest.slice(1) : "" };
}

/** LightBurn's settings for two tubes: which burn, and the powers. One that burns alone gives the layer its powers. */
export function tubePowersOf(follows: boolean, get: (name: "minPower" | "maxPower" | "minPower2" | "maxPower2", d: number) => number, on: (name: "enableLaser1" | "enableLaser2", d: boolean) => boolean, dMax: number): Pick<Layer, "powerMax" | "powerMin"> & Partial<Pick<Layer, "cornerPower" | "laserSource" | "power2" | "cornerPower2">> {
  const max = get("maxPower", dMax), min = get("minPower", 0);
  const first = { powerMax: max, powerMin: min, ...cornerPowerOf(follows, min, max) };
  if (!on("enableLaser2", false)) return first;
  const max2 = get("maxPower2", max), min2 = get("minPower2", 0), corner2 = cornerPowerOf(follows, min2, max2).cornerPower;
  if (!on("enableLaser1", true)) return { powerMax: max2, powerMin: min2, ...cornerPowerOf(follows, min2, max2), laserSource: "2" };
  return { ...first, laserSource: "both", power2: max2, ...(corner2 !== undefined ? { cornerPower2: corner2 } : {}) };
}

/** LightBurn's minimum power as the power in corners, on lines and offset fills. 0 is taken as not set: files made for
 *  a laser without it have that, and corners wouldn't burn at all. */
export const cornerPowerOf = (follows: boolean, min: number, max: number): { cornerPower?: number } =>
  follows && min > 0 && min < max ? { cornerPower: min } : {};

/** How a new picture layer starts (the user, 2026-12-30): in grayscale on a laser that can change its power as it goes, else with
 *  dots. A CO2 tube can't follow, these controllers' jobs refuse it, and some lasers have no power to set. */
export const pictureDither = (m: Pick<Machine, "kind" | "controller" | "fixedPower"> | null | undefined): Dither =>
  m && ["diode", "fiber", "mopa", "uv"].includes(m.kind) && !["ruida", "trocen", "topwisdom"].includes(m.controller) && !m.fixedPower ? "grayscale" : "jarvis";

/** The scan angle to start from where each pass should turn: at 0, turning by the angle once more turns nothing. */
export const TURN_ANGLE = 15;

/** Switching "Rotate scan every pass" on or off. On, a scan angle of 0 becomes 15° (the user, 2026-12-30). */
export function turnPasses(l: Pick<Layer, "scanAngle">, on: boolean): Partial<Layer> {
  if (!on) return { angleStep: 0 };
  const scanAngle = l.scanAngle || TURN_ANGLE;
  return { scanAngle, angleStep: scanAngle };
}

/** Choosing an image mode: 3D slices start at a scan angle of 15°, unless one is set (the user, 2026-12-30). */
export const chooseDither = (l: Pick<Layer, "scanAngle">, dither: Dither): Partial<Layer> =>
  dither === "slices" && !l.scanAngle ? { dither, scanAngle: TURN_ANGLE } : { dither };
