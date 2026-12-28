// Maps for plugins (the permission `maps`): places, heights and map tiles, which PiLight downloads itself from the services
// named in src-tauri/src/plugin_maps.rs. What a plugin asks for is checked here and there.
import { invoke } from "@tauri-apps/api/core";
import { language } from "../i18n";
import { No, num, object, oneOf } from "./check";
import { WithPixels } from "./pictures";

/** Where each source's data comes from, as it has to be named wherever the map is shown */
const CREDITS = {
  mapterhorn: "Heights: © Mapterhorn (mapterhorn.com/attribution)",
  "terrain-tiles": "Heights: Terrain Tiles, Mapzen and others (github.com/tilezen/joerd)",
  streets: "OpenFreeMap © OpenMapTiles, data from OpenStreetMap",
} as const;
const HEIGHTS = ["mapterhorn", "terrain-tiles"] as const;

const area = (v: unknown) => {
  const o = object(v, "The area", ["west", "south", "east", "north"]), a = { west: num(o.west, "west", -180, 180), south: num(o.south, "south", -85.0511, 85.0511), east: num(o.east, "east", -180, 540), north: num(o.north, "north", -85.0511, 85.0511) };
  if (!(a.east > a.west && a.east - a.west <= 360 && a.north > a.south)) throw new No("east must be more than west (over the date line: more than 180), and north more than south.");
  return a;
};
const whole = (v: unknown, what: string, min: number, max: number) => Math.round(num(v, what, min, max));
const bytes = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)).buffer;

export const MAPS: Record<string, (args: unknown[]) => Promise<unknown>> = {
  "maps.find": async ([text]) => {
    if (typeof text !== "string" || text.length > 100) throw new No("Give a text of at most 100 characters.");
    return text.trim() ? invoke("plugin_places", { text, language: language() }) : [];
  },
  "maps.heights": async ([where, v]) => {
    const o = object(v, "The settings", ["width", "height", "source"]), source = o.source === undefined ? HEIGHTS[0] : oneOf(o.source, "source", HEIGHTS);
    const { data, ...r } = await invoke<{ data: string }>("plugin_heights", { asked: { ...area(where), source, width: whole(o.width, "width", 2, 1024), height: whole(o.height, "height", 2, 1024) } });
    return new WithPixels({ ...r, credit: CREDITS[source] }, bytes(data));
  },
  "maps.tiles": async ([where, v]) => {
    const o = object(v ?? {}, "The settings", ["zoom"]);
    const { data, ...r } = await invoke<{ data: string }>("plugin_map_tiles", { asked: { ...area(where), zoom: whole(o.zoom ?? 14, "zoom", 0, 14) } });
    return new WithPixels({ ...r, credit: CREDITS.streets }, bytes(data));
  },
};
