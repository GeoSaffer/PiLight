// PiLight's list of plugins (the Plugins window ▸ Browse), after the registry (registry_stub.rs) has checked its signature: what's in it, and
// which plugins PiLight has turned off.
import { language, t } from "../i18n";
import { newer } from "../pidev/load";
import { cleanIcon, type PluginIcon } from "./icon";
import { PERMISSIONS, platform, readPlatforms, type Permission, type Platform } from "./manifest";

/** What a listed plugin is for, in the order the Plugins window shows them. PiLight's list says which, not the plugin, so one can be
 *  moved without a new version of it. */
export const CATEGORIES = ["images", "projects", "patterns", "drawing", "text", "devices"] as const;
export type Category = (typeof CATEGORIES)[number];
export const categoryName = (c: Category): string => ({
  images: t("Images||plugins"), projects: t("Projects||plugins"), patterns: t("Patterns||plugins"), drawing: t("Drawing Tools||plugins"), text: t("Text and Codes||plugins"), devices: t("Lasers and Devices||plugins"),
})[c];
/** The categories with something in them, and how many; none when there's nothing to choose between. */
export function categoriesOf(plugins: Pick<Listed, "category">[]): { id: Category; count: number }[] {
  const some = CATEGORIES.map((id) => ({ id, count: plugins.filter((p) => p.category === id).length })).filter((c) => c.count);
  return some.length > 1 ? some : [];
}

export interface Listed {
  id: string;
  name: string;
  version: string;
  api: number;
  publisher: string;
  description: string;
  permissions: Permission[];
  icon: PluginIcon | null;
  size: number;
  platforms: Platform[];
  /** null: a list without them, or one this version doesn't know */
  category: Category | null;
}
/** A plugin PiLight has turned off: up to and with a version, or every one */
export interface Block { id: string; upTo: string | null; why: string }
/** `number` goes up with each list, so an older one can't bring a blocked plugin back */
export interface PluginList { number: number; plugins: Listed[]; blocked: Block[] }

/* eslint-disable @typescript-eslint/no-explicit-any */
const text = (v: any, most: number) => (typeof v === "string" ? v.slice(0, most) : "");
export function readBlocked(v: unknown): Block[] {
  return (Array.isArray(v) ? v : []).filter((b) => typeof b?.id === "string").map((b) => ({ id: b.id, upTo: typeof b.upTo === "string" ? b.upTo : null, why: text(b.why, 200) }));
}
export function readList(v: any): PluginList {
  return {
    number: Number(v?.number) || 0,
    blocked: readBlocked(v?.blocked),
    plugins: (Array.isArray(v?.plugins) ? v.plugins : []).filter((p: any) => typeof p?.id === "string" && typeof p.version === "string").map((p: any): Listed => {
      const icon = typeof p.icon === "string" ? cleanIcon(p.icon) : null;
      return {
        id: p.id, name: text(p.name, 40), version: p.version, api: Number(p.api) || 0, publisher: text(p.publisher, 60), description: text(p.described?.[language()], 300) || text(p.description, 300), size: Number(p.size) || 0, platforms: readPlatforms(p.platforms),
        permissions: (Array.isArray(p.permissions) ? p.permissions : []).filter((x: any) => Object.prototype.hasOwnProperty.call(PERMISSIONS, x)), icon: typeof icon === "string" ? null : icon,
        category: CATEGORIES.includes(p.category) ? p.category : null,
      };
    }),
  };
}

/** Why PiLight has turned this version off, or null */
export function blockOf(blocked: Block[], id: string, version: string): Block | null {
  return blocked.find((b) => b.id === id && (b.upTo === null || newer(version, b.upTo) <= 0)) ?? null;
}
/** The listed plugin that's newer than the one the user has, and for what PiLight runs on */
export const updateFor = (list: PluginList | null, id: string, version: string): Listed | null => list?.plugins.find((p) => p.id === id && newer(p.version, version) > 0 && p.platforms.includes(platform())) ?? null;
