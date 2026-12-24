import { useEffect, useRef, useState } from "react";
import { callApi, getCsrfFromCookie } from "../../api";
import { findDockerFolder, folderContainers, type DockerContainer, type DockerFolder } from "../../lib/dockerOrganizer";
import type { DockerData } from "../../types";

type Action = "start" | "stop";
type Outcome = { id: string; name: string; message: string; failed?: boolean };
export type FolderActionPlan = {
  folder: DockerFolder;
  containers: DockerContainer[];
  serverId: string;
};

const desired = (action: Action) => action === "start" ? "running" : "stopped";
const eligible = (container: DockerContainer, action: Action) =>
  container.status !== "unknown" && container.status !== desired(action);
const describe = (error: unknown) => error instanceof Error ? error.message : "Request failed";
const statusLabel = (container: DockerContainer) => container.status === "unknown" ? container.stateLabel : container.status;

export function DockerFolderActionsDialog({
  plan, enabled, onClose,
}: {
  plan: FolderActionPlan;
  enabled: boolean;
  onClose: () => void;
}) {
  const [action, setAction] = useState<Action | null>(null);
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<Outcome[] | null>(null);
  const [error, setError] = useState("");
  const runningRef = useRef(false);
  const alive = useRef(true);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const candidates = action ? plan.containers.filter(container => eligible(container, action)) : [];
  const count = (operation: Action) => plan.containers.filter(container => eligible(container, operation)).length;

  async function confirm() {
    if (!action || runningRef.current || results || !enabled || candidates.length === 0) return;
    runningRef.current = true;
    setRunning(true);
    setError("");
    const outcomes: Outcome[] = [];
    const candidateIds = new Set(candidates.map(container => container.id));
    const append = (outcome: Outcome) => {
      outcomes.push(outcome);
      if (alive.current) setResults([...outcomes]);
    };
    try {
      // Re-read the authoritative folder before acting. Never incorporate a
      // newly added descendant in an already confirmed operation.
      const fresh = await callApi<DockerData>("/api/docker");
      if (fresh.serverId !== plan.serverId) throw new Error("Active server changed; reopen this folder.");
      const folder = findDockerFolder(fresh.organizer ?? [], plan.folder.id);
      if (!folder) throw new Error("Folder no longer available; reopen it.");
      const live = folderContainers(folder, fresh);
      const byId = new Map(live.map(container => [container.id, container]));
      if (live.length !== plan.containers.length || plan.containers.some(container => !byId.has(container.id))) {
        throw new Error("Folder membership changed. Close this confirmation and review the updated folder before trying again.");
      }
      let rateLimited = false;
      for (const container of plan.containers) {
        if (!alive.current) break;
        const item = { id: container.id, name: container.name };
        const current = byId.get(container.id)!;
        if (!enabledRef.current) {
          append({ ...item, message: "Not attempted: server or write access changed", failed: true });
        } else if (current.status === desired(action)) {
          append({ ...item, message: "Skipped: already " + desired(action) });
        } else if (!candidateIds.has(container.id) || current.status === "unknown") {
          append({ ...item, message: current.status === "unknown" ? "Skipped: state not known" : "Skipped: state changed since confirmation" });
        } else if (rateLimited) {
          append({ ...item, message: "Not attempted: server write rate limit", failed: true });
        } else {
          try {
            const response = await callApi<{ ok: boolean }>(`/api/docker/${encodeURIComponent(container.id)}/${action}`, {
              method: "POST",
              headers: {
                "x-csrf-token": getCsrfFromCookie() ?? "",
                "x-unraid-server-id": plan.serverId,
              },
            });
            if (!response.ok) throw new Error("Action not acknowledged");
            append({ ...item, message: `${action === "start" ? "Start" : "Stop"} requested` });
          } catch (failure) {
            const reason = describe(failure);
            rateLimited = /write rate limit exceeded/i.test(reason);
            append({ ...item, message: "Failed or unconfirmed: " + reason, failed: true });
          }
        }
      }
    } catch (failure) {
      if (alive.current) setError(describe(failure));
    } finally {
      runningRef.current = false;
      if (alive.current) setRunning(false);
    }
  }

  return (
    <div className="dialog-backdrop" role="dialog" aria-modal="true" aria-label={`Folder actions for ${plan.folder.name}`}>
      <div className="dialog folder-action-dialog">
        <h3>{plan.folder.name}</h3>
        <p>Whole folder, including all descendants ({plan.containers.length}). Unknown states are skipped.</p>
        {!action && !results && (
          <div className="actions">
            <button disabled={!enabled || count("start") === 0} onClick={() => setAction("start")}>Start all ({count("start")})</button>
            <button disabled={!enabled || count("stop") === 0} onClick={() => setAction("stop")}>Stop all ({count("stop")})</button>
          </div>
        )}
        {action && !results && <p>
          {running ? "Checking current folder membership…" : `${action === "start" ? "Start" : "Stop"} ${candidates.length} of ${plan.containers.length} containers? Only the listed targets will be requested.`}
          {action === "stop" && !running && " Services may become unavailable."}
        </p>}
        <ul className="folder-action-items">
          {plan.containers.map(container => {
            const result = results?.find(item => item.id === container.id);
            return <li key={container.id}>
              <strong>{container.name}</strong>
              <small className={result?.failed ? "folder-action-error" : undefined}>
                {result?.message ?? (action && !running
                  ? eligible(container, action) ? `Will request ${action}` : `Skip: ${statusLabel(container)}`
                  : statusLabel(container))}
              </small>
            </li>;
          })}
        </ul>
        {error && <p role="alert" className="folder-action-error">{error}</p>}
        {running && <p role="status">Working… {results?.length ?? 0}/{plan.containers.length} checked.</p>}
        {results && !running && <p role="status">{results.filter(item => item.failed).length} failed or unconfirmed. Requests acknowledged by the API will be reflected as container state updates.</p>}
        <div className="actions">
          <button className="secondary" disabled={running} onClick={onClose}>{results ? "Close" : "Cancel"}</button>
          {action && !results && !error && (
            <button disabled={!enabled || running || candidates.length === 0} onClick={() => void confirm()}>
              Confirm {action} {candidates.length}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
