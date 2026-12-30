// Per-color saved layer defaults ("Make Default" / "To Default" / Clear).
// Persists cutting/engraving parameters per normalized hex color so new layers
// created with that color start with the user's preferred settings.
import { useEffect, useState } from "react";
import { normColor } from "./layerColors";
import type { Layer } from "./types";

const DEFAULTS_STORAGE_KEY = "pilight.layerColorDefaults";

/** Layer fields persisted when the user clicks "Make Default" for a layer color. */
const DEFAULT_KEYS: (keyof Layer)[] = [
  "mode", "cut", "speed", "powerMax", "powerMin", "cornerPower", "power2", "cornerPower2",
  "passes", "interval", "scanAngle", "dither", "bidir", "overscan", "overscanPct", "overscanAuto",
  "airAssist", "airLevel", "frequencyKhz", "pulseNs", "laserSource",
  "wobble", "wobbleSize", "wobbleStep", "tabs", "tabCount", "tabSize", "tabsSkipInner",
  "crosshatch", "offsetFill", "offsetFromInside", "angleStep", "fillIndividually", "fillGroupsTogether",
  "zOffset", "zStep", "zEvery", "outline", "outlineSpeed", "outlinePower",
  "ramp", "rampLength", "rampMin", "dotWidth", "halftoneCell", "halftoneAngle",
  "kerfOffset", "overcut", "startAtCorners", "leadIn", "leadOut", "cutDirection",
  "perforate", "perfCut", "perfSkip", "plasma", "blade", "custom",
];

let cachedDefaults: Record<string, Partial<Layer>> | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((f) => f());

/** Extract only the reusable cutting/engraving settings from a layer (excluding id, name, color, flags, subs). */
export function extractLayerDefault(layer: Layer): Partial<Layer> {
  const out: Record<string, unknown> = {};
  for (const k of DEFAULT_KEYS) {
    const v = layer[k];
    if (v !== undefined) out[k] = typeof v === "object" && v !== null ? structuredClone(v) : v;
  }
  return out as Partial<Layer>;
}

export function loadColorDefaults(): Record<string, Partial<Layer>> {
  if (cachedDefaults) return cachedDefaults;
  try {
    const raw = JSON.parse(localStorage.getItem(DEFAULTS_STORAGE_KEY) ?? "null");
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      const clean: Record<string, Partial<Layer>> = {};
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        if (v && typeof v === "object" && !Array.isArray(v)) clean[normColor(k)] = v as Partial<Layer>;
      }
      cachedDefaults = clean;
      return clean;
    }
  } catch {
    /* no storage */
  }
  cachedDefaults = {};
  return cachedDefaults;
}

function persistColorDefaults(next: Record<string, Partial<Layer>>) {
  cachedDefaults = next;
  try {
    localStorage.setItem(DEFAULTS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* ignore storage errors */
  }
  notify();
}

export function getColorDefault(color: string): Partial<Layer> | undefined {
  return loadColorDefaults()[normColor(color)];
}

export function saveColorDefault(layer: Layer) {
  const key = normColor(layer.color);
  persistColorDefaults({ ...loadColorDefaults(), [key]: extractLayerDefault(layer) });
}

export function clearColorDefault(color: string) {
  const key = normColor(color);
  const all = loadColorDefaults();
  if (!(key in all)) return;
  const next = { ...all };
  delete next[key];
  persistColorDefaults(next);
}

/** Reactive hook for components that reflect saved per-color defaults. */
export function useColorDefaults(): Record<string, Partial<Layer>> {
  const [defs, setDefs] = useState<Record<string, Partial<Layer>>>(loadColorDefaults);
  useEffect(() => {
    const onChange = () => setDefs({ ...loadColorDefaults() });
    listeners.add(onChange);
    return () => { listeners.delete(onChange); };
  }, []);
  return defs;
}
