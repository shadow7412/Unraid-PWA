import type { DockerOrganizerNode, DockerResponse } from "../types/api.js";

type Entry = {
  id: string;
  type?: unknown;
  name?: unknown;
  parentId?: unknown;
  position?: unknown;
  meta?: { id?: unknown; names?: unknown } | null;
};

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const string = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const nameOf = (name: string) => name.replace(/^\//, "");

/**
 * Unraid's organizer is separate from the authoritative live container list.
 * Resolve the default view by its parent IDs and sibling positions; never
 * create phantom container rows from stale organizer metadata.
 */
export function mapDockerOrganizer(
  value: unknown,
  containers: DockerResponse["containers"],
): DockerOrganizerNode[] | null {
  if (!object(value) || !Array.isArray(value.views)) return null;
  const views = value.views.filter(object);
  const view = views.find((item) => item.id === "default") ?? views[0];
  if (!view || !string(view.rootId) || !Array.isArray(view.flatEntries)) return null;
  const rootId = view.rootId;
  const entries = new Map<string, Entry>();
  const siblings = new Map<string, Entry[]>();
  for (const raw of view.flatEntries) {
    if (!object(raw) || !string(raw.id) || entries.has(raw.id)) continue;
    const entry = raw as Entry;
    entries.set(entry.id, entry);
    if (entry.id === rootId) continue;
    const parent = string(entry.parentId) ? entry.parentId : rootId;
    const list = siblings.get(parent) ?? [];
    list.push(entry);
    siblings.set(parent, list);
  }
  for (const list of siblings.values()) {
    // Stable sorting retains API order for equal or missing positions.
    list.sort((a, b) => {
      const position = (entry: Entry) => typeof entry.position === "number" && Number.isFinite(entry.position)
        ? entry.position : Number.MAX_SAFE_INTEGER;
      return position(a) - position(b);
    });
  }

  const byId = new Map(containers.map((container) => [container.id, container]));
  const byName = new Map<string, DockerResponse["containers"]>();
  for (const container of containers) {
    const matches = byName.get(container.name) ?? [];
    matches.push(container);
    byName.set(container.name, matches);
  }
  const placed = new Set<string>();
  const visited = new Set<string>([rootId]);

  function resolve(parent: string): DockerOrganizerNode[] {
    const result: DockerOrganizerNode[] = [];
    for (const entry of siblings.get(parent) ?? []) {
      if (visited.has(entry.id)) continue;
      visited.add(entry.id);
      if (typeof entry.type === "string" && entry.type.toLowerCase() === "folder") {
        if (!string(entry.name)) continue;
        result.push({ type: "folder", id: entry.id, name: entry.name, children: resolve(entry.id) });
        continue;
      }

      // meta.id is the GraphQL DockerContainer ID, not the organizer entry ID.
      // Names are an exact and unambiguous fallback when an ID is absent.
      const meta = object(entry.meta) ? entry.meta : {};
      let container = string(meta.id) ? byId.get(meta.id) : undefined;
      if (!container && !string(meta.id)) {
        const candidate = Array.isArray(meta.names) && string(meta.names[0]) ? meta.names[0] : entry.name;
        const matches = string(candidate) ? byName.get(nameOf(candidate)) : undefined;
        if (matches?.length === 1) container = matches[0];
      }
      if (!container) continue;
      // A root entry may duplicate a container's explicit native folder
      // assignment. Reserve explicit members first, then deduplicate root
      // entries in their original displayed order.
      if (parent !== rootId) {
        if (placed.has(container.id)) continue;
        placed.add(container.id);
      }
      result.push({ type: "container", containerId: container.id });
    }
    return result;
  }

  const layout = resolve(rootId).filter(node => {
    if (node.type === "folder") return true;
    if (placed.has(node.containerId)) return false;
    placed.add(node.containerId);
    return true;
  });
  // Container additions, stale IDs, unavailable entries and ungrouped rows
  // must not vanish from the PWA. Keep the API's existing order for leftovers.
  for (const container of containers) {
    if (placed.has(container.id)) continue;
    placed.add(container.id);
    layout.push({ type: "container", containerId: container.id });
  }
  return layout;
}
