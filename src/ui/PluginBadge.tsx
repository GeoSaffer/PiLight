// The edit badge of something a plugin made, where text and shapes have theirs: it opens the plugin's window with the
// values it was made with (the user, 2026-12-25), also from any part of what it made of several objects. Only for a plugin that asked for it, and while that's installed and on.
import { useMemo } from "react";
import { itemBox } from "../lib/geom";
import { t } from "../lib/i18n";
import { editMade, editorOf, usePlugins } from "../lib/plugins/host";
import { mainOf } from "../lib/plugins/made";
import { allPages, useStore } from "../lib/store";
import { PluginIcon } from "./PluginsDialog";
import { PencilIcon } from "./ShapeBadge";

/** the objects of every page: a map may go on over several */
const everywhere = () => allPages().flatMap((p) => p.doc.items);

export function PluginBadge({ view }: { view: { scale: number; ox: number; oy: number } }) {
  const tool = useStore((s) => s.tool);
  const items = useStore((s) => s.doc.items), selection = useStore((s) => s.selection);
  const it = useMemo(() => mainOf(items, selection, everywhere), [items, selection]);
  const e = editorOf(usePlugins(), it);
  if (tool !== "select" || !it || !e) return null;
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }, sel = new Set(selection);
  for (const i of items) if (sel.has(i.id)) {
    const x = itemBox(i);
    b.minX = Math.min(b.minX, x.minX); b.minY = Math.min(b.minY, x.minY); b.maxX = Math.max(b.maxX, x.maxX); b.maxY = Math.max(b.maxY, x.maxY);
  }
  if (![b.minX, b.minY, b.maxX, b.maxY].every(isFinite)) return null;
  // a picture has its own pencil there: this one goes below it, with the plugin's picture
  const picture = it.kind === "image" && !it.crystal;
  return (
    <button
      className="text-badge shape-badge"
      style={{ left: b.maxX * view.scale + view.ox + 8, top: b.minY * view.scale + view.oy - (picture ? 1 : 26) }}
      title={t("Edit in {name}…", { name: e.p.manifest.name })}
      onPointerDown={(x) => x.stopPropagation()}
      onClick={() => editMade(it)}
    >
      {picture && e.command.icon ? <PluginIcon icon={e.command.icon} size={14} /> : <PencilIcon />}
    </button>
  );
}
