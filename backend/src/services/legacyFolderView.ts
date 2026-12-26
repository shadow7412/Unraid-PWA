import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import type { DockerOrganizerNode, DockerResponse } from "../types/api.js";

type Folder = { id: string; name: string; iconUrl?: string; regex: string; explicitNames: string[] };
type Container = DockerResponse["containers"][number];
type Candidate = Pick<Container, "id" | "name"> & { label?: string };
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const string = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const nameOf = (v: string) => v.replace(/^\//, "");

function validIcon(value: unknown): string | undefined {
  if (!string(value)) return undefined;
  try {
    const url = new URL(value);
    // The browser fetches legacy icons just as existing Docker icons. Never
    // fetch arbitrary URLs with the server's credentials.
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* Fall back to the generic folder icon. */ }
  return undefined;
}

function parseFolders(value: unknown): Folder[] {
  if (!object(value)) return [];
  return Object.entries(value).flatMap(([id, raw]) => {
    if (!object(raw) || !string(raw.name) || !Array.isArray(raw.containers)) return [];
    return [{
      id: "legacy:" + id, name: raw.name, iconUrl: validIcon(raw.icon),
      regex: typeof raw.regex === "string" ? raw.regex : "",
      explicitNames: raw.containers.filter(string).map(nameOf),
    }];
  });
}

export function mapLegacyFolderView(value: unknown, containers: Candidate[]): DockerOrganizerNode[] | null {
  const folders = parseFolders(value);
  if (!folders.length) return null;

  const names = containers.map(c => c.name);
  let matchIndices: number[][] = [];
  try {
    // FolderView uses JavaScript regexes over container names. Bound runtime
    // so a pathological expression cannot hang all BFF requests. Treat the
    // expressions as data, not code: malformed ones only lose regex matches.
    matchIndices = runInNewContext(
      `patterns.map(pattern => {
        if (!pattern) return [];
        try {
          const re = new RegExp(pattern);
          return names.flatMap((name, index) => re.test(name) ? [index] : []);
        } catch { return []; }
      })`,
      { patterns: folders.map(f => f.regex), names },
      { timeout: 200 },
    ) as number[][];
  } catch {
    // Explicit and label membership still work even if a regex times out.
  }

  const assigned = new Set<string>();
  const children = folders.map(() => [] as DockerOrganizerNode[]);
  const place = (index: number, candidate: Candidate | undefined) => {
    if (!candidate || assigned.has(candidate.id)) return;
    assigned.add(candidate.id);
    children[index].push({ type: "container", containerId: candidate.id });
  };
  const byName = new Map<string, Candidate[]>();
  for (const candidate of containers) byName.set(candidate.name, [...(byName.get(candidate.name) ?? []), candidate]);

  // Exact manual membership takes priority over wildcard/label membership.
  // Keep organizer order with no duplicate or phantom containers.
  folders.forEach((f, i) => {
    for (const name of f.explicitNames) {
      const candidates = byName.get(name);
      if (candidates?.length === 1) place(i, candidates[0]);
    }
  });
  folders.forEach((f, i) => {
    for (const index of matchIndices[i] ?? []) place(i, containers[index]);
    for (const candidate of containers) if (candidate.label === f.name) place(i, candidate);
  });

  return [
    ...folders.map(({ id, name, iconUrl }, index): DockerOrganizerNode => ({
      type: "folder", id, name, ...(iconUrl ? { iconUrl } : {}), children: children[index],
    })),
    ...containers.filter(c => !assigned.has(c.id)).map((c): DockerOrganizerNode => ({ type: "container", containerId: c.id })),
  ];
}

/** Legacy plugin metadata is explicitly mounted/configured by the operator.
 * Never read a path supplied by a browser, infer a host, or reuse a source
 * for another server. The native API wins when it returns real groups. */
export async function withLegacyFolderView(
  mapped: DockerResponse, raw: unknown, serverId: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<DockerResponse> {
  if (mapped.organizer?.some(node => node.type === "folder")) return { ...mapped, organizerSource: "native" };
  const file = env.UNRAID_BFF_FOLDER_VIEW_FILE?.trim();
  if (!file || env.UNRAID_BFF_FOLDER_VIEW_SERVER_ID !== serverId) return { ...mapped, organizerSource: "flat" };

  try {
    const legacy = JSON.parse(await readFile(file, "utf8"));
    return applyLegacyFolders(mapped,raw,legacy);
  } catch { /* Missing/malformed configuration must never hide live containers. */ }
  return { ...mapped, organizerSource: "flat" };
}


export function applyLegacyFolders(mapped:DockerResponse,raw:unknown,value:unknown):DockerResponse {
  // Native layout takes precedence, then actual legacy plugin metadata.
  if(mapped.organizer?.some(node=>node.type==="folder"))return mapped;
    const data = object(raw) ? raw : {};
    const docker = object(data.docker) ? data.docker : {};
    const source = data.containers ?? data.dockerContainers ?? docker.containers;
    const labels = new Map<string, string>();
    if (Array.isArray(source)) for (const row of source) {
      if (object(row) && string(row.id) && object(row.labels) && string(row.labels["folder.view"])) {
        labels.set(row.id, row.labels["folder.view"]);
      }
    }
    const organizer = mapLegacyFolderView(value, mapped.containers.map(c => ({ id: c.id, name: c.name, label: labels.get(c.id) })));
    if (organizer) return { ...mapped, organizer, organizerSource: "legacy" };
  return {...mapped,organizerSource:"flat"};
}
