import { createHash } from "node:crypto";

export type Container = {
  id: string;
  names: string[];
  image: string;
  imageId: string;
  state: string;
  status: string;
};
export type LifecycleAction = "start" | "stop" | "restart" | "update";
export type Graphql = <T>(query: string, variables?: Record<string, unknown>) => Promise<T>;

export function createGraphqlClient(baseUrl: string, apiKey: string, fetcher = fetch, allowLocalHttp = false): Graphql {
  const base = new URL(baseUrl);
  if (
    (base.protocol !== "https:" && !(allowLocalHttp && base.protocol === "http:" && base.hostname === "127.0.0.1")) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    base.pathname !== "/"
  )
    throw new Error("Configure a fixed HTTPS origin for the Unraid API");
  const url = new URL("/graphql", base);
  return async <T>(query: string, variables: Record<string, unknown> = {}): Promise<T> => {
    const response = await fetcher(url, {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/json", "x-api-key": apiKey },
      body: JSON.stringify({ query, variables }),
      // Reads time out on an unavailable service. Let a mutation (e.g. an image pull)
      // finish rather than impose a made-up time limit; never retry it on transport loss.
      ...(query.startsWith("query") ? { signal: AbortSignal.timeout(15_000) } : {}),
    });
    // Avoid forwarding upstream error bodies, which may contain config items.
    if (!response.ok) throw new Error("Unraid API request failed (HTTP " + response.status + ")");
    const payload = (await response.json()) as { data?: T; errors?: unknown[] };
    if (payload.errors?.length || !payload.data)
      throw new Error("Unraid API rejected the requested operation");
    return payload.data;
  };
}

const cleanName = (name: string) => (name.startsWith("/") ? name.slice(1) : name);
function safeContainer(raw: Container): Container {
  return {
    id: raw.id,
    names: raw.names.map(cleanName),
    image: raw.image,
    imageId: raw.imageId,
    state: raw.state,
    status: raw.status,
  };
}
function fingerprint(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
export type LifecyclePlan = {
  id: string;
  name: string;
  action: LifecycleAction;
  image: string;
  imageId: string;
  state: string;
  warning: string;
  revision: string;
};

export class DockerManagement {
  private active = new Set<string>();
  constructor(
    private readonly gql: Graphql,
    private readonly selfName?: string,
  ) {}
  async list(): Promise<Container[]> {
    const response = await this.gql<{ docker: { containers: Container[] } }>(
      "query McpDockerList { docker { containers { id names image imageId state status } } }",
    );
    return response.docker.containers.map(safeContainer);
  }
  async exact(name: string) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name)) throw new Error("Invalid exact container name");
    const found = (await this.list()).filter((c) => c.names.includes(name));
    if (found.length !== 1) throw new Error("Expected exactly one container with this exact name");
    if (this.selfName && found[0].names.includes(this.selfName))
      throw new Error("Use native Unraid to manage the MCP service itself");
    return found[0];
  }
  private async capabilities() {
    const result = await this.gql<{ __type: { fields: { name: string }[] } | null }>(
      'query McpDockerCapabilities { __type(name:"DockerMutations") { fields { name } } }',
    );
    return new Set(result.__type?.fields.map((f) => f.name) ?? []);
  }
  async preview(name: string, action: LifecycleAction): Promise<LifecyclePlan> {
    const container = await this.exact(name);
    const supported = await this.capabilities();
    const native = action === "update" ? "updateContainer" : action;
    if (
      action === "restart" &&
      !supported.has("restart") &&
      !(supported.has("start") && supported.has("stop"))
    ) {
      throw new Error("Restart is not supported by this server");
    }
    if (action !== "restart" && !supported.has(native))
      throw new Error("Action not supported by this server");
    const plan = {
      id: container.id,
      name,
      action,
      image: container.image,
      imageId: container.imageId,
      state: container.state,
      warning:
        action === "update"
          ? "Updates the existing configured repository/tag; does not select a new digest or edit configuration."
          : action === "restart" && !supported.has("restart")
            ? "Stops and then starts the running container using its existing configuration."
            : "Uses the native Unraid lifecycle action with existing configuration.",
    };
    return { ...plan, revision: fingerprint(plan) };
  }
  async execute(name: string, action: LifecycleAction, revision: string) {
    if (this.active.has(name)) throw new Error("Container already has an active management action");
    this.active.add(name);
    try {
      const current = await this.preview(name, action);
      if (current.revision !== revision)
        throw new Error("Container/configuration or capabilities changed; request a new preview");
      // Only these fixed mutations can be issued. A transport error is never
      // a reason to retry a possibly executed mutation.
      const run = async (mutation: "start" | "stop" | "restart" | "updateContainer") => {
        const result = await this.gql<{ docker: Record<string, { id: string; state: string }> }>(
          `mutation McpDockerAction($id:PrefixedID!) { docker { ${mutation}(id:$id) { id state } } }`,
          { id: current.id },
        );
        return result.docker[mutation];
      };
      if (action === "restart" && current.warning.startsWith("Stops")) {
        if (current.state !== "RUNNING")
          throw new Error("A stopped or paused container must be started or unpaused explicitly");
        const stopped = await run("stop");
        if (stopped.state !== "EXITED") throw new Error("Stop not confirmed; start was not sent");
        await run("start");
      } else {
        // starting/stopping when already in target state is a harmless no-op.
        if (
          (action === "start" && current.state === "RUNNING") ||
          (action === "stop" && current.state === "EXITED")
        )
          return { container: await this.exact(name), changed: false };
        await run(action === "update" ? "updateContainer" : action);
      }
      const observed = await this.exact(name);
      if (action === "start" || action === "restart") {
        if (observed.state !== "RUNNING")
          throw new Error("Mutation sent, but running state not verified; inspect before retry");
      } else if (action === "stop" && observed.state !== "EXITED") {
        throw new Error("Mutation sent, but stopped state not verified; inspect before retry");
      }
      return {
        container: observed,
        changed: action === "update" ? observed.imageId !== current.imageId : true,
      };
    } finally {
      this.active.delete(name);
    }
  }
}
